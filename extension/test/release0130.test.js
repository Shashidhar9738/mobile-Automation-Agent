'use strict';
// 0.10.30: framework v10 (language checks learned in runs, LoginGuard, Users for two-user tests, every session closed),
// all languages in one go, phones at once, the tunnel watch, login trouble after one serious refusal, health dashboard.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const S = require('../src/generator/standardFramework');
const CG = require('../src/gen/codegen');
const LANG = require('../src/gen/languageSteps');
const RUN = require('../src/run/runner');
const INSIGHT = require('../src/run/insights');
const { health } = require('../src/run/health');

const gen = () => S.generateStandardFramework({ clientName: 'Demo Bank', clientId: 'demo', app: { androidPackage: 'com.demo' }, environments: [{ name: 'qa' }] });
const file = (r, end) => r.files.find((f) => f.path.endsWith(end)).content;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maa130-'));
const sha = (t) => crypto.createHash('sha1').update(t).digest('hex');

test('framework v10: LoginGuard, learned language checks, every session closed at the end', () => {
  assert.strictEqual(S.GENERATOR_VERSION, 10);
  const r = gen();
  const guard = file(r, 'core/LoginGuard.java');
  for (const s of ['public static void before()', 'public static void after(Map<String, Boolean> before)', 'public static void expectRefusal()', 'public static String lastRefusal()', 'SkipException', 'login.maxFailures', 'login-guard.txt']) assert.ok(guard.includes(s), s);
  assert.ok(!/Thread\.sleep|catch \([^)]*\) \{\s*\}/.test(guard), 'no sleeps, no empty catch');
  const lang = file(r, 'core/AppLanguage.java');
  assert.ok(lang.includes('app-language-learned.properties') && lang.includes('static Map<String, Boolean> texts(AppiumDriver driver)'));
  assert.ok(lang.includes('replaceAll("[^\\\\p{L}]", "")'), 'Java regex escaped once');
  assert.ok(file(r, 'core/DriverManager.java').includes('public static void quitAll()'));
  assert.ok(file(r, 'core/BaseTest.java').includes('DriverManager.quitAll();'));
});

test('codegen: login guard in LoginFlow (v10 only), two-user steps, expected refusals', () => {
  assert.strictEqual(CG.userRole('as the receiver'), 'receiver');
  assert.strictEqual(CG.userRole('with user B'), 'receiver');
  assert.strictEqual(CG.userRole('as agent'), 'agent');
  assert.strictEqual(CG.userRole('with valid credentials'), null);
  assert.strictEqual(CG.userRole('with wrong PIN'), null);
  const on = CG.loginFlowJava('com.x', { guard: true, otp: true });
  assert.ok(on.indexOf('LoginGuard.before()') < on.indexOf('page.enterUser') && on.indexOf('LoginGuard.screen()') < on.indexOf('page.tapLogIn()') && on.indexOf('LoginGuard.after(shown)') < on.indexOf('OtpFlow.enterIfAsked'));
  assert.ok(!/LoginGuard/.test(CG.loginFlowJava('com.x', { guard: false })));
  const users = CG.usersJava('com.x');
  assert.ok(users.includes('DriverManager.resetApp();') && users.includes('AppLanguage.apply();') && users.includes('"users." + role + ".secret"'));
});

test('upgrade to v10 adds the guard to the agent\'s own LoginFlow, never to a changed one', () => {
  for (const changed of [false, true]) {
    const root = tmp(); const r = gen(); const manifest = {};
    for (const f of r.files.filter((x) => /\.java$/.test(x.path) && S.isFrameworkFile(x.path))) {
      const p = path.join(root, ...f.path.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true });
      const old = f.path.endsWith('LoginGuard.java') ? null : f.content; if (old === null) continue;
      fs.writeFileSync(p, old); manifest[f.path] = sha(old);
    }
    const base = 'com.mobileagent.demo'; const rel = `src/test/java/${base.replace(/\./g, '/')}/flows/LoginFlow.java`;
    let flow = CG.loginFlowJava(base, { guard: false }).replace(/\n/g, '\r\n');
    manifest[rel] = sha(flow);
    if (changed) flow += '// a person added this\r\n';
    fs.mkdirSync(path.join(root, ...rel.split('/').slice(0, -1)), { recursive: true });
    fs.writeFileSync(path.join(root, ...rel.split('/')), flow);
    fs.mkdirSync(path.join(root, '.mobile-agent'), { recursive: true });
    fs.writeFileSync(path.join(root, '.mobile-agent', 'framework.json'), JSON.stringify({ generatorVersion: 9, basePackage: base }));
    fs.writeFileSync(path.join(root, '.mobile-agent', 'generated.json'), JSON.stringify(manifest));
    const res = S.upgradeFramework(root, r);
    const now = fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
    if (changed) { assert.ok(!/LoginGuard/.test(now)); assert.ok(!res.updated.includes(rel)); continue; }
    assert.ok(res.updated.includes(rel) && res.updated.some((p) => p.endsWith('LoginGuard.java')));
    assert.ok(now.includes('LoginGuard.before();') && now.includes('LoginGuard.after(shown);') && now.includes('import java.util.Map;') && now.includes('\r\n'));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'generated.json'), 'utf8'))[rel], sha(now));
  }
});

test('language checks learned in a run go into the config once, never over a person\'s lines', () => {
  const root = tmp(); const cfg = path.join(root, 'src', 'test', 'resources', 'config'); fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'uat.properties'), 'language.open=accessibilityId:lang\r\nlanguage.option.English=text:English\r\nlanguage.option.Español=text:Español\r\nlanguage.check.Espanol=text:Entrar\r\n');
  fs.writeFileSync(path.join(cfg, 'other.properties'), 'env=other\n');
  fs.mkdirSync(path.join(root, 'target'));
  fs.writeFileSync(path.join(root, 'target', 'app-language-learned.properties'), 'language.check.English=text:Login\nlanguage.check.Español=text:Iniciar sesión\n');
  const res = LANG.learn(root, { since: Date.now() - 1000 });
  assert.deepStrictEqual(res, { checks: { English: 'text:Login' }, files: ['uat.properties'] });
  const t = fs.readFileSync(path.join(cfg, 'uat.properties'), 'utf8');
  assert.ok(t.includes('language.check.English=text:Login\r\n') && t.includes('language.check.Espanol=text:Entrar') && !t.includes('Iniciar'));
  assert.strictEqual(fs.readFileSync(path.join(cfg, 'other.properties'), 'utf8'), 'env=other\n');
  assert.ok(!fs.existsSync(path.join(root, 'target', 'app-language-learned.properties')));
  assert.strictEqual(LANG.learn(root), null);
});

test('run options: all languages, phones at once (v10), parallel suite copy', () => {
  const root = tmp(); const cfg = path.join(root, 'src', 'test', 'resources', 'config'); fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'qa.properties'), 'language.option.English=text:English\nlanguage.option.Bahasa\\ Indonesia=text:Bahasa Indonesia\n');
  fs.mkdirSync(path.join(root, '.mobile-agent'));
  fs.writeFileSync(path.join(root, '.mobile-agent', 'framework.json'), JSON.stringify({ generatorVersion: 10 }));
  const props = RUN.discoverRunOptions(root, {}, { generated: true }).props;
  const lang = props.find((p) => p.name === 'app.language');
  assert.deepStrictEqual(lang.options, ['English', 'Bahasa Indonesia']);
  assert.ok(lang.all && lang.emptyLabel);
  assert.deepStrictEqual(props.find((p) => p.name === 'maa.phones').options, ['2', '3']);
  fs.writeFileSync(path.join(root, '.mobile-agent', 'framework.json'), JSON.stringify({ generatorVersion: 9 }));
  assert.ok(!RUN.discoverRunOptions(root, {}, { generated: true }).props.some((p) => p.name === 'maa.phones'));
  assert.strictEqual(RUN.parallelSuite('<suite name="A" parallel="tests" thread-count="5" verbose="1">', 2), '<suite name="A" verbose="1" parallel="classes" thread-count="2">');
});

test('login trouble: one run is enough when logins were stopped or the app named its server', () => {
  const fail = (said) => ({ id: 'r1', status: 'failed', tests: [{ status: 'FAIL', className: 'x.LoginTest', method: 'login', error: { appSaid: said } }] });
  assert.ok(INSIGHT.loginTrouble([fail('Something went wrong')]).text.startsWith('The last run failed at login'));
  assert.strictEqual(INSIGHT.loginTrouble([fail('Enter your mobile number')]), null);
  assert.ok(INSIGHT.loginTrouble([{ id: 'r2', status: 'failed', tests: [], loginStopped: 'the app refused a login with "Wrong PIN".' }]));
});

test('health: trend, causes, slowest tests, per language, problems', () => {
  const run = (id, passed, total, extra = {}) => ({ id, status: passed === total ? 'passed' : 'failed', startedAt: `2026-12-${String(10 + Number(id.slice(1))).padStart(2, '0')}T10:00:00Z`, durationMs: 60000, totals: { passed, total, failed: total - passed }, tests: [{ className: 'a.LoginTest', method: 'login', status: 'PASS', durationMs: 20000 }, { className: 'a.HomeTest', method: 'home', status: 'PASS', durationMs: 5000 }], ...extra });
  const runs = [
    run('r9', 2, 2, { language: 'Français' }),
    run('r8', 1, 2, { language: 'English', failureGroups: [{ key: 'net', kind: 'network', title: 'The app could not reach its server', tests: ['a', 'b'] }], tunnelLost: '2026-12-18T10:00:00Z', networkProblem: { text: 'x' } }),
    run('r7', 1, 1, { retryOf: 'r8', language: 'English' }),
    { id: 'r6', status: 'running' },
  ];
  const H = health(runs, { window: 1 });
  assert.deepStrictEqual(H.trend, { now: 100, before: 50, runs: 1, change: 50 });
  assert.strictEqual(H.slowest[0].test, 'LoginTest.login');
  assert.deepStrictEqual(H.languages.map((l) => [l.lang, l.passed, l.total]), [['Français', 2, 2], ['English', 1, 2]]);   // the latest run of each language, whatever its age
  const all = health(runs);
  assert.deepStrictEqual(all.languages.map((l) => l.lang), ['Français', 'English']);
  assert.strictEqual(all.causes[0].tests, 2);
  assert.strictEqual(all.problems.tunnelLost, 1);
});
