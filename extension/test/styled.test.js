'use strict';
/** C26 (second half): learning an existing framework's house style and generating tests in it. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scanFramework } = require('../src/core/frameworkScanner');
const { learnStyle } = require('../src/gen/styleLearner');
const { generateStyled, annotationFor } = require('../src/gen/styledCodegen');
const { LocatorRepo } = require('../src/gen/locatorRepo');
const U = require('../src/gen/understand');

const ACME = path.join(__dirname, 'fixtures', 'acme-framework');
const TEAM = process.env.TEAM_PROJECT || '';   // a real team project on this computer (optional)

function setup(root) {
  const scan = scanFramework(root); const style = learnStyle(root, scan);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'styled-')); const repo = new LocatorRepo(dir);
  repo.importFromScan(scan.locators.rows, { classPrefix: style.naming.prefix });
  return { scan, style, repo, db: repo.load() };
}
const gen = (ctx, root, cases, links = {}) => generateStyled({ style: ctx.style, root, scan: ctx.scan, repo: ctx.db, links,
  analyses: cases.map((c) => U.analyzeCase(c, {}, { frameworkLogin: ctx.style.login && ctx.style.login.statement })),
  resolve: (p, sc) => ctx.repo.match(p, { screen: sc, db: ctx.db }) });

test('learns the house style of a framework from its own code', () => {
  const { style } = setup(ACME);
  assert.strictEqual(style.packages.tests, 'tests.acme.Consumer');
  assert.strictEqual(style.packages.pageObjects, 'framework.AcmeFramework.pageObjects');
  assert.strictEqual(style.test.baseClass, 'TestInit');
  assert.strictEqual(style.test.guardFlag, 'sessionErrors');
  assert.strictEqual(style.test.caseStart, 'ExtentManager.startTestFromProperty(pNode, TestCases.getTestCase("{ID}"))');
  assert.strictEqual(style.test.elseBranch, 'failTestCases("{ID}")');
  assert.strictEqual(style.test.methodCase, 'pascal');
  assert.strictEqual(style.helpers.tap.name, 'clickOnElement');
  assert.deepStrictEqual(style.helpers.type.params, ['WebElement', 'String']);
  assert.strictEqual(style.helpers.visible.name, 'isDisplayed');
  assert.match(style.login.statement, /^Consumerlogin\(DataDriven\.getUserByStatus\("SY1"\)/);
  assert.strictEqual(style.registry.file, 'src/test/resources/Config/TestCases.properties');
  assert.ok(/AndroidFindBy/.test(style.page.annotation), style.page.annotation);
  assert.ok(style.evidence.testShape.includes('sessionErrors'));
});

test('generates tests in that style, reusing existing elements and never touching existing classes', () => {
  const ctx = setup(ACME);
  const g = gen(ctx, ACME, [
    { key: 'k1', id: 'NEW_Topup_01', fields: { title: 'To verify top up amount', module: 'Topup', priority: 'Smoke', preconditions: 'User is logged in', steps: 'Enter Amount as 250\nTap on Next', expected: 'Top-Up Successful is displayed' } },
    { key: 'k2', id: 'ACME_Consumer_Topup_01', fields: { title: 'Something else', module: 'Topup', steps: 'Tap on Next', expected: 'Next is displayed' } },
    { key: 'k3', id: 'NEW_Gift_01', fields: { title: 'Gift card screen', module: 'Gift Card', steps: 'Tap on Gift card', expected: 'Gift card title is displayed' } },
  ]);
  const existing = new Set(ctx.scan.classes.map((c) => c.file.replace(/\\/g, '/')));
  for (const f of g.files) assert.ok(!existing.has(f.path), `must not overwrite ${f.path}`);
  const t = g.files.find((f) => /AcmeTopup\w*Test\.java$/.test(f.path));
  assert.ok(t, g.files.map((f) => f.path).join(', '));
  assert.match(t.content, /^package tests\.acme\.Consumer;/);
  assert.match(t.content, /public class AcmeTopupAgentTest extends TestInit/);                    // AcmeTopupTest exists -> new name
  assert.match(t.content, /if \(!sessionErrors\) \{\n\s+ExtentManager\.startTestFromProperty\(pNode, TestCases\.getTestCase\("NEW_Topup_01"\)\);/);
  assert.match(t.content, /Consumerlogin\(DataDriven\.getUserByStatus\("SY1"\)/);
  // this framework has no test-data file: the value is not written into code, the case is DRAFT instead
  assert.match(t.content, /\/\/ NOT AUTOMATED YET: Enter Amount as 250/);
  assert.ok(g.cases.find((c) => c.id === 'NEW_Topup_01').reasons.includes('no test-data reader learned'));
  assert.match(t.content, /Assertion\.verifyEqual\(String\.valueOf\(isDisplayed\(topupFeature\.getTopUpSuccessful\(\), 10\)\), "true"\);/);
  assert.match(t.content, /clickOnElement\(topupFeature\.getNextBtn\(\), "Next"\);/);           // existing element, through its feature
  assert.match(t.content, /\} else \{\n\s+failTestCases\("NEW_Topup_01"\);/);
  assert.match(t.content, /public void VerifyTopUpAmount\(\)/);
  assert.match(t.content, /import static utils\.MobileDriverUtility\.\*;/);
  // the existing id has another description -> a new, prefixed id instead of changing the existing one
  assert.ok(g.cases.find((c) => c.id === 'ACME_Consumer_Topup_01').idKey !== 'ACME_Consumer_Topup_01');
  const reg = g.appends.find((a) => a.file.endsWith('TestCases.properties'));
  assert.strictEqual(reg.entries.NEW_Topup_01, 'To verify top up amount');
  // unknown module -> new page object + feature in the learned packages; unknown element -> DRAFT
  const page = g.files.find((f) => /framework\/AcmeFramework\/pageObjects\/AcmeGiftCardPageObj(ect)?\.java$/.test(f.path));
  assert.ok(page, g.files.map((f) => f.path).join(', '));
  assert.match(page.content, /extends AppPageInit/);
  const gift = g.cases.find((c) => c.id === 'NEW_Gift_01');
  assert.ok(gift.draft && gift.reasons.some((r) => /no locator yet/.test(r)));
  assert.ok(g.files.some((f) => f.path.endsWith('AGENT.Generated.xml')));
});

test('locators are written in the learned annotation shape', () => {
  const xp = { page: { annotation: 'FindBy:xpath', xpath: { accessibility: ['content-desc', 'name'], text: ['text'], id: ['resource-id'] } } };
  assert.deepStrictEqual(annotationFor(xp, [{ strategy: 'accessibilityId', value: "Don't go", platform: 'both' }, { strategy: 'id', value: 'com.x:id/go', platform: 'android' }]),
    ['@FindBy(xpath = "//*[@content-desc=\\"Don\'t go\\"] | //*[@name=\\"Don\'t go\\"] | //*[@resource-id=\'com.x:id/go\']")']);
  const plat = { page: { annotation: 'AndroidFindBy:accessibility + iOSXCUITFindBy:accessibility' } };
  assert.deepStrictEqual(annotationFor(plat, [{ strategy: 'id', value: 'a:id/b', platform: 'android' }, { strategy: 'accessibilityId', value: 'Go', platform: 'ios' }]),
    ['@AndroidFindBy(id = "a:id/b")', '@iOSXCUITFindBy(accessibility = "Go")']);
  assert.strictEqual(annotationFor(xp, [{ strategy: 'androidUiAutomator', value: 'new UiSelector()', platform: 'android' }]), null);
});

test('a match on another screen is never used silently', () => {
  const ctx = setup(ACME);
  const g = gen(ctx, ACME, [{ key: 'k', id: 'X_1', fields: { title: 'x', module: 'Settings', steps: 'Tap on Next', expected: 'Next is displayed' } }]);
  const c = g.cases[0];
  assert.ok(c.draft && c.reasons.some((r) => /another screen|on the .* screen/.test(r)), JSON.stringify(c.reasons));
});

test('real team project (TEAM_PROJECT): style learned and tests generated like the team writes them', { skip: !fs.existsSync(TEAM) && 'set TEAM_PROJECT to a real team project to run this' }, () => {
  const ctx = setup(TEAM);
  const s = ctx.style;
  assert.strictEqual(s.page.annotation, 'FindBy:xpath');
  assert.deepStrictEqual(s.page.xpath.accessibility, ['content-desc', 'name']);
  assert.strictEqual(s.helpers.visible.params.length, 2);
  assert.strictEqual(s.assertions.bool, 'Assertion.verifyEqual(String.valueOf({BOOL}), MessageReader.getMessage("True"))');
  assert.match(s.messages.file, /messages_en/);
  const g = gen(ctx, TEAM, [{ key: 'k', id: 'AGT_Login_01', fields: { title: 'To verify login screen shows the language selector', module: 'Login', priority: 'P0', steps: 'Tap on Next', expected: 'Selected language is displayed\n"Welcome back" message is displayed' } }]);
  const t = g.files.find((f) => /tests\/\w+\/\w+\/\w*Login\w*Test\.java$/.test(f.path)).content;
  assert.match(t, /@Test\(priority = 1, groups = \{"P0"\}\)/);
  assert.match(t, /Assertion\.verifyEqual\(String\.valueOf\(isDisplayed\(\w+\.getLanguageSelector\(\), \d+\)\), MessageReader\.getMessage\("True"\)\);/);
  assert.match(t, /MessageReader\.getMessage\("AGT_Login_01_Expected\d"\)/);
  assert.ok(g.appends.some((a) => /messages_en/.test(a.file) && Object.values(a.entries).includes('Welcome back')));
});
