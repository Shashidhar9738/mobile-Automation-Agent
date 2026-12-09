'use strict';
// 0.10.12: drafts in the Run page's test list · the full TestNG lifecycle in BaseTest · the framework rules file
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../src/run/runner');
const G = require('../src/generator/standardFramework');
const { lint } = require('../src/gen/lint');

test('discoverTests: drafts are marked, with their open points and line', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-drafts-'));
  const dir = path.join(root, 'src/test/java/a/tests'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'LoginTest.java'), `package a.tests;
/** Login tests. */
public class LoginTest extends BaseTest {
    /**
     * TC_01 — log in.
     * DRAFT (will not run until resolved):
     *  - no locator yet for "PIN"
     *  - login user / PIN not confirmed
     */
    @Test(enabled = false, description = "DRAFT TC_01: log in")
    public void login() {
    }

    /** TC_02 — ready. */
    @Test(description = "TC_02: log out")
    public void logout() {
    }

    @Test(enabled = false)
    public void parked() {
    }
}
`);
  const [c] = R.discoverTests(root);
  const by = Object.fromEntries(c.methods.map((m) => [m.name, m]));
  assert.deepStrictEqual([by.login.enabled, by.login.draft], [false, true]);
  assert.deepStrictEqual(by.login.reasons, ['no locator yet for "PIN"', 'login user / PIN not confirmed']);
  assert.strictEqual(by.login.line, 11);
  assert.deepStrictEqual([by.logout.enabled, by.logout.draft, by.logout.reasons], [true, false, []]);
  assert.deepStrictEqual([by.parked.enabled, by.parked.draft], [false, false]);   // switched off by a person, not a draft
});

test('generated BaseTest holds every TestNG hook, all alwaysRun, with a per-class session option', () => {
  const j = G.baseTestJava('com.acme');
  for (const h of ['BeforeSuite', 'BeforeTest', 'BeforeClass', 'BeforeMethod', 'AfterMethod', 'AfterClass', 'AfterTest', 'AfterSuite']) {
    assert.match(j, new RegExp(`import org\\.testng\\.annotations\\.${h};`));
    assert.match(j, new RegExp(`@${h}\\(alwaysRun = true\\)`));
  }
  assert.match(j, /Config\.get\("app\.session", "method"\)/);
  assert.match(j, /Evidence\.captureFailure/);
});

test('generated project: BaseTest, app.session setting, README lifecycle and .github/copilot-instructions.md', () => {
  const r = G.generateStandardFramework({ clientName: 'Acme', app: { androidPackage: 'com.acme', androidActivity: '.Main' }, environments: [{ name: 'QA' }] });
  const file = (p) => (r.files.find((f) => f.path.endsWith(p)) || {}).content || '';
  assert.match(file('core/BaseTest.java'), /@AfterSuite\(alwaysRun = true\)/);
  assert.match(file('qa.properties'), /^app\.session=method$/m);
  assert.match(file('README.md'), /## TestNG lifecycle/);
  const rules = file('.github/copilot-instructions.md');
  assert.match(rules, /\| `@BeforeClass` \|/);
  assert.match(rules, /extends `BaseTest`/);
  assert.match(rules, /DRAFT \(will not run until resolved\):/);
  assert.ok(!/\\`/.test(rules), 'no stray escapes in the markdown');
});

test('lint: a test that starts the app itself, run-wide hooks in a test, a hook hidden by its name', () => {
  const t = (body) => lint([{ path: 'src/test/java/a/tests/XTest.java', content: `package a.tests;\npublic class XTest extends BaseTest {\n${body}\n    @Test\n    public void x() {\n    }\n}\n` }]).map((i) => i.text);
  assert.ok(t('    @BeforeMethod\n    public void up() { DriverManager.start(); }').some((x) => /starts or stops the app itself/.test(x)));
  assert.ok(t('    @BeforeSuite\n    public void once() { }').some((x) => /@BeforeSuite in a test class/.test(x)));
  assert.ok(t('    @BeforeMethod(alwaysRun = true)\n    public void startApp() { }').some((x) => /overrides that hook/.test(x)));
  assert.deepStrictEqual(t('    @BeforeMethod(alwaysRun = true)\n    public void logIn() { }'), []);
});
