'use strict';
/** 0.10.0: categories (D63), token limiter (D64), Reviewer (D65), previous code + dumps (D66), language check (D67). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CATS = require('../src/core/categories');
const { CopilotProvider } = require('../src/ai/copilot');
const REVIEWER = require('../src/review/reviewer');
const { ReviewStore } = require('../src/review/workSession');
const CODEHIST = require('../src/run/codeHistory');
const HEALCMP = require('../src/run/healingCompare');
const LANG = require('../src/gen/languageCheck');
const { BEGIN, END } = require('../src/gen/mergeTeam');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maa-v010-'));
const write = (root, rel, text) => { const p = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };

// ---------------------------------------------------------------- D63
test('categories: Test type cells (several values, odd spellings) + suites; known ones first', () => {
  assert.deepEqual(CATS.categoriesOf({ type: 'Smoke test, REGRESSION', suites: ['Login pack'] }), ['Smoke', 'Regression', 'Login pack']);
  assert.deepEqual(CATS.categoriesOf({ type: 'sanity check / e2e' }), ['Sanity', 'End to end']);
  assert.deepEqual(CATS.categoriesOf({ type: '' }), []);
  const list = CATS.categoryList([
    { type: 'Regression', script: { state: 'ready' } }, { type: 'Regression' }, { type: 'Smoke', script: { state: 'ready' } }, { type: 'Custom thing' },
  ]);
  assert.deepEqual(list.map((x) => x.name), ['Smoke', 'Regression', 'Custom thing']);
  assert.deepEqual(list[1], { name: 'Regression', count: 2, ready: 1 });
  assert.ok(CATS.inCategory({ type: 'smoke' }, 'Smoke'));
  assert.ok(!CATS.inCategory({ type: 'Regression' }, 'Smoke'));
  assert.ok(CATS.inCategory({ type: 'Regression' }, ''));
});

// ---------------------------------------------------------------- D64
function fakeVscode(model) {
  return {
    lm: { selectChatModels: async () => [model] }, extensions: { getExtension: () => null },
    LanguageModelTextPart: class { constructor(v) { this.value = v; } }, LanguageModelChatMessage: { User: (parts) => ({ parts }) },
    CancellationTokenSource: class { constructor() { this.token = {}; } cancel() {} dispose() {} }, LanguageModelError: class extends Error {},
  };
}
function memento() { const m = new Map(); return { get: (k) => m.get(k), update: async (k, v) => { m.set(k, v); } }; }

test('token limiter: measured before sending, per-request cap, daily budget, per-feature usage', async () => {
  let sent = 0;
  const model = { id: 'gpt-4o-mini', name: 'mini', family: 'gpt-4o-mini', maxInputTokens: 100000,
    countTokens: async (t) => Math.ceil(String(t).length / 4),
    sendRequest: async () => { sent++; return { text: (async function* () { yield 'x'.repeat(400); })() }; } };
  const p = new CopilotProvider(fakeVscode(model), memento(), { maxTokensPerRequest: 1000, maxTokensPerDay: 4000 });
  const r = await p.complete('a'.repeat(2000), { cache: false, feature: 'review' });
  assert.deepEqual(r.tokens, { in: 500, out: 100 });
  let u = p.usage();
  assert.equal(u.tokens, 600); assert.equal(u.byFeature.review.tokens, 600); assert.equal(u.byFeature.review.requests, 1);
  // too large for one request: stopped, nothing sent
  await assert.rejects(p.complete('b'.repeat(8000), { cache: false }), (e) => e.code === 'AI_TOO_LARGE' && /at most 1000/.test(e.message));
  assert.equal(sent, 1);
  // daily budget: 4 x 600 = 2400 used; the next (500 + 1500 kept for the answer) would pass 4000
  for (let i = 0; i < 3; i++) await p.complete(`${i}${'c'.repeat(1999)}`, { cache: false, feature: 'understand' });
  await assert.rejects(p.complete('d'.repeat(2000), { cache: false }), (e) => e.code === 'AI_BUDGET' && /token budget/.test(e.message));
  assert.equal(sent, 4);
  u = p.usage(); assert.equal(u.tokens, 2400); assert.equal(u.tokenLimit, 4000); assert.equal(u.requestTokenLimit, 1000);
  assert.equal(p.check(10).allowed, true); assert.equal(p.check(2000).allowed, false);
  p.setLimits({ maxTokensPerDay: 100000 });
  assert.equal(p.check(900).allowed, true);
});

// ---------------------------------------------------------------- D65
const PAGE = (cls, loc, extra = '') => `package pages;\nimport io.appium.java_client.AppiumBy;\npublic class ${cls} {\n    static final Object LOGIN = AppiumBy.accessibilityId("${loc}");\n${extra}}\n`;
const HELPER = `    public void login(String u) {\n        field.clear();\n        field.sendKeys(u);\n        next.click();\n        waitFor(home);\n    }\n`;

test('Reviewer: invented locator, duplicate locator, copied method, secret, sleep, parallel class, missing case id', () => {
  const existing = [{ path: 'src/test/java/pages/LoginPage.java', content: PAGE('LoginPage', 'Username', HELPER) }];
  const after = `package tests;\nimport io.appium.java_client.AppiumBy;\npublic class NewTest {\n    static final Object A = AppiumBy.accessibilityId("Username");\n    static final Object B = AppiumBy.xpath("//x[@text='Invented']");\n    String pin = "482913";\n    @Test\n    public void t() throws Exception {\n        Thread.sleep(2000);\n    }\n${HELPER}}\n`;   // secret-scan: ignore (a made-up PIN the Reviewer must catch)
  const r = REVIEWER.review({ changes: [{ path: 'src/test/java/tests/NewTest.java', before: null, after }], existing, known: new Set(), origin: 'ai' });
  const rules = r.findings.map((f) => `${f.level}:${f.rule}`);
  assert.equal(r.verdict, 'block');
  assert.ok(rules.includes('warn:duplicate locator'), rules.join());
  assert.ok(r.findings.some((f) => f.rule === 'unknown locator' && /Invented/.test(f.text)));
  assert.ok(r.findings.some((f) => f.rule === 'copied code' && /LoginPage\.login/.test(f.text)));
  assert.ok(rules.includes('block:secret'));
  assert.ok(r.findings.some((f) => f.rule === 'framework rule' && /Thread\.sleep/.test(f.text)));
  assert.ok(rules.includes('warn:no test case id'));
  // a known locator (recorded on a screen) is not "invented"; rule-based output only gets notes
  const r2 = REVIEWER.review({ changes: [{ path: 'a/B.java', before: null, after: PAGE('B', 'Recorded') }], existing: [], known: new Set(['Recorded']), origin: 'rules' });
  assert.equal(r2.verdict, 'pass');
  const r3 = REVIEWER.review({ changes: [{ path: 'src/x/loginpage.java', before: null, after: 'class loginpage {}' }], existing, origin: 'ai' });
  assert.ok(r3.findings.some((f) => f.rule === 'duplicate class'));
});

test('Reviewer: team code removed outside the agent block is flagged; inside the block it is not', () => {
  const team = 'class T {\n    void teamOne() { a(); }\n    void teamTwo() { b(); }\n';
  const before = `${team}${BEGIN}\n    void gen() { old(); }\n${END}\n}\n`;
  const insideOnly = `${team}${BEGIN}\n    void gen() { fresh(); }\n${END}\n}\n`;
  assert.ok(!REVIEWER.review({ changes: [{ path: 'T.java', before, after: insideOnly }], origin: 'ai' }).findings.some((f) => f.rule === 'existing code removed'));
  const teamGone = insideOnly.replace('    void teamTwo() { b(); }\n', '');
  const f = REVIEWER.review({ changes: [{ path: 'T.java', before, after: teamGone }], origin: 'ai' }).findings.find((x) => x.rule === 'existing code removed');
  assert.ok(f && /teamTwo/.test(f.text));
});

test('Reviewer audit of an existing framework: duplicates across classes, secrets, copied code', () => {
  const files = [
    { path: 'src/test/java/pages/A.java', content: PAGE('A', 'Shared', HELPER) },
    { path: 'src/test/java/pages/B.java', content: PAGE('B', 'Shared', HELPER) },
    { path: 'src/test/java/pages/C.java', content: PAGE('C', 'Shared') },
    { path: 'src/test/resources/config.properties', content: 'user=abc\npassword=Secret123\nkey=env:LT_KEY\n' },
  ];
  const r = REVIEWER.audit(files);
  assert.equal(r.verdict, 'block');
  assert.ok(r.findings.some((f) => f.rule === 'duplicate locator' && f.level === 'warn' && /3 classes/.test(f.text)));
  assert.ok(r.findings.some((f) => f.rule === 'copied code' && /A\.login\(\), B\.login\(\)/.test(f.text)));
  const sec = r.findings.filter((f) => f.rule === 'secret');
  assert.equal(sec.length, 1); assert.equal(sec[0].line, 2);
});

test('review sessions: copy before, list changes, undo one file, undo all, keep', () => {
  const root = tmp(); const client = tmp();
  write(root, 'pom.xml', '<project/>'); write(root, 'src/test/java/A.java', 'class A {}\n'); write(root, 'target/x.java', 'ignored');
  const rs = new ReviewStore(client);
  const s = rs.begin({ root, origin: 'ai', label: 'Copilot' });
  assert.equal(rs.open(root).length, 1);
  write(root, 'src/test/java/A.java', 'class A { int x; }\n'); write(root, 'src/test/java/B.java', 'class B {}\n'); fs.unlinkSync(path.join(root, 'pom.xml'));
  write(root, 'target/y.java', 'build output is not part of a review');
  assert.deepEqual(rs.changes(s.id).map((c) => `${c.status}:${c.path}`), ['deleted:pom.xml', 'modified:src/test/java/A.java', 'added:src/test/java/B.java']);
  rs.undoFile(s.id, 'src/test/java/B.java');
  assert.ok(!fs.existsSync(path.join(root, 'src/test/java/B.java')));
  assert.equal(rs.get(s.id).decisions['src/test/java/B.java'].decision, 'undone');
  rs.finish(s.id, 'undone');
  assert.equal(fs.readFileSync(path.join(root, 'src/test/java/A.java'), 'utf8'), 'class A {}\n');
  assert.ok(fs.existsSync(path.join(root, 'pom.xml')));
  assert.equal(rs.changes(s.id).length, 0); assert.equal(rs.open(root).length, 0);
  const s2 = rs.begin({ root, origin: 'rules' }); write(root, 'src/test/java/C.java', 'class C {}\n');
  rs.finish(s2.id, 'merged'); assert.ok(fs.existsSync(path.join(root, 'src/test/java/C.java')));
  assert.throws(() => rs.undoFile(s2.id, '../../outside.txt'), /Bad file/);
});

// ---------------------------------------------------------------- D66
test('code history: what changed since the test last passed', () => {
  const client = tmp(); const root = tmp();
  write(root, 'src/test/java/LoginTest.java', 'v1'); write(root, 'src/test/java/Page.java', 'p1');
  const d1 = path.join(client, 'runs', 'r1'); CODEHIST.snapshot(client, d1, root);
  write(root, 'src/test/java/Page.java', 'p2'); write(root, 'src/test/java/New.java', 'n');
  const d2 = path.join(client, 'runs', 'r2'); assert.equal(CODEHIST.snapshot(client, d2, root), 3);
  const runs = [{ id: 'r1', startedAt: '2026-12-01', tests: [{ className: 'LoginTest', method: 'a', status: 'PASS' }] }, { id: 'r2', startedAt: '2026-12-02', tests: [{ className: 'LoginTest', method: 'a', status: 'FAIL' }] }];
  const pass = CODEHIST.lastPass(runs, runs[1], 'LoginTest#a', () => true);
  assert.equal(pass.id, 'r1');
  const ch = CODEHIST.changedFiles(CODEHIST.manifestOf(d1), CODEHIST.manifestOf(d2));
  assert.deepEqual(ch.map((x) => `${x.status}:${x.path}`).sort(), ['added:src/test/java/New.java', 'modified:src/test/java/Page.java']);
  assert.equal(CODEHIST.blob(client, CODEHIST.manifestOf(d1)['src/test/java/Page.java']), 'p1');
  assert.equal(CODEHIST.lastPass(runs, runs[1], 'Other#x', () => true), null);
});

test('healing then and now: renamed id, different screen, unchanged', () => {
  const fp = { resourceId: 'app:id/login', text: 'Log in', className: 'android.widget.Button', screenFingerprint: ['id:app:id/login', 'text:welcome', 'a11y:Username'] };
  const renamed = '<hierarchy><android.widget.TextView text="Welcome" resource-id="" /><android.widget.Button text="Log in" resource-id="app:id/signin" class="android.widget.Button" /><android.widget.EditText content-desc="Username" /></hierarchy>';
  const a = HEALCMP.compare(fp, renamed);
  assert.match(a.summary, /id changed \("app:id\/login" → "app:id\/signin"\)/);
  assert.deepEqual(a.rows.map((r) => r.state), ['changed', 'same', 'same']);
  const other = '<hierarchy><android.widget.TextView text="Settings" /></hierarchy>';
  assert.match(HEALCMP.compare(fp, other).summary, /different screen/);
  const same = '<hierarchy><android.widget.Button text="Log in" resource-id="app:id/login" class="android.widget.Button" /></hierarchy>';
  assert.match(HEALCMP.compare(fp, same).summary, /looks the same/);
  assert.match(HEALCMP.compare(null, same).summary, /No recording/);
  assert.match(HEALCMP.compare(fp, '').summary, /could not be read/);
});

// ---------------------------------------------------------------- D67
test('language check: which locators survive another language; pairing two captures; translation table', () => {
  assert.equal(LANG.classify('id', 'app:id/x'), 'safe');
  assert.equal(LANG.classify('accessibilityId', 'Username'), 'likely');
  assert.equal(LANG.classify('xpath', "//*[@text='Login']"), 'text');
  assert.equal(LANG.classify('xpath', "//*[@resource-id='a']"), 'safe');
  assert.equal(LANG.classify('androidUIAutomator', 'new UiSelector().textContains("Pay")'), 'text');
  const rd = LANG.readiness([{ name: 'A', strategies: [{ strategy: 'xpath', value: "//*[@text='A']" }, { strategy: 'id', value: 'x:id/a' }] }, { name: 'B', strategies: [{ strategy: 'xpath', value: "//*[@text='B']" }] }]);
  assert.deepEqual(rd.totals, { safe: 1, likely: 0, text: 1, position: 0, none: 0, all: 2 });
  const en = { width: 1000, height: 2000, elements: [
    { index: 1, kind: 'button', label: 'Login', text: 'Login', resourceId: 'x:id/login', bounds: [100, 100, 200, 80], locators: [{ strategy: 'id', value: 'x:id/login', unique: true }, { strategy: 'xpath', value: "//*[@text='Login']", unique: true }] },
    { index: 2, kind: 'label', label: 'Welcome', text: 'Welcome', bounds: [100, 300, 400, 50], locators: [{ strategy: 'xpath', value: "//*[@text='Welcome']", unique: true }] },
    { index: 3, kind: 'button', label: 'Help', text: 'Help', bounds: [800, 1900, 100, 50], locators: [] }] };
  const ar = { width: 1000, height: 2000, elements: [
    { index: 7, kind: 'button', label: 'دخول', text: 'دخول', resourceId: 'x:id/login', bounds: [700, 100, 200, 80], locators: [{ strategy: 'id', value: 'x:id/login', unique: true }, { strategy: 'xpath', value: "//*[@text='دخول']", unique: true }] },
    { index: 8, kind: 'label', label: 'أهلا', text: 'أهلا', bounds: [110, 305, 400, 50], locators: [{ strategy: 'xpath', value: "//*[@text='أهلا']", unique: true }] }] };
  const r = LANG.pairCaptures(en, ar);
  assert.deepEqual(r.totals, { elements: 3, paired: 2, bothLanguages: 1, translated: 2, unpaired: 1 });
  assert.deepEqual(r.pairs[0].sameLocator, { strategy: 'id', value: 'x:id/login' });
  assert.equal(r.pairs[1].by, 'position'); assert.match(r.pairs[1].advice, /ask the developers/);
  const props = LANG.translationsProperties(r.pairs, 'English', 'Arabic');
  assert.match(props, /^Login=\\u062f\\u062e\\u0648\\u0644$/m);
  assert.match(props, /^Welcome=/m);
});

// ---------------------------------------------------------------- MCP: reuse list + reviewer tools
test('MCP: generation_context lists reusable methods; review_changes and review_project work read-only', () => {
  const { aiTools } = require('../src/mcp/aiTools');
  const home = tmp(); const root = tmp(); const dir = path.join(home, 'acme'); fs.mkdirSync(dir, { recursive: true });
  write(root, 'src/test/java/pages/CommonPage.java', PAGE('CommonPage', 'Username', HELPER));
  write(root, 'src/test/java/pages/PaymentPage.java', PAGE('PaymentPage', 'Amount', HELPER.replace('login', 'pay')));
  const c = { id: 'acme', name: 'ACME', framework: { path: root } };
  const tools = aiTools({ store: { dir: () => dir }, client: () => c });
  const t = (n) => tools.find((x) => x.name === n);
  const ctx = t('generation_context').run({ client: 'acme', ids: [] });
  assert.deepEqual(ctx.reusableMethods, { CommonPage: ['login'] }, 'shared classes always; unrelated modules (Payment) left out to save tokens');
  assert.equal(typeof ctx.teamStyle, 'string');
  assert.deepEqual(ctx.projectClasses.pageObjects.sort(), ['CommonPage', 'PaymentPage']);
  assert.ok(ctx.rules.some((r) => /reusableMethods/.test(r)));
  assert.match(t('review_changes').run({ client: 'acme' }).note, /No work is waiting/);
  const rs = new ReviewStore(dir); rs.begin({ root, origin: 'ai', label: 'Copilot' });
  write(root, 'src/test/java/pages/HomePage.java', PAGE('HomePage', 'Username'));
  const rv = t('review_changes').run({ client: 'acme' });
  assert.equal(rv.verdict, 'warn'); assert.ok(rv.findings.some((f) => f.rule === 'duplicate locator'));
  const au = t('review_project').run({ client: 'acme' });
  assert.ok(au.findings.some((f) => f.rule === 'duplicate locator'));
});

test('IntelliJ/browser: the server home (MAA_HOME) is the agent home, not the default folder', () => {
  const home = tmp();
  const { createShim } = require('../standalone/vscodeShim');
  const shim = createShim({ home, extPath: path.join(__dirname, '..'), bus: { emit() {}, on() {} } });
  assert.equal(shim.vscode.workspace.getConfiguration('mobileAgent').get('homeDirectory'), home);
});

test('Reviewer stays fast on big real-world files (no regex backtracking)', () => {
  const long = `public class Big {\n${Array.from({ length: 400 }, (_, i) => `    public static final java.util.Map<String, java.util.List<String>> FIELD_${i} = new java.util.HashMap<String, java.util.List<String>>(); // ${'x '.repeat(40)}\n    public void m${i}(String a, String b) throws Exception { a.trim(); b.trim(); call(a, b); }`).join('\n')}\n}\n`;
  const t = Date.now();
  const ms = REVIEWER.methodsIn(long);
  REVIEWER.audit([{ path: 'src/Big.java', content: long }, { path: 'src/Big2.java', content: long.replace('class Big', 'class Big2') }]);
  assert.equal(ms.length, 400);
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
});

test('Reviewer: a change is judged on what it brought in; the audit gives lines and an overview', () => {
  const before = 'class D {\n    void a() {\n        try { x(); } catch (Exception e) { e.printStackTrace(); }\n        Thread.sleep(2000);\n    }\n}\n';
  const fixed = before.replace('        Thread.sleep(2000);\n', '        waitFor(home);\n');
  const r = REVIEWER.review({ changes: [{ path: 'src/D.java', before, after: fixed }], origin: 'manual' });
  assert.ok(!r.findings.some((f) => f.rule === 'framework rule'), JSON.stringify(r.findings));
  const worse = before.replace('waitFor', 'x').replace('    void a() {', '    void a() {\n        Thread.sleep(1);');
  assert.ok(!REVIEWER.review({ changes: [{ path: 'src/D.java', before, after: worse }], origin: 'manual' }).findings.some((f) => /Thread\.sleep/.test(f.text)), 'same rule already broken before: not new');
  const a = REVIEWER.audit([{ path: 'src/D.java', content: before }]);
  const sleep = a.findings.find((f) => /Thread\.sleep/.test(f.text));
  assert.equal(sleep.line, 4);
  assert.equal(a.byRule['framework rule: Uses Thread.sleep — use a wait instead.'].count, 1);
});

// ---- 8 Dec follow-up: negative login tests, short ids
const LOGINR = require('../src/review/loginRules');
const IDS = require('../src/core/ids');
const GLOBEX_LOGIN = `public class loginTest extends TestInit {
    @Test(priority = 1)
    public void testLoginWithInvalidPIN() {
        if (!sessionErrors) {
            ExtentManager.startTestFromProperty(pNode, TestCases.getTestCase("TC_02"));
            if (!afterLogin) {
                login(DataDriven.getUserByStatus("SY1"), GenerateRandomValue.getRandomPinValue(4));
            } else {
                ReloginWithPin(Pin);
            }
            Assertion.verifyContains(gettext(CommonPageObj.getErrorMessage()), MessageReader.getMessage("InvalidCredentialsText"));
        }
    }
    @Test(priority = 2)
    public void testLoginWithInvalidMobileNumber() {
        if (!sessionErrors) {
            if (!afterLogin) {
                login(DataDriven.getUserByStatus("SY3"), GenerateRandomValue.getRandomPinValue(4));
            } else {
                ReloginWithPin(Pin);
            }
        }
    }
    @Test(priority = 3)
    public void testValidLogin() {
        if (!afterLogin) {
            login(DataDriven.getUserByStatus("SY1"), DataDriven.getUserPinByStatus("SY1"));
        } else {
            ReloginWithPin(Pin);
        }
    }
}
`;
const LOGIN_FEATURE = { path: 'src/CommonFeature.java', content: 'public class CommonFeature {\n    public static void login(String msisdn, String pin) {\n        if (isDisplayed(getThreedots(), 10)) { if (MobileNumber != null && !MobileNumber.equalsIgnoreCase(msisdn)) { loginWithAnotherAccount(); } else { enterPinToLogin(pin, msisdn); return; } }\n    }\n}\n' };

test('Reviewer: a negative login test that re-logs in with the RIGHT PIN is a must-fix, with an exact correction', () => {
  const found = LOGINR.negativeLogins(GLOBEX_LOGIN, { projectFiles: [LOGIN_FEATURE] });
  assert.deepEqual(found.map((f) => [f.method, f.kind, f.line]), [['testLoginWithInvalidPIN', 'pin', 6], ['testLoginWithInvalidMobileNumber', 'number', 17]], 'the valid login (SY1 + its PIN) is not reported');
  // wrong PIN: the same wrong PIN in both branches
  let fixed = LOGINR.applyCorrection(GLOBEX_LOGIN, found[0].correction);
  assert.match(fixed, /String wrongPin = GenerateRandomValue\.getRandomPinValue\(4\);[^\n]*\n\s+if \(!afterLogin\) \{\n\s+login\(DataDriven\.getUserByStatus\("SY1"\), wrongPin\);\n\s+\} else \{\n\s+ReloginWithPin\(wrongPin\);\n\s+\}/);
  // wrong number: the full login every time (the project's login() handles a logged-in app)
  fixed = LOGINR.applyCorrection(fixed, LOGINR.negativeLogins(fixed, { projectFiles: [LOGIN_FEATURE] }).find((f) => f.kind === 'number').correction);
  assert.match(fixed, /\n\s+login\(DataDriven\.getUserByStatus\("SY3"\), GenerateRandomValue\.getRandomPinValue\(4\)\);   \/\/ the full login every time/);
  assert.deepEqual(LOGINR.negativeLogins(fixed, { projectFiles: [LOGIN_FEATURE] }), [], 'nothing left to report after both corrections');
  assert.equal(LOGINR.applyCorrection(fixed, found[0].correction), null, 'an old correction is never applied twice');
  // the wrong-number case gets advice only when the login method is not known to handle a logged-in app
  assert.equal(LOGINR.negativeLogins(GLOBEX_LOGIN, { projectFiles: [] }).find((f) => f.kind === 'number').correction, null);
  // audit + change review report it as must-fix with "Correct it for me"
  const a = REVIEWER.audit([{ path: 'src/loginTest.java', content: GLOBEX_LOGIN }, LOGIN_FEATURE]);
  assert.equal(a.findings.filter((f) => f.rule === 'negative login' && f.level === 'block' && f.autofix).length, 2);
  const r = REVIEWER.review({ changes: [{ path: 'src/loginTest.java', before: null, after: GLOBEX_LOGIN }], existing: [LOGIN_FEATURE], origin: 'ai' });
  assert.equal(r.verdict, 'block');
  // a change that does not touch these tests is not blamed for them
  const r2 = REVIEWER.review({ changes: [{ path: 'src/loginTest.java', before: GLOBEX_LOGIN, after: GLOBEX_LOGIN.replace('priority = 3', 'priority = 4') }], existing: [LOGIN_FEATURE], origin: 'manual' });
  assert.ok(!r2.findings.some((f) => f.rule === 'negative login'));
});

test('The style learner never takes a negative test\'s login as "the login"', () => {
  const { learnStyle } = require('../src/gen/styleLearner');
  const root = tmp(); const neg = 'if (!afterLogin) {\n            login(DataDriven.getUserByStatus("SY1"), GenerateRandomValue.getRandomPinValue(4));\n        } else {\n            ReloginWithPin(Pin);\n        }';
  for (let i = 0; i < 3; i++) write(root, `src/test/java/tests/Neg${i}Test.java`, `package tests;\npublic class Neg${i}Test extends TestInit {\n    @Test\n    public void a${i}() {\n        ${neg}\n    }\n}\n`);
  write(root, 'src/test/java/tests/PosTest.java', 'package tests;\npublic class PosTest extends TestInit {\n    @Test\n    public void b() {\n        if (!afterLogin) {\n            login(DataDriven.getUserByStatus("SY1"), DataDriven.getUserPinByStatus("SY1"));\n        } else {\n            ReloginWithPin(Pin);\n        }\n    }\n}\n');
  const st = learnStyle(root, require('../src/core/frameworkScanner').scanFramework(root));
  assert.ok(!st.login || !/Random/.test(st.login.statement), st.login && st.login.statement);
});

test('Ids are shown, downloaded and generated without the app package (other packages keep theirs)', () => {
  const vals = ['com.globex.wallet:id/buttonCancel', 'com.globex.wallet:id/ok', 'android:id/button1', 'com.android.permissioncontroller:id/permission_allow_button'];
  const pkg = IDS.appPackageOf(vals);
  assert.equal(pkg, 'com.globex.wallet');
  assert.deepEqual(vals.map((v) => IDS.shortId(v, pkg)), ['buttonCancel', 'ok', 'android:id/button1', 'com.android.permissioncontroller:id/permission_allow_button']);
  assert.equal(IDS.display('xpath', "//*[@resource-id='com.globex.wallet:id/ok']", pkg), "//*[@resource-id='com.globex.wallet:id/ok']", 'XPath keeps the full id (it needs it)');
  assert.equal(IDS.shortId('buttonCancel', pkg), 'buttonCancel');
});

test('The app package is never a system package, and XPath resource-ids count', () => {
  assert.equal(IDS.appPackageOf(['com.android.intentresolver:id/x', 'android:id/y', '//x[@resource-id="com.acme.consumer.dev:id/t"]']), 'com.acme.consumer.dev');
  assert.equal(IDS.appPackageOf(['com.google.android.permissioncontroller:id/a']), null);
});

test('A correction keeps the file\'s Windows line endings', () => {
  const crlf = GLOBEX_LOGIN.replace(/\n/g, '\r\n');
  const n = LOGINR.negativeLogins(crlf, { projectFiles: [LOGIN_FEATURE] })[0];
  const out = LOGINR.applyCorrection(crlf, n.correction);
  assert.equal((out.match(/(^|[^\r])\n/g) || []).length, 0, 'no line with a bare LF');
});
