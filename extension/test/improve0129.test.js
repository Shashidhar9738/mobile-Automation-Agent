'use strict';
// 0.10.29 improvements: failures by cause, unstable tests, login guard, Try it now fixes, Jira bug, version notice,
// diagnostics without secrets, CI files, report sections.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

// the handlers module needs 'vscode' only when its handlers run
const load = Module._load;
Module._load = function (r, ...a) { if (r === 'vscode') return { window: {}, env: {}, Uri: {}, workspace: { getConfiguration: () => ({ get: (k, d) => d }) } }; return load.call(this, r, ...a); };
const IMP = require('../src/improve/handlers');
Module._load = load;
const I = require('../src/run/insights');
const RUN = require('../src/run/runner');
const JIRA = require('../src/integrations/jira');
const REPORT = require('../src/run/report');

const fail = (cls, m, type, msg, extra = {}) => { const e = { type, message: msg }; const p = RUN.explainFailure(e); if (p) e.plain = p; return { className: `com.x.${cls}`, method: m, status: 'FAIL', error: { ...e, ...extra } }; };
const late = (cls, m) => fail(cls, m, 'org.openqa.selenium.TimeoutException', 'Expected condition failed: waiting for "Home" (tried for 30 second(s))');

test('failures are grouped by cause with one headline', () => {
  const run = { id: 'r1', status: 'failed', tests: [late('ProfileTest', 'a'), late('ProfileTest', 'b'), late('CardsTest', 'c'), fail('X', 'd', 'java.lang.AssertionError', 'expected [A] but found [B]'), { className: 'com.x.Y', method: 'ok', status: 'PASS' }] };
  const g = I.groupFailures(run);
  assert.strictEqual(g[0].tests.length, 3);
  assert.match(g[0].title, /"Home" did not appear/);
  assert.match(I.headline(g), /3 of 4 failures have one cause/);
  const net = I.groupFailures({ ...run, networkProblem: { text: 'VPN off' } });
  assert.strictEqual(net.length, 1); assert.strictEqual(net[0].kind, 'network');
});

test('only timing-like failures run once more - never money, login, a failed check or the app\'s own error', () => {
  const run = { id: 'r1', status: 'failed', tests: [late('ProfileTest', 'open'), late('SendMoneyTest', 'send'), late('LoginTest', 'login'), fail('X', 'check', 'java.lang.AssertionError', 'expected [A] but found [B]'), late('Y', 'said')] };
  run.tests[4].error.appSaid = 'Something went wrong';
  assert.deepStrictEqual(I.rerunCandidates(run), ['com.x.ProfileTest#open']);
  assert.deepStrictEqual(I.rerunCandidates({ ...run, retryOf: 'r0' }), []);
  const nostart = fail('SendMoneyTest', 'pay', 'org.openqa.selenium.SessionNotCreatedException', 'Could not start a new session');
  assert.deepStrictEqual(I.rerunCandidates({ tests: [nostart] }), ['com.x.SendMoneyTest#pay']);   // no step ran: nothing happened in the app
  const retry = { tests: [{ className: 'com.x.ProfileTest', method: 'open', status: 'PASS' }] };
  assert.deepStrictEqual(I.markUnstable(run, retry), ['ProfileTest.open']);
  assert.strictEqual(run.tests[0].unstable, true); assert.strictEqual(retry.tests[0].unstable, true);
});

test('login guard: two runs in a row failed at login with the app\'s message', () => {
  const bad = (id) => ({ id, status: 'failed', tests: [fail('LoginTest', 'login', 'java.lang.AssertionError', 'expected [Home] but found [Error]', { appSaid: 'PIN incorrecto' })] });
  assert.ok(I.loginTrouble([bad('r2'), bad('r1')]));
  assert.match(I.loginTrouble([bad('r2'), bad('r1')]).text, /may lock the test account/);
  assert.strictEqual(I.loginTrouble([bad('r2'), { id: 'r1', status: 'passed', tests: [] }]), null);
  assert.strictEqual(I.loginTrouble([bad('r1')]), null);
});

test('Try it now: the missing element and what is on the failure screen instead', () => {
  const t = fail('SendTest', 'send', 'org.openqa.selenium.NoSuchElementException', 'no such element: "Continue"');
  assert.strictEqual(IMP.missingElement(t), 'Continue');
  const xml = '<hierarchy><android.widget.Button package="p" class="android.widget.Button" text="Continuar" resource-id="p:id/btnContinue" clickable="true" enabled="true" bounds="[0,0][100,50]" /><android.widget.TextView package="p" class="android.widget.TextView" text="Total" bounds="[0,60][100,90]" /></hierarchy>';
  const c = IMP.candidatesOn(xml, 'Continue');
  assert.ok(c.length >= 1); assert.strictEqual(c[0].kind, 'button');
  assert.ok(c[0].locators.some((l) => /btnContinue/.test(l.value)));
});

test('Jira bug: summary, steps, expected, the app\'s message', () => {
  const t = fail('SendTest', 'send', 'org.openqa.selenium.TimeoutException', 'Expected condition failed: waiting for "Review"', { appSaid: 'Saldo insuficiente' });
  const tc = { id: 'TC_07', fields: { description: 'Send money to a contact', expected: 'The Review screen opens' }, steps: ['Tap Send money', 'Enter amount 100', 'Tap Next'] };
  const b = JIRA.bugFor({ id: 'r9', startedAt: '2026-12-31T10:00:00Z' }, t, { tc, clientName: 'GETESA', device: 'Galaxy S25 15 (cloud)' });
  assert.match(b.summary, /^TC_07: Send money to a contact - the app shows "Saldo insuficiente"/);
  assert.match(b.description, /# Tap Send money/); assert.match(b.description, /h3\. Expected\nThe Review screen opens/);
  assert.match(b.plain, /- Enter amount 100/); assert.doesNotMatch(b.plain, /\{noformat\}/);
  assert.strictEqual(JIRA.base('https://acme.atlassian.net/jira/x'), 'https://acme.atlassian.net');
});

test('version notice compares versions as numbers', () => {
  assert.ok(IMP.newer('0.10.29', '0.10.9')); assert.ok(!IMP.newer('0.10.9', '0.10.29')); assert.ok(!IMP.newer('0.10.29', '0.10.29')); assert.ok(!IMP.newer(null, '1.0.0'));
});

test('diagnostics file hides PINs, passwords, keys and tokens', () => {
  const text = IMP.diagnosticsText({ version: '0.10.29', host: 'test', doctorSummary: 'java: ok', client: { name: 'C', cloud: { provider: 'lambdatest', username: 'u' } }, runs: [{ id: 'r1', status: 'failed', problem: 'login.pin=4321 failed' }], logTail: 'accessKey=abcdef123456 password: hunter2 Authorization: Basic dXNlcjpwYXNzd29yZA==' });
  assert.doesNotMatch(text, /4321|abcdef123456|hunter2|dXNlcjpwYXNzd29yZA/);
  assert.match(text, /Mobile Automation Agent 0\.10\.29/);
});

test('CI files: Jenkins and GitHub Actions read the cloud login from secrets', () => {
  const f = IMP.ciFiles({ suiteFile: 'src/test/resources/testngXml/ALL.xml', provider: 'lambdatest', props: { 'appium.url': 'env:MA_CLOUD_URL', 'android.deviceName': 'Galaxy S25' }, hubUrl: 'https://mobile-hub.lambdatest.com/wd/hub', tunnelName: 'maa-x-ci', clientName: 'GETESA' });
  assert.match(f.jenkins, /credentials\('LT_USERNAME'\)/); assert.match(f.jenkins, /-Dsurefire\.suiteXmlFiles=src\/test\/resources\/testngXml\/ALL\.xml/);
  assert.match(f.jenkins, /"-Dandroid\.deviceName=Galaxy S25"/); assert.match(f.jenkins, /isUnix\(\)/);
  assert.match(f.jenkins, /MA_CLOUD_URL = "https:\/\/\$\{LT_USERNAME\}:\$\{LT_ACCESS_KEY\}@mobile-hub\.lambdatest\.com\/wd\/hub"/);
  assert.match(f.gha, /\$\{\{ secrets\.LT_ACCESS_KEY \}\}/); assert.match(f.note, /VPN/); assert.match(f.note, /maa-x-ci/);
  assert.doesNotMatch(f.jenkins + f.gha, /accessKey\s*=/);
});

test('demo client cases are complete and the report shows causes and unstable tests', () => {
  assert.strictEqual(IMP.DEMO_CASES.length, 4); for (const c of IMP.DEMO_CASES) assert.ok(c.steps.length >= 2 && c.fields.expected);
  const run = { id: 'r1', status: 'failed', tests: [late('A', 'a'), late('B', 'b'), { className: 'com.x.C', method: 'c', status: 'FAIL', unstable: true, error: { type: 'x', message: 'y' } }] };
  run.failureGroups = I.groupFailures(run); run.headline = I.headline(run.failureGroups); run.unstable = ['C.c'];
  const html = REPORT.buildRunReport(run, {});
  assert.match(html, /Failures by cause/); assert.match(html, /Unstable, not broken/); assert.match(html, /failed, then passed \(unstable\)/);
});

test('cloud video: each failed test gets the session that started before it (TestNG local time with zone name)', () => {
  const V = require('../src/integrations/cloudVideo');
  const run = { tests: [{ status: 'FAIL', startedAt: '2026-12-22T18:15:12 IST' }, { status: 'FAIL', startedAt: '2026-12-22T18:20:00 IST' }, { status: 'PASS' }] };
  const n = V.attach(run, [{ id: 'a', at: Date.parse('2026-12-22T18:14:50'), video: 'https://v.lambdatest.com/a' }, { id: 'b', at: Date.parse('2026-12-22T18:19:40'), video: 'https://v.lambdatest.com/b' }]);
  assert.strictEqual(n, 2); assert.deepStrictEqual(run.tests.map((t) => t.video), ['https://v.lambdatest.com/a', 'https://v.lambdatest.com/b', undefined]);
  const html = require('../src/run/report').buildRunReport({ id: 'r', status: 'failed', tests: [{ className: 'a.B', method: 'c', status: 'FAIL', video: 'https://v.lambdatest.com/a', error: { type: 'x', message: 'y' } }] }, {});
  assert.match(html, /Watch the video of this test/);
});

test('app language (framework v9): AppLanguage after every app start, languages offered on the Run page', () => {
  const fsx = require('fs'); const osx = require('os'); const px = require('path');
  const S = require('../src/generator/standardFramework');
  assert.strictEqual(S.GENERATOR_VERSION, 10);
  const r = S.generateStandardFramework({ clientName: 'Demo', clientId: 'demo', javaVersion: 11, app: { androidPackage: 'com.x' }, environments: [{ name: 'uat' }] });
  const lang = r.files.find((f) => /core\/AppLanguage\.java$/.test(f.path));
  assert.ok(lang); assert.match(lang.content, /Config\.withPrefix\("language\.option\."\)/); assert.ok(lang.content.includes('replaceAll("' + String.fromCharCode(92, 92) + 'p{M}+", "")'));
  assert.strictEqual((r.files.find((f) => /BaseTest\.java$/.test(f.path)).content.match(/AppLanguage\.apply\(\);/g) || []).length, 2);
  assert.match(r.files.find((f) => /config\/uat\.properties$/.test(f.path)).content, /^app\.language=$/m);
  const root = fsx.mkdtempSync(px.join(osx.tmpdir(), 'lang-'));
  fsx.mkdirSync(px.join(root, 'src', 'test', 'resources', 'config'), { recursive: true });
  fsx.writeFileSync(px.join(root, 'src', 'test', 'resources', 'config', 'uat.properties'), 'language.open=accessibilityId:selected language\nlanguage.option.English=text:English\nlanguage.option.Español=text:Español\n');
  const o = RUN.discoverRunOptions(root, { classes: [] }, { generated: true });
  assert.deepStrictEqual(o.props.find((p) => p.name === 'app.language').options, ['English', 'Español']);
  fsx.rmSync(root, { recursive: true, force: true });
});
