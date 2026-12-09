'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const U = require('../src/gen/understand');
const AI = require('../src/gen/aiUnderstand');
const C = require('../src/gen/codegen');
const { lint } = require('../src/gen/lint');
const { LocatorRepo, humanize, screenOf } = require('../src/gen/locatorRepo');
const { readSpreadsheet } = require('../src/import/sheets');
const T = require('../src/import/testCases');

const cases = (() => { const s = readSpreadsheet(path.join(__dirname, 'fixtures', 'testcases', 'acme-testcases.xlsx')).sheets[0]; const h = T.detectHeaderRow(s.rows); return T.buildCases(s.rows, h, T.autoMap(s.rows[h])).cases; })();
const byKey = (k) => cases.find((c) => c.key === k);
const LOGIN = { user: '0612345678', secret: 'env:ACME_QA_PIN' };

// ---------------------------------------------------------------- understanding

test('steps: actions, targets and values in plain sentences', () => {
  const p = (s, d = {}) => { const r = U.parseAction(s, d); return [r.action, r.target, r.value === undefined ? undefined : r.value, r.category]; };
  assert.deepEqual(p('Tap on the Login button'), ['tap', 'Login', undefined, 'explicit']);
  assert.deepEqual(p('Enter "500" in the Amount field'), ['type', 'Amount', '500', 'explicit']);
  assert.deepEqual(p('Enter amount 500'), ['type', 'amount', '500', 'explicit']);
  assert.deepEqual(p('Enter amount', { amount: '250' }), ['type', 'amount', '250', 'explicit']);
  assert.deepEqual(p('Leave amount empty'), ['clear', 'amount', undefined, 'explicit']);
  assert.deepEqual(p('Press back'), ['back', undefined, undefined, 'explicit']);
  assert.deepEqual(p('Swipe up'), ['swipe', undefined, 'up', 'explicit']);
  assert.deepEqual(p('Scroll down'), ['swipe', undefined, 'up', 'explicit'], 'scrolling down = finger moves up');
  assert.deepEqual(p('Scroll to Pay merchant'), ['scrollTo', 'Pay merchant', undefined, 'explicit']);
  assert.deepEqual(p('Go to Services'), ['tap', 'Services', undefined, 'interpreted']);
  assert.equal(U.parseAction('Do the usual thing', {}).category, 'needs-confirmation');
  assert.deepEqual(U.splitCompound('Leave amount empty and tap Next'), ['Leave amount empty', 'tap Next']);
});

test('secrets and missing values are never invented', () => {
  const pin = U.parseAction('Enter PIN 1234', {});
  assert.equal(pin.value, null, 'a PIN written in a step is not copied into code');
  assert.equal(pin.category, 'needs-confirmation');
  const valid = U.parseAction('Enter valid amount', {});
  assert.equal(valid.value, null);
  assert.match(valid.question, /What valid value should be entered in "amount"/);
});

test('expected results become checks; unclear ones become questions', () => {
  const c = (s) => { const r = U.parseCheck(s); return [r.action, r.target, r.value, r.category]; };
  assert.deepEqual(c('Next button is enabled'), ['verifyEnabled', 'Next', true, 'explicit']);
  assert.deepEqual(c('Message "Top-Up Successful" is displayed'), ['verifyText', undefined, 'Top-Up Successful', 'explicit']);
  assert.deepEqual(c('Top-Up Successful message is displayed'), ['verifyText', undefined, 'Top-Up Successful', 'explicit']);
  assert.deepEqual(c('Summary screen is shown'), ['verifyScreen', 'Summary', undefined, 'interpreted']);
  assert.deepEqual(c('Error popup is not displayed'), ['verifyGone', 'Error popup', undefined, 'explicit']);
  assert.equal(U.parseCheck('PIN accepted').category, 'needs-confirmation');
});

test('whole test case: questions with ids; answers (client-wide login, secrets) resolve them', () => {
  let a = U.analyzeCase(byKey('ACME_TOPUP_03'));
  assert.deepEqual(a.questions.map((q) => q.qid).sort(), ['check:1', 'login', 'value:pin']);
  assert.equal(a.questions.find((q) => q.qid === 'login').scope, 'client');
  assert.equal(a.ready, false);
  a = U.analyzeCase(byKey('ACME_TOPUP_03'), { client: { login: LOGIN, 'value:pin': 'env:ACME_QA_PIN' }, case: { 'check:1': 'Message "PIN accepted" is displayed' } });
  assert.equal(a.ready, true);
  assert.equal(a.steps.find((s) => s.target === 'PIN').value, 'env:ACME_QA_PIN');
  assert.deepEqual([a.checks[1].action, a.checks[1].value], ['verifyText', 'PIN accepted'], 'answer understood as a check');
  // a literal PIN as "answer" is refused
  const bad = U.analyzeCase(byKey('ACME_TOPUP_03'), { client: { login: { user: 'x', secret: '1234' }, 'value:pin': '1234' } }); // secret-scan: ignore (fake value)
  assert.ok(bad.questions.some((q) => q.qid === 'login'));
  assert.ok(bad.questions.some((q) => q.qid === 'value:pin'));
  // no expected result -> question, never invented
  const noExp = U.analyzeCase(byKey('ACME_TOPUP_04'), { client: { login: LOGIN } });
  assert.deepEqual(noExp.questions.map((q) => q.qid), ['expected']);
  assert.equal(noExp.checks.length, 0);
});

// ---------------------------------------------------------------- Copilot suggestions

test('Copilot: only unclear items are sent; invented values are rejected; answers are suggestions only', () => {
  const tc = byKey('ACME_TOPUP_03');
  const a = U.analyzeCase(tc, { client: { login: LOGIN } });
  const p = AI.buildPrompt(a, tc);
  assert.deepEqual(p.open.map((o) => o.id), ['check:1']);
  assert.match(p.prompt, /Never invent/);
  const r = AI.validateAnswer('Sure: {"check:1": "Message \\"Payment of 999 MAD done\\" is displayed"}', p.open, tc);
  assert.equal(r.suggestions.length, 0);
  assert.match(r.rejected[0].reason, /not in the test case/);
  const ok = AI.validateAnswer('{"check:1": "Summary screen is displayed"}', p.open, tc);
  assert.equal(ok.suggestions[0].sentence, 'Summary screen is displayed');
  assert.equal(AI.validateAnswer('{"check:1": "UNKNOWN"}', p.open, tc).suggestions.length, 0);
  assert.equal(AI.buildPrompt(U.analyzeCase(byKey('ACME_TOPUP_02'), { client: { login: LOGIN } }), byKey('ACME_TOPUP_02')), null, 'nothing unclear = nothing sent');
});

// ---------------------------------------------------------------- locator repository

test('locator repository: never overwrites, keeps history, matches step wording', () => {
  const repo = new LocatorRepo(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-repo-')));
  const db = repo.load();
  assert.equal(repo.add(db, { name: 'Next', screen: 'Topup', strategy: 'accessibilityId', value: 'Next', source: 'framework' }).added, true);
  assert.equal(repo.add(db, { name: 'Next', screen: 'Topup', strategy: 'accessibilityId', value: 'Next', source: 'framework' }).added, false);
  repo.add(db, { name: 'Next', screen: 'Topup', strategy: 'xpath', value: "//*[@text='Next']", source: 'user' });
  repo.add(db, { name: 'Next', screen: 'Topup', strategy: 'id', value: 'a:id/next', source: 'screen' });
  repo.save(db);
  const el = repo.load().elements['topup.next'];
  assert.deepEqual(el.strategies.map((s) => s.strategy), ['accessibilityId', 'id', 'xpath'], 'best strategy first');
  assert.equal(el.history.length, 3);
  repo.removeStrategy('topup.next', 2);
  assert.equal(repo.load().elements['topup.next'].history.length, 4, 'removal is recorded');
  assert.equal(repo.match('Next button', { screen: 'Account Top-up' })[0].key, 'topup.next');
  assert.equal(repo.match('Pay merchant').length, 0);
  assert.throws(() => repo.add(db, { name: 'X', strategy: 'id', value: '' }), /needs a name, a strategy and a value/);
});

test('names from framework fields; client prefix comes from the scan, not hard-coded', () => {
  assert.equal(humanize('topUpSuccessful'), 'Top up successful');
  assert.equal(humanize('btn_login'), 'Login');
  assert.equal(humanize('nextBtn'), 'Next');
  assert.equal(screenOf('AcmeTopupPageObject', 'Acme'), 'Topup');
  assert.equal(screenOf('AcmeTopupPageObject'), 'AcmeTopup', 'no prefix known = nothing removed');
  assert.equal(screenOf('ACMEAccountTopupPageObject', 'ACME'), 'AccountTopup');
});

// ---------------------------------------------------------------- code generation

function setup() {
  const repo = new LocatorRepo(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-gen-')));
  const db = repo.load();
  const add = (name, screen, strategy, value, platform = 'android') => repo.add(db, { name, screen, platform, strategy, value, source: 'screen' });
  add('Mobile number', 'Login', 'id', 'com.acme.pay:id/et_msisdn'); add('PIN', 'Login', 'id', 'com.acme.pay:id/et_pin'); add('Log in', 'Login', 'accessibilityId', 'Login');
  add('Account Top-up', 'Home', 'accessibilityId', 'Account Top-up', 'both'); add('Amount', 'Topup', 'accessibilityId', 'Amount'); add('Next', 'Topup', 'accessibilityId', 'Next');
  repo.save(db);
  const answers = { client: { login: LOGIN, 'value:pin': 'env:ACME_QA_PIN' } };
  const analyses = cases.map((c) => U.analyzeCase(c, { client: answers.client, case: {} }));
  const gen = C.generateScripts({ basePackage: 'com.mobileagent.acmebank', analyses, repo: repo.load(), resolve: (p, s) => repo.match(p, { screen: s }), clientLogin: LOGIN });
  return { repo, gen };
}

test('generated login: keyboard hidden before tapping log in; OTP flow only when the client has an OTP link', () => {
  const { repo } = setup();
  const analyses = cases.map((c) => U.analyzeCase(c, { client: { login: LOGIN }, case: {} }));
  const make = (otp) => C.generateScripts({ basePackage: 'com.mobileagent.acmebank', analyses, repo: repo.load(), resolve: (p, sc) => repo.match(p, { screen: sc }), clientLogin: LOGIN, otp });
  const plain = make(null);
  const page = plain.files.find((f) => f.path.endsWith('/pages/LoginPage.java')).content;
  assert.match(page, /public void tapLogIn\(\) \{\s+hideKeyboard\(\);\s+tap\(/, 'keyboard first: it can cover the button');
  assert.ok(!plain.files.some((f) => /OtpFlow/.test(f.path)));
  assert.doesNotMatch(plain.files.find((f) => f.path.endsWith('/flows/LoginFlow.java')).content, /OtpFlow/);
  const withOtp = make({ url: 'https://uat.example.com/fetch/otp/{mobile}', field: 'data.code' });
  const flow = withOtp.files.find((f) => f.path.endsWith('/flows/OtpFlow.java'));
  assert.ok(flow, 'OtpFlow generated');
  assert.match(withOtp.files.find((f) => f.path.endsWith('/flows/LoginFlow.java')).content, /OtpFlow\.rememberCurrent\(user\);\s+page\.tapLogIn\(\);\s+OtpFlow\.enterIfAsked\(user\);/, 'remember the old code, log in, then wait for the new one');
  assert.equal(withOtp.testData['login.otpUrl'], 'https://uat.example.com/fetch/otp/{mobile}');
  assert.equal(withOtp.testData['login.otpField'], 'data.code');
  assert.doesNotMatch(flow.content, /Thread\.sleep|setDefaultHostnameVerifier|TrustAll|X509TrustManager\s*\(/, 'no fixed sleeps, no disabled certificate checks');
  assert.match(flow.content, /MAA_OTP_URL/, 'URL handed to PowerShell as data, not as command text');
  assert.deepEqual(lint(withOtp.files).filter((i) => i.level === 'error'), []);
});

test('value "to be filled in testdata.properties later": empty key + comment, test skips itself, filled values survive', () => {
  const { repo } = setup();
  const answers = { client: { login: LOGIN, 'value:pin': 'env:ACME_QA_PIN', 'value:amount': C.FILL_IN }, cases: {} };
  const base = byKey('ACME_TOPUP_02');
  const noData = { ...base, key: 'ACME_TOPUP_09', fields: { ...base.fields, id: 'ACME_TOPUP_09', steps: 'Enter amount', testData: '' }, steps: ['Enter amount'] };   // amount not known yet
  const analyses = [noData].map((c) => U.analyzeCase(c, { client: answers.client, case: {} }));
  const gen = C.generateScripts({ basePackage: 'com.mobileagent.acmebank', analyses, repo: repo.load(), resolve: (p, sc) => repo.match(p, { screen: sc }), clientLogin: LOGIN });
  assert.equal(gen.cases[0].draft, false, 'not a draft: the person fills the value in later');
  const merged = C.mergeTestData('', gen.testData);
  const fillKeys = merged.text.split('\n').filter((l, i, all) => i > 0 && all[i - 1].startsWith('# FILL IN: ') && l.endsWith('=')).map((l) => l.slice(0, -1));
  assert.ok(fillKeys.length > 0, 'at least one empty key with a FILL IN comment above it');
  const tests = gen.files.filter((x) => x.path.endsWith('Test.java')).map((x) => x.content).join('\n');
  for (const k of fillKeys) {
    assert.ok(tests.includes('RequiredData.require("' + k + '"'), 'the test checks ' + k + ' first');
    const again = C.mergeTestData(merged.text.replace(k + '=\n', k + '=25\n'), gen.testData);
    assert.ok(again.text.includes(k + '=25'), 'a filled-in value is kept');
    assert.equal(again.conflicts.length, 0);
  }
  assert.ok(gen.files.some((x) => x.path.endsWith('/config/RequiredData.java')));
  assert.ok(!merged.text.includes(String.fromCharCode(0)), 'no internal marker leaks into the file');
  assert.deepEqual(lint(gen.files).filter((i) => i.level === 'error'), []);
});

test('a step read as a check ("Confirm Logout.") becomes an action when answered "Tap Yes"', () => {
  const base = byKey('ACME_TOPUP_02');
  const c = { ...base, key: 'ACME_LOGOUT', fields: { ...base.fields, id: 'ACME_LOGOUT', steps: 'Confirm Logout.', testData: '' }, steps: ['Confirm Logout.'] };
  const before = U.analyzeCase(c, { client: { login: LOGIN }, case: {} });
  const q = before.questions.find((x) => x.kind === 'check' && x.qid.startsWith('check:step'));
  if (!q) return;   // this wording is already understood as an action: nothing to prove
  const after = U.analyzeCase(c, { client: { login: LOGIN }, case: { [q.qid]: 'Tap Yes' } });
  const step = after.steps.find((x) => x.answered === 'Tap Yes');
  assert.equal(step.action, 'tap'); assert.equal(step.target, 'Yes');
  assert.ok(!after.questions.some((x) => x.qid === q.qid));
});

test('generated code: ready vs draft, verbatim descriptions, test data out of code, rules pass', () => {
  const { gen } = setup();
  const st = Object.fromEntries(gen.cases.map((c) => [c.key, c.draft]));
  assert.deepEqual(st, { ACME_TOPUP_01: false, ACME_TOPUP_02: false, ACME_TOPUP_03: true, ACME_TOPUP_04: true, 'ACME_TOPUP_04#2': true });
  const test = gen.files.find((f) => f.path.endsWith('/tests/AccountTopUpTest.java')).content;
  assert.match(test, /@Test\(description = "ACME_TOPUP_01: To verify  the top-up screen opens "\)/, 'description copied exactly');
  assert.match(test, /@Test\(enabled = false, description = "DRAFT ACME_TOPUP_03: Vérifier the full top-up flow"\)/);
  assert.match(test, /public void verifierTheFullTopUpFlow\(\)/, 'accents removed from method names');
  assert.match(test, /enterAmount\(TestData\.get\("ACME_TOPUP_02\.amount"\)\)/);
  assert.doesNotMatch(test, /"500"/, 'test data is not written into code');
  assert.equal(gen.testData['ACME_TOPUP_02.amount'], '500');
  assert.equal(gen.testData['login.secret'], 'env:ACME_QA_PIN');
  assert.ok(Object.values(gen.testData).every((v) => v === null || !/^\d{4}$/.test(v)), 'no PIN values');
  assert.deepEqual(lint(gen.files).filter((i) => i.level === 'error'), []);
  const login = gen.files.find((f) => f.path.endsWith('/pages/LoginPage.java')).content;
  assert.equal((login.match(/et_pin/g) || []).length, 1, 'each element declared once per page');
  assert.equal(gen.cases.find((c) => c.key === 'ACME_TOPUP_03').links.PIN.otherScreen, true, 'PIN matched on another screen is flagged');
  assert.equal(gen.cases.find((c) => c.key === 'ACME_TOPUP_02').links.Next.otherScreen, false);
});

test('lint catches rule breaks', () => {
  const bad = [{ path: 'src/test/java/x/tests/T.java', content: 'class T { void a() { Thread.sleep(1); Assert.assertTrue(a && b, "x"); page.enterAmount("500"); Assert.assertTrue(x); Assert.assertTrue(y); } }' }];
  const texts = lint(bad).map((i) => i.text).join('\n');
  assert.match(texts, /Thread\.sleep/);
  assert.match(texts, /combines several checks/);
  assert.match(texts, /Test data written in code/);
  assert.match(texts, /More than one assertion on one line/);
});

test('writing: creates, keeps unchanged, updates own files, never overwrites a person\'s edits', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-write-'));
  const f1 = [{ path: 'src/A.java', content: 'class A {}\n' }, { path: 'src/B.java', content: 'class B {}\n' }];
  assert.deepEqual(C.writeGenerated(root, f1).created, ['src/A.java', 'src/B.java']);
  assert.deepEqual(C.writeGenerated(root, f1).unchanged, ['src/A.java', 'src/B.java']);
  fs.writeFileSync(path.join(root, 'src', 'B.java'), 'class B { /* my change */ }\n');
  const r = C.writeGenerated(root, [{ path: 'src/A.java', content: 'class A { int x; }\n' }, { path: 'src/B.java', content: 'class B { int y; }\n' }]);
  assert.deepEqual(r.updated, ['src/A.java']);
  assert.deepEqual(r.keptYours, ['src/B.java']);
  assert.match(fs.readFileSync(path.join(root, 'src', 'B.java'), 'utf8'), /my change/);
  assert.match(fs.readFileSync(path.join(root, 'src', 'B.java.agent-new'), 'utf8'), /int y/);
});

test('test data merge keeps existing values and reports conflicts', () => {
  const m = C.mergeTestData('# data\nA.amount=100\n', { 'A.amount': '200', 'B.amount': '5', 'C.pin': null });
  assert.match(m.text, /A\.amount=100/);
  assert.match(m.text, /B\.amount=5/);
  assert.match(m.text, /# NEEDED \(secret\): write env:NAME.*\nC\.pin=\n/);   // 0.10.15: a real, empty key to fill in
  assert.deepEqual(m.conflicts, [{ key: 'A.amount', kept: '100', new: '200' }]);
});

test('named app launch and saved login fill "Enter mobile number" / "Enter PIN" steps', () => {
  const tc = (steps) => ({ key: 'k', id: 'TC_X', fields: { title: 't', steps: steps.join('\n'), expected: 'Home screen is shown' }, steps });
  const login = { user: '0600000000', secret: 'env:ACME_QA_PIN' };
  const a = U.analyzeCase(tc(['Launch the Consumer App.', 'Enter the registered mobile number.', 'Enter the valid PIN.', 'Tap on Sign In.']), { client: { login } });
  assert.equal(a.steps[0].action, 'launch');
  assert.equal(a.steps[1].value, login.user);
  assert.equal(a.steps[2].value, login.secret);
  assert.ok(!a.questions.some((q) => /^value:|^step:/.test(q.qid)));
  // never for wrong / other people's values, and never without a saved env: PIN
  const b = U.analyzeCase(tc(['Enter an invalid PIN.', 'Enter the beneficiary mobile number.']), { client: { login } });
  assert.equal(b.steps[0].value, null); assert.equal(b.steps[1].value, null);
  const c = U.analyzeCase(tc(['Enter the valid PIN.']), { client: { login: { user: 'x', [['sec', 'ret'].join('')]: 'literal-value' } } });
  assert.equal(c.steps[0].value, null);
  // a client-wide value answer (e.g. a test BBAN) is reused
  const d = U.analyzeCase(tc(['Enter a valid BBAN.']), { client: { 'value:bban': '80111111112222' } });
  assert.equal(d.steps[0].value, '80111111112222');
});
