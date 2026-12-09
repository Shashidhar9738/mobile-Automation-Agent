'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const { scanDoctor } = require('../src/core/frameworkDoctor'); const { proveFix, applyPlan, history, undoFix, replaceInCode } = require('../src/core/doctorFix');

const J = 'src/test/java/';
const FIND = '    @FindBy(xpath = "//*[@text=\'Next\']")\n';
function project(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-c63-'));
  const page = (n, f) => `package framework.AppFramework.pageObjects;\nimport stub.*;\n\npublic class ${n} {\n${FIND}    private WebElement ${f};\n\n    public WebElement get${f[0].toUpperCase()}${f.slice(1)}() {\n        return ${f};\n    }\n}\n`;
  const files = {
    'stub/FindBy.java': 'package stub;\npublic @interface FindBy { String xpath(); }\n',
    'stub/Getter.java': 'package stub;\npublic @interface Getter {}\n',
    'stub/WebElement.java': 'package stub;\npublic class WebElement { public void click() {} }\n',
    'framework/AppFramework/common/pageObject/CommonPageObj.java': `package framework.AppFramework.common.pageObject;\nimport stub.*;\n\npublic class CommonPageObj {\n    @Getter\n${FIND}    private static WebElement nextButton;\n    public static WebElement getNextButton() { return nextButton; }\n    public static void tap() { getNextButton().click(); }\n}\n`,
    'framework/AppFramework/pageObjects/APageObj.java': page('APageObj', 'nextA'),
    'framework/AppFramework/pageObjects/BPageObj.java': page('BPageObj', 'nextB'),
    'tests/ATest.java': 'package tests;\nimport framework.AppFramework.pageObjects.*;\n\npublic class ATest {\n    APageObj a = new APageObj();\n    BPageObj b = new BPageObj();\n    // a.getNextA() in a comment stays\n    public void go() { a.getNextA().click(); b.getNextB().click(); System.out.println("a.getNextA()"); }\n}\n',
    ...extra,
  };
  for (const [f, s] of Object.entries(files)) { const p = path.join(root, J, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s.split('\n').join('\r\n')); }
  return root;
}
const read = (root, f) => fs.readFileSync(path.join(root, J, f), 'utf8');
const bin = (n) => { const exe = process.platform === 'win32' ? '.exe' : ''; const c = [process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, 'bin', n + exe), ...String(process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, n + exe))].filter(Boolean); return c.find((f) => { try { return fs.statSync(f).size > 0; } catch { return false; } }); };
const javac = bin('javac'); const javap = bin('javap');
const compile = async (dir) => {
  const out = path.join(dir, 'target', 'test-classes'); fs.mkdirSync(out, { recursive: true }); const list = []; const w = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? w(path.join(d, e.name)) : list.push(path.join(d, e.name)))); w(path.join(dir, J));
  try { execFileSync(javac, ['-d', out, ...list], { stdio: 'pipe' }); return { ok: true, output: '' }; } catch (e) { return { ok: false, output: String(e.stderr) }; }
};

test('Doctor: checks that can never pass, cases without a check and commented-out checks are found; helpers that check are not reported', () => {
  const root = project({ 'tests/BTest.java': `package tests;
public class BTest {
    @Test(priority = 1)
    public void one() {
        if (!sessionErrors) {
            startTestFromProperty(getTestCase("T1"));
            Assertion.verifyEqual(String.valueOf(a.getNextA()), "True");
            startTestFromProperty(getTestCase("T2"));
            a.open();
            // Assertion.verifyEqual(x, y);
            startTestFromProperty(getTestCase("T3"));
            checkAll();
        } else {
            startTestFromProperty(getTestCase("T9"));
        }
    }
    @Test(enabled = false)
    public void off() { startTestFromProperty(getTestCase("T8")); }
    public void checkAll() { Assertion.verifyEqual("a", "a"); }
}
` });
  const r = scanDoctor(root); const of = (x) => r.findings.filter((f) => f.rule === x);
  assert.deepStrictEqual(of('neverPasses').map((f) => f.line), [7]);
  assert.deepStrictEqual(of('noCheck').map((f) => f.id), ['T2']);
  assert.ok(of('noCheck')[0].detail.includes('its check is commented out'));
  assert.ok(r.score < 100 && r.scoreParts.reduce((n, p) => n + p.lost, 0) === 100 - r.score, 'every lost point is listed');
});

test('Doctor: one class using a locator for several elements is left to a person', () => {
  const root = project({ 'framework/AppFramework/pageObjects/CPageObj.java': `package framework.AppFramework.pageObjects;\nimport stub.*;\npublic class CPageObj {\n${FIND}    private WebElement amount;\n${FIND}    private WebElement total;\n    public WebElement getAmount() { return amount; }\n    public WebElement getTotal() { return total; }\n}\n`, 'tests/CTest.java': 'package tests;\nclass CTest { void x(framework.AppFramework.pageObjects.CPageObj c) { c.getAmount(); c.getTotal(); } }\n' });
  const g = scanDoctor(root).groups[0];
  assert.strictEqual(g.fixable, false); assert.match(g.reason, /person must check/);
});

test('Doctor: text in quotes and comments is never changed', () => {
  assert.deepStrictEqual(replaceInCode('x(getA()); // getA()\n"getA()" /* getA() */ getA()', /(?<![\w.])getA\(\)/, 'C.getB()'), { out: 'x(C.getB()); // getA()\n"getA()" /* getA() */ C.getB()', n: 2 });
});

test('Doctor: a fix is proved on a copy, applied, and undone exactly', { skip: !javac || !javap }, async () => {
  const root = project(); const before = read(root, 'tests/ATest.java');
  const plan = await proveFix({ root, ids: ['L1'], compile, javap });
  assert.strictEqual(read(root, 'tests/ATest.java'), before, 'the project is not touched while proving');
  assert.deepStrictEqual(plan.proof, [{ name: 'CommonPageObj.nextButton', before: 3, after: 3 }]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-bk-')); const bk = path.join(home, 'doctor-backups', 'f1'); applyPlan(plan, bk);
  assert.deepStrictEqual(history(home).map((h) => [h.state, h.root, h.score]), [['applied', root, plan.score]]);
  const after = read(root, 'tests/ATest.java');
  assert.match(after, /CommonPageObj\.getNextButton\(\)\.click\(\); CommonPageObj\.getNextButton\(\)\.click\(\);/);
  assert.match(after, /\/\/ a\.getNextA\(\) in a comment stays/); assert.match(after, /println\("a\.getNextA\(\)"\)/);
  assert.ok(!/[^\r]\n/.test(after), 'Windows line endings kept');
  assert.ok(!/nextA/.test(read(root, 'framework/AppFramework/pageObjects/APageObj.java')));
  assert.strictEqual(scanDoctor(root).groups.length, 0);
  assert.strictEqual(undoFix(home, 'f1').restored, plan.files.length); assert.strictEqual(read(root, 'tests/ATest.java'), before);
  assert.strictEqual(history(home)[0].state, 'undone'); assert.ok(history(home)[0].undoneAt);
  assert.throws(() => undoFix(home, 'f1'), /already undone/); assert.throws(() => undoFix(home, '../f1'), /Unknown fix/);
  fs.rmSync(root, { recursive: true }); assert.strictEqual(history(home)[0].state, 'missing');
  fs.writeFileSync(path.join(bk, 'fix.json'), '{broken'); assert.deepStrictEqual(history(home), []); assert.deepStrictEqual(history(path.join(home, 'none')), []);
});

test('Doctor: a file edited after the proof blocks the fix; a file edited after the fix stops undo completely; a damaged backup too', { skip: !javac || !javap }, async () => {
  const root = project(); const plan = await proveFix({ root, ids: ['L1'], compile, javap }); const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-bk-')); const bk = path.join(home, 'doctor-backups', 'f1');
  const f = path.join(root, J, 'tests/ATest.java'); const orig = fs.readFileSync(f); fs.appendFileSync(f, '// mine');
  const other = read(root, 'framework/AppFramework/pageObjects/APageObj.java');
  assert.throws(() => applyPlan(plan, bk), /changed since the proof/); assert.strictEqual(read(root, 'framework/AppFramework/pageObjects/APageObj.java'), other);
  fs.writeFileSync(f, orig); applyPlan(plan, bk); fs.appendFileSync(f, '// mine');
  const page = read(root, 'framework/AppFramework/pageObjects/APageObj.java'); const t = read(root, 'tests/ATest.java');
  assert.strictEqual(history(home)[0].state, 'changed'); assert.throws(() => undoFix(home, 'f1'), /Nothing was undone.*ATest/);
  assert.strictEqual(read(root, 'framework/AppFramework/pageObjects/APageObj.java'), page, 'no file is half undone'); assert.match(read(root, 'tests/ATest.java'), /mine$/);
  fs.writeFileSync(f, t.replace(/\/\/ mine$/, '')); fs.appendFileSync(path.join(bk, J, 'tests/ATest.java'), 'x'); assert.throws(() => undoFix(home, 'f1'), /damaged/); assert.strictEqual(read(root, 'framework/AppFramework/pageObjects/APageObj.java'), page);
});

test('Doctor: a change that moves another call by mistake is caught and nothing is returned', { skip: !javac || !javap }, async () => {
  const root = project(); let n = 0;
  const tamper = async (dir) => { if (++n === 2) { const f = path.join(dir, J, 'tests/ATest.java'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('System.out.println', 'System.err.println').replace('.click();', '.click(); b.toString();')); } return compile(dir); };
  await assert.rejects(proveFix({ root, ids: ['L1'], compile: tamper, javap }), /Another call changed/);
  n = 0; const lose = async (dir) => { if (++n === 2) { const f = path.join(dir, J, 'tests/ATest.java'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('CommonPageObj.getNextButton().click(); CommonPageObj', 'CommonPageObj')); } return compile(dir); };
  await assert.rejects(proveFix({ root, ids: ['L1'], compile: lose, javap }), /does not match|Another call changed/);
  await assert.rejects(proveFix({ root, ids: ['L1'], compile: async () => ({ ok: false, output: 'x' }), javap }), /does not compile even before/);
});
