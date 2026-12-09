'use strict';
// C44: a client project as a copy of another client's framework, and the generator rules added with it
// (implicit login, "check" that only looks, recorded screen navigation, screen proofs, fill-in data, env: secrets).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cloneFramework, writeClone, inheritStyle } = require('../src/generator/frameworkClone');
const { scanFramework } = require('../src/core/frameworkScanner');
const { learnStyle } = require('../src/gen/styleLearner');
const { generateStyled } = require('../src/gen/styledCodegen');
const { LocatorRepo } = require('../src/gen/locatorRepo');
const CG = require('../src/gen/codegen');
const U = require('../src/gen/understand');

const ACME = path.join(__dirname, 'fixtures', 'acme-framework');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, text) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

/** A small framework shaped like the ACME one (fake values only). */
function sourceFramework() {
  const r = tmp('src-fw-');
  put(r, 'pom.xml', '<project><dependencies>\n    </dependencies></project>');
  put(r, 'src/test/java/initializers/TestInit.java', 'package initializers;\nimport framework.SrcFramework.common.features.CommonFeature;\npublic class TestInit { public static boolean sessionErrors; public static String MobileNumber; public static boolean afterLogin; public static Object pNode; }');
  put(r, 'src/test/java/globalConstants/TextConstants.java', 'package globalConstants;\npublic class TextConstants { public enum ConfigurationValues { LAMBDATEST_ACCESS_KEY("abcd1234fake"), LAMBDATEST_USER_ID("someuser"), TIMEOUT("30"); ConfigurationValues(String v) {} } }'); // secret-scan: ignore
  put(r, 'src/test/java/utils/MobileDriverUtility.java', [
    'package utils;',
    'public class MobileDriverUtility {',
    '    public static void clickOnElement(WebElement targetElement, String elementDescription) {',
    '        try { targetElement.click(); } catch (NullPointerException | NoSuchElementException | TimeoutException e) {',
    '            sessionErrors = true;',
    '        }',
    '    }',
    '    public static void setText(WebElement inputField, String inputText, String fieldDescription) {',
    '        try { System.out.println("Entered \'" + inputText + "\' in field: " + fieldDescription); } catch (NoSuchElementException | TimeoutException e) {',
    '            sessionErrors = true;',
    '        }',
    '    }',
    '    void x() { CommonPageObj.getDoneBtn(); }',
    '}'].join('\n'));
  put(r, 'src/test/java/propertyManagement/TestData.java', 'package propertyManagement;\npublic class TestData { static java.util.Properties properties; public static String getProperty(String name) {\n        return properties.getProperty(name);\n    } }');
  put(r, 'src/test/java/framework/SrcFramework/common/pageObject/CommonPageObj.java', 'public class CommonPageObj {\n    @Getter\n    @FindBy(xpath = "//*[@content-desc=\'Done\']")\n    private static WebElement DoneBtn;\n}');
  put(r, 'src/test/java/framework/SrcFramework/common/features/CommonFeature.java', 'public class CommonFeature {\n    public static String environment = "x";\n}');
  put(r, 'src/test/java/framework/SrcFramework/pageObjects/SrcHomePageObj.java', 'class SrcHomePageObj {}');
  put(r, 'src/test/java/tests/src/Consumer/SrcHomeTest.java', 'class SrcHomeTest {}');
  put(r, 'src/test/resources/Config/MobileProperty/android.mobile.properties', 'device.name = Pixel 9\nlambdaTest.accessKey = abcd1234fake\nsrc.consumer.app.package = com.src.app\nsrc.consumer.lambdaTest.app = lt://APP123\n'); // secret-scan: ignore
  put(r, 'src/test/resources/Config/ProjectProperty/src.project.properties', 'money.web.url = https://src.example.com\nmoney.db.password = hunter22\notp.api.baseUrl = https://src.example.com/otp\n'); // secret-scan: ignore
  put(r, 'src/test/resources/Config/ProjectProperty/other.project.properties', 'x = 1\n');
  put(r, 'src/test/resources/AppData/credentials.xlsx', 'not really excel');
  put(r, 'src/test/resources/test-config.properties', 'env=src\n');
  return r;
}

test('copying a framework: same base classes, other client\'s app code left out, secrets out, healing and OTP in', () => {
  const src = sourceFramework();
  const r = cloneFramework({ sourceRoot: src, from: { name: 'Src', env: 'src' }, to: { name: 'New', env: 'new' }, product: 'consumer',
    login: { user: { name: 'Mobile', screen: 'Login', strategies: [{ strategy: 'accessibilityId', value: 'mobile field' }] } },
    loginData: { msisdn: '0900000000', pin: 'env:NEW_PIN' }, otp: { url: 'https://new.example.com/otp/{mobile}', field: 'otp' },
    app: { package: 'com.new.app', appId: 'lt://APP999', deviceName: 'Pixel 10', deviceVersion: '16' } });
  const by = (p) => r.files.find((f) => f.path === p);
  const paths = r.files.map((f) => f.path);
  assert.ok(!paths.some((p) => /SrcHome|tests\/src\//.test(p)), 'the other client\'s screens and tests are not copied');
  assert.ok(!paths.some((p) => /AppData|other\.project/.test(p)), 'their data files and other environments are not copied');
  assert.match(by('src/test/java/initializers/TestInit.java').content, /import framework\.NewFramework\.common\.features\.CommonFeature;/);
  const tc = by('src/test/java/globalConstants/TextConstants.java').content;
  assert.match(tc, /LAMBDATEST_ACCESS_KEY\(System\.getenv\(\)\.getOrDefault\("LT_ACCESS_KEY", ""\)\)/);
  assert.match(tc, /TIMEOUT\("30"\)/, 'non-secret constants unchanged');
  assert.ok(!tc.includes('abcd1234fake'));
  const mob = by('src/test/resources/Config/MobileProperty/android.mobile.properties').content;
  assert.match(mob, /lambdaTest\.accessKey\s*=\s*env:LT_ACCESS_KEY/);
  assert.match(mob, /new\.consumer\.app\.package\s*=\s*com\.new\.app/);
  assert.match(mob, /new\.consumer\.lambdaTest\.app\s*=\s*lt:\/\/APP999/);
  const proj = by('src/test/resources/Config/ProjectProperty/new.project.properties').content;
  assert.match(proj, /money\.db\.password\s*=\s*env:NEW_MONEY_DB_PASSWORD/);
  assert.match(proj, /money\.web\.url\s*=\s*$/m, 'the other client\'s servers are emptied');
  assert.match(proj, /otp\.api\.baseUrl\s*=\s*https:\/\/new\.example\.com\/otp$/m);
  const mdu = by('src/test/java/utils/MobileDriverUtility.java').content;
  assert.match(mdu, /AgentSupport\.healTap\(elementDescription, e\)/);
  assert.match(mdu, /AgentSupport\.healType\(fieldDescription, inputText, e\)/);
  assert.match(mdu, /AgentSupport\.mask\(inputText, fieldDescription\)/, 'PINs are not logged');
  assert.match(by('src/test/java/propertyManagement/TestData.java').content, /utils\.AgentSupport\.resolve\(properties\.getProperty\(name\)\)/);
  const cpo = by('src/test/java/framework/NewFramework/common/pageObject/CommonPageObj.java').content;
  assert.match(cpo, /private static WebElement DoneBtn;/, 'elements the base classes use are kept');
  assert.match(cpo, /@FindBy\(xpath = "\/\/\*\[@content-desc='mobile field'\]"\)\n\s+private static WebElement mobileNumberField;/);
  const cf = by('src/test/java/framework/NewFramework/common/features/CommonFeature.java').content;
  assert.match(cf, /OtpFlow\.enterIfAsked\(msisdn\);/);
  assert.match(by('src/test/resources/Config/TestData.properties').content, /login\.pin = env:NEW_PIN/);
  assert.match(by('pom.xml').content, /mobile-agent-runtime/);
  assert.ok(r.report.secrets.length >= 3 && r.report.patched.length >= 4, JSON.stringify(r.report));
  const out = path.join(tmp('clone-out-'), 'p');
  writeClone(out, r);
  assert.ok(fs.existsSync(path.join(out, 'AGENT_CHANGES.md')));
  assert.throws(() => writeClone(out, r), /not empty/);
  for (const f of r.files.filter((x) => x.content)) assert.ok(!/hunter22|abcd1234fake/.test(f.content), `${f.path} keeps a secret`); // secret-scan: ignore
});

test('the copy inherits the source style with its own packages, login, OTP and healing', () => {
  const scan = scanFramework(ACME); const style = learnStyle(ACME, scan);
  const s = inheritStyle(style, { from: { name: 'Acme', env: 'acme' }, to: { name: 'New', env: 'new' } }, 'Consumerlogin(TestData.getProperty("login.msisdn"), TestData.getProperty("login.pin"));');
  assert.equal(s.packages.tests, 'tests.new.Consumer');
  assert.equal(s.packages.pageObjects, 'framework.NewFramework.pageObjects');
  assert.equal(s.naming.prefix, 'New');
  assert.match(s.login.staticImport, /framework\.NewFramework\.common\.features\.CommonFeature/);
  assert.ok(s.otp && s.healing && s.source === 'inherited');
  assert.ok(!Object.keys(s.imports).some((k) => /^Acme/.test(k)), 'the source client\'s own classes are not imported');
});

/** Generator setup on the ACME style with a hand-made repository (recorded screens + paths). */
function genCtx() {
  const scan = scanFramework(ACME); const style = learnStyle(ACME, scan);
  style.otp = { fqn: 'utils.OtpFlow', call: 'OtpFlow.enterIfAsked(TestData.getProperty("login.msisdn"))' };
  style.healing = true;
  style.testData = { reader: 'TestData.getProperty', file: 'src/test/resources/Config/TestData.properties' };
  style.imports = { ...(style.imports || {}), TestData: 'propertyManagement.TestData' };
  const repo = new LocatorRepo(tmp('repo-')); const db = repo.load();
  const add = (name, screen, value, fp) => repo.add(db, { name, screen, strategy: 'accessibilityId', value, source: 'screen', fingerprint: fp || { kindFamily: 'tappable' } });
  add('Hamburger', 'Home Screen', 'Hamburger icon');
  add('Send Money', 'Home Screen', 'Send Money');
  add('Profile Details', 'Hamburger Menu', 'profile details label');
  add('Profile Details header', 'Profile Details', 'Profile Details');
  add('Full Name', 'Profile Details', 'full name');
  add('Notifications', 'Profile Details', 'notifications switch', { kindFamily: 'toggle' });
  add('Amount', 'Transfer', 'amount field', { kindFamily: 'input' });
  add('PIN', 'Transfer', 'pin field', { kindFamily: 'input' });
  add('Forgot your PIN?', 'Login', 'forget pin');
  repo.setScreenPath(db, 'Hamburger Menu', ['Hamburger icon']);
  repo.setScreenPath(db, 'Profile Details', ['Hamburger icon', 'profile details label']);
  repo.setScreenPath(db, 'Profile Details', ['Hamburger icon', 'settings text', 'profile details label']);   // longer: ignored
  repo.setScreenPath(db, 'Transfer', ['Send Money']);
  return { scan, style, repo, db };
}
const run = (ctx, cases, answers = {}) => generateStyled({ style: ctx.style, root: ACME, scan: ctx.scan, repo: ctx.db, links: {}, strictScreens: false,
  analyses: cases.map((c) => U.analyzeCase(c, { client: {}, case: answers[c.key] || {} }, { frameworkLogin: ctx.style.login.statement })),
  resolve: (p, sc) => ctx.repo.match(p, { screen: sc, db: ctx.db }) });
const body = (g, id) => { const f = g.files.find((x) => x.content.includes(`getTestCase("${id}")`)); const t = f.content; const i = t.indexOf(`getTestCase("${id}")`); return t.slice(i, t.indexOf('} else {', i)); };

test('a case that starts behind the login logs in, opens the recorded way to the screen, and "check" only looks', () => {
  const ctx = genCtx();
  assert.equal(ctx.db.screens['Profile Details'].path.length, 2, 'the shortest recorded path is kept');
  const g = run(ctx, [{ key: 'k1', id: 'P_34', fields: { title: 'To verify full name', module: 'Profile Details', preconditions: 'User should have registered profile details.',
    steps: 'Navigate to Profile Details.\nCheck the Full Name field.', expected: 'Full Name is displayed' } }]);
  const b = body(g, 'P_34');
  const order = ['Consumerlogin(', '"Hamburger"', '"Profile Details"', 'getFullName(), '].map((x) => b.indexOf(x));
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), b);
  assert.match(b, /to the Profile Details screen, tap 1 of 2 \(added by the agent, as recorded\)/);
  assert.ok(!b.includes('getProfileDetailsHeader()'), 'a screen\'s header is not tapped');
  assert.ok(!/getAttribute\("checked"\)/.test(b), '"Check the Full Name field" does not tap it');
  assert.match(b, /\/\/ also: Full Name is displayed/, 'the same check is written once');
  assert.ok(g.fingerprints['Full Name'] && g.fingerprints.Hamburger, 'healing descriptions for the elements used');
});

test('a real switch is still switched; "on the Login screen" is not a login; a screen is proved by its own title', () => {
  const ctx = genCtx();
  const g = run(ctx, [
    { key: 'k1', id: 'P_40', fields: { title: 'Notifications', module: 'Profile Details', preconditions: 'User is logged in', steps: 'Open the Hamburger menu\nTap Profile Details\nCheck the Notifications switch', expected: 'Profile Details screen is displayed' } },
    { key: 'k2', id: 'L_09', fields: { title: 'Forgot PIN link', module: 'Login', preconditions: 'User is on Main Login screen', steps: 'Navigate to Main Login screen\nTap Forgot your PIN?', expected: 'Forgot your PIN? is displayed' } },
  ]);
  const a = body(g, 'P_40');
  assert.match(a, /getAttribute\("checked"\)/);
  assert.equal((a.match(/"Hamburger"/g) || []).length, 1, 'the case opens the menu itself: nothing added');
  assert.match(a, /clickOnElement\(profileDetailsFeature\.getProfileDetails\(\), "Profile Details"\);   \/\/ Tap Profile Details/, 'the menu item is tapped, not the header');
  assert.match(a, /isDisplayed\(profileDetailsFeature\.getProfileDetailsHeader\(\), \d+\)/, 'the screen check uses the screen\'s header');
  const l = body(g, 'L_09');
  assert.ok(!l.includes('Consumerlogin('), l);
  assert.match(l, /the app starts on the Login screen/);
});

test('fill-in-later data skips the test; a PIN comes from an env: reference; OTP only on the OTP screen', () => {
  const ctx = genCtx();
  const g = run(ctx, [{ key: 'k1', id: 'T_1', fields: { title: 'Transfer', module: 'Transfer', preconditions: 'User is logged in',
    steps: 'Tap Send Money\nEnter amount as @testdata\nEnter PIN\nEnter OTP', expected: 'Amount is displayed' } }],
  { k1: { 'value:pin': 'env:NEW_PIN' } });
  const b = body(g, 'T_1');
  const f = g.files.find((x) => x.content.includes('getTestCase("T_1")')).content;
  assert.match(f, /throw new SkipException\("Fill in " \+ key/);
  assert.match(f, /import org\.testng\.SkipException;/);
  const data = g.appends.find((x) => /TestData/.test(x.file)).entries;
  assert.ok(Object.values(data).includes('env:NEW_PIN'), JSON.stringify(data));
  assert.ok(!Object.values(data).some((v) => /^\d{4,}$/.test(String(v))), 'no secret value is written');
  assert.match(b, /OtpFlow\.enterIfAsked\(TestData\.getProperty\("login\.msisdn"\)\)/);
  assert.match(f, /import utils\.OtpFlow;/);
});

test('agent-owned classes are regenerated in place; stale generated files are removed unless edited', () => {
  const root = tmp('own-');
  CG.writeGenerated(root, [{ path: 'src/A.java', content: 'a' }, { path: 'src/B.java', content: 'b' }, { path: 'src/C.java', content: 'c' }]);
  fs.writeFileSync(path.join(root, 'src', 'C.java'), 'edited by a person');
  assert.deepEqual([...CG.agentOwnedFiles(root)].sort(), ['src/A.java', 'src/B.java']);
  const removed = CG.removeStaleGenerated(root, new Set(['src/A.java']), (p) => /\.java$/.test(p));
  assert.deepEqual(removed, ['src/B.java']);
  assert.ok(fs.existsSync(path.join(root, 'src', 'C.java')), 'an edited file is kept');
  assert.ok(CG.generatedFiles(root).has('src/A.java'));
});

test('understanding: "on the Main Login screen" is not logged in, "on the Partial Login screen" is', () => {
  const a = U.analyzeCase({ key: 'a', id: 'a', fields: { title: 't', preconditions: 'User is on Main Login screen', steps: 'Tap Forgot PIN' } }, {}, {});
  assert.equal(a.preconditions[0].action, 'note');
  const b = U.analyzeCase({ key: 'b', id: 'b', fields: { title: 't', preconditions: 'User should be on the Partial Login screen.', steps: 'Tap Forgot PIN' } }, {}, {});
  assert.equal(b.preconditions[0].action, 'login');
});

test('opt-in: self-healing added to an existing framework in place, with backups, only once', () => {
  const { addHealing } = require('../src/generator/frameworkClone');
  const root = sourceFramework();
  const r = addHealing(root);
  const mdu = fs.readFileSync(path.join(root, 'src/test/java/utils/MobileDriverUtility.java'), 'utf8');
  assert.match(mdu, /AgentSupport\.healTap\(elementDescription, e\)/);
  assert.ok(fs.existsSync(path.join(root, 'src/test/java/utils/MobileDriverUtility.java.agent-backup')));
  assert.ok(fs.existsSync(path.join(root, 'src/test/java/utils/AgentSupport.java')));
  assert.match(fs.readFileSync(path.join(root, 'pom.xml'), 'utf8'), /mobile-agent-runtime/);
  assert.ok(r.skipped.some((x) => /MobileProperties/.test(x)), 'a hook whose file is missing is reported, not guessed');
  const again = addHealing(root);
  assert.ok(again.patched.every((x) => /already there/.test(x) || /pom/.test(x)) && !again.backups.length, JSON.stringify(again));
  assert.equal((fs.readFileSync(path.join(root, 'src/test/java/utils/MobileDriverUtility.java'), 'utf8').match(/healTap/g) || []).length, 1);
});

test('Copilot review / failure analysis: secrets are masked, answers are checked, nothing invented is kept', () => {
  const R = require('../src/ai/codeReview');
  const masked = R.redact("Entered '482913' in field: PIN\nlogin pin = 482913\nOTP code 7731 accepted\nkey LT_abcdefghijklmnop"); // secret-scan: ignore
  assert.ok(!/482913|7731|LT_abcdefghijklmnop/.test(masked), masked); // secret-scan: ignore
  const file = { path: 'src/test/java/tests/x/XTest.java', content: 'a\nb\nc' };
  const prompt = R.reviewPrompt({ file, cases: [{ id: 'TC_1', title: 't', steps: 'Tap A', expected: 'B shown' }], rules: 'one assertion per line' });
  assert.match(prompt, /TC_1/); assert.match(prompt, /1: a/); assert.match(prompt, /one assertion per line/);
  const ok = R.parseReview('Here: [{"line": 2, "case": "TC_1", "problem": "taps the header", "suggestion": "tap the menu item"}, {"line": 99, "problem": "x"}, {"nope": 1}]', file.content);
  assert.equal(ok.findings.length, 2);
  assert.equal(ok.findings[1].line, null, 'a line that does not exist is not pointed at');
  assert.ok(R.parseReview('not json', 'a').invalid);
  const f = R.parseFailure('[{"test": "XTest.a", "cause": "locator changed", "explanation": "e", "next": "n"}, {"test": "XTest.b", "cause": "made up"}]');
  assert.equal(f.items[1].cause, 'unknown', 'only the known causes are kept');
  assert.match(R.failurePrompt({ failures: [{ test: 'XTest.a', error: 'NoSuchElementException', message: 'pin 123456 rejected' }], logTail: 'x' }), /pin \*\*\*\*\*\*/);
});

test('healing calibration: an element is removed together with its children, other elements stay', () => {
  const { removeNode } = require('../scripts/calibrate-healing');
  const xml = '<h><a content-desc="keep"/><android.view.View content-desc="Menu"><android.view.View text="x"/><b/></android.view.View><c text="after"/></h>';
  const out = removeNode(xml, 'content-desc', 'Menu');
  assert.equal(out, '<h><a content-desc="keep"/><c text="after"/></h>');
  assert.equal(removeNode(xml, 'text', 'missing'), null);
  assert.equal(removeNode('<h><a text="One"/></h>', 'text', 'One'), '<h></h>');
});

test('start over: removes only what generation added; edited files and the team\'s files stay', () => {
  const root = tmp('reset-');
  CG.writeGenerated(root, [{ path: 'src/A.java', content: 'a' }, { path: 'src/B.java', content: 'b' }]);
  fs.writeFileSync(path.join(root, 'src', 'B.java'), 'edited by a person');
  fs.writeFileSync(path.join(root, 'src', 'Team.java'), 'team');
  fs.writeFileSync(path.join(root, 'src', 'X.java.agent-new'), 'newer');
  fs.writeFileSync(path.join(root, 'T.properties.agent-backup'), 'team=1\n');
  fs.writeFileSync(path.join(root, 'T.properties'), 'team=1\nagent=2\n');
  const r = CG.resetGenerated(root);
  assert.deepEqual(r.deleted, ['src/A.java']);
  assert.deepEqual(r.keptEdited, ['src/B.java']);
  assert.ok(fs.existsSync(path.join(root, 'src', 'Team.java')) && !fs.existsSync(path.join(root, 'src', 'X.java.agent-new')));
  assert.equal(fs.readFileSync(path.join(root, 'T.properties'), 'utf8'), 'team=1\n');
});

test('team style: the login block is learned; groups come from the sheet; a same-name file (any case) is never overwritten', () => {
  const root = tmp('teamfw-');
  fs.cpSync(ACME, root, { recursive: true });
  const t = path.join(root, 'src/test/java/tests/acme/Consumer');
  const body = (n) => `    @Test(priority = ${n}, groups = {"SMOKE"})\n    public void Case${n}() {\n        if (!sessionErrors) {\n            ExtentManager.startTestFromProperty(pNode, TestCases.getTestCase("X_${n}"));\n            if (!afterLogin) {\n                login(DataDriven.getUserByStatus("SY1"), DataDriven.getUserPinByStatus("SY1"));\n            } else {\n                ReloginWithPin(Pin);\n            }\n        } else {\n            failTestCases("X_${n}");\n        }\n    }\n`;
  fs.writeFileSync(path.join(t, 'AcmeExtraTest.java'), `package tests.acme.Consumer;\nimport org.testng.annotations.Test;\nimport initializers.TestInit;\npublic class AcmeExtraTest extends TestInit {\n${[1, 2, 3].map(body).join('\n')}}\n`);
  fs.writeFileSync(path.join(t, 'ACMEPROFILETEST.java'), '');   // an empty team file the scan cannot see
  const scan = scanFramework(root); const style = learnStyle(root, scan);
  assert.ok(style.login && style.login.block, JSON.stringify(style.login));
  assert.match(style.login.statement, /^if \(!afterLogin\) \{\n {4}login\(DataDriven/);
  const repo = new LocatorRepo(tmp('repo2-')); const db = repo.load();
  repo.add(db, { name: 'Full Name', screen: 'Profile', strategy: 'accessibilityId', value: 'full name', source: 'screen' });
  const a = U.analyzeCase({ key: 'k', id: 'P_1', fields: { title: 'x', module: 'Profile', type: 'Smoke', preconditions: 'User is logged in', steps: 'Tap Full Name', expected: 'Full Name is displayed' } }, {}, { frameworkLogin: style.login.statement });
  const g = generateStyled({ style, root, scan, repo: db, links: {}, analyses: [a], resolve: (p, sc) => repo.match(p, { screen: sc, db }) });
  const f = g.files.find((x) => /tests\/acme\/Consumer\/\w+Test\.java$/.test(x.path) && x.content.includes('P_1'));
  assert.ok(!/ACMEPROFILETEST|AcmeProfileTest\.java$/i.test(path.basename(f.path)), `must not collide with the team file: ${f.path}`);
  assert.match(f.content, /if \(!afterLogin\) \{\n\s+login\(DataDriven\.getUserByStatus\("SY1"\)/);
  assert.match(f.content, /groups = \{"SMOKE"\}/, 'the sheet type "Smoke" maps to the team group SMOKE');
});

test('generated tests merged into a team class and registered in a team suite: marked, repeatable, exactly undoable', () => {
  const MT = require('../src/gen/mergeTeam');
  const agent = 'package p;\nimport x.LoginFeature;\npublic class LoginAgentTest extends TestInit {\n\n    LoginFeature loginFeature = new LoginFeature();\n\n    @Test(priority = 1, groups = {"SMOKE"})\n    public void a() {\n        clickOnElement(loginFeature.getUsername(), "U");\n    }\n\n    @Test(enabled = false, priority = 2)\n    public void b() {\n    }\n}\n';
  const team = 'package p;\npublic class loginTest extends TestInit {\n    private CommonFeature loginFeature;\n    @Test(priority = 5)\n    public void a() {}\n}\n';
  const r = MT.mergeIntoTeamClass(team, agent, { pkg: 'p', teamClass: 'loginTest' });
  assert.match(r.text, /LoginFeature loginFeatureGen = new LoginFeature\(\);/, 'a field name the team uses is renamed in the block');
  assert.match(r.text, /priority = 6/, 'priorities continue after the team\'s');
  assert.match(r.text, /public void aGenerated\(\)/, 'a method name the team uses gets a suffix');
  assert.deepEqual(r.methods, ['aGenerated'], 'only runnable (not DRAFT) tests are listed for the suite');
  assert.equal(MT.unmerge(r.text, r.addedImports), team, 'undo gives the team file back byte for byte');
  assert.equal(MT.mergeIntoTeamClass(MT.unmerge(r.text, r.addedImports), agent, { pkg: 'p', teamClass: 'loginTest' }).text, r.text);
  const empty = MT.mergeIntoTeamClass('', agent, { pkg: 'p', teamClass: 'MyQRTest' });
  assert.match(empty.text, /public class MyQRTest extends TestInit \{/, 'an empty team file becomes the team class');
  const xml = '<suite name="S">\n    <test name="t">\n        <classes>\n            <class name="p.A">\n                <methods>\n                    <include name="m1"/>\n                </methods>\n            </class>\n<!--            <class name="p.C"/>-->\n        </classes>\n    </test>\n</suite>\n';
  const s = MT.registerInSuite(xml, [{ cls: 'p.A', methods: ['g1'] }, { cls: 'p.B', methods: null }, { cls: 'p.C', methods: ['g2'] }]);
  assert.match(s.text, /<include name="m1"\/>\n\s+<!-- >>> Mobile Automation Agent: generated tests >>> -->\n\s+<include name="g1"\/>/);
  assert.match(s.text, /<class name="p.B"\/>/);
  assert.match(s.text, /<class name="p.C">\n\s+<methods>\n\s+<include name="g2"\/>/, 'a commented-out team class is not counted as registered');
  assert.equal(MT.stripSuite(s.text), xml, 'undo gives the suite back byte for byte');
});

test('generated page-object elements merged into the team page object: same locator reused, clashing getter renamed, exact undo', () => {
  const MT = require('../src/gen/mergeTeam');
  const team = 'package p;\nimport lombok.Getter;\n\n//public class HistoryPageObj extends AppPageInit {\n//    {\n\npublic class HistoryPageObj extends AppPageInit {\n    public HistoryPageObj() {}\n    @Getter\n    @FindBy(xpath = "//*[@content-desc=\'to label\']")\n    private static WebElement Statement;\n    @Getter\n    @FindBy(xpath = "//*[@x=\'}\']")\n    private static WebElement HistoryButton;\n}\n';
  const agent = 'package p;\nimport lombok.Getter;\nimport org.openqa.selenium.support.FindBy;\npublic class HistoryAgentPageObj extends AppPageInit {\n    /** "Statement" */\n    @Getter\n    @FindBy(xpath = "//*[@content-desc=\'to label\']")\n    private static WebElement statementLabel;\n\n    @Getter\n    @FindBy(xpath = "//x")\n    private static WebElement historyButton;\n}\n';
  const r = MT.mergeElements(team, agent, { pkg: 'p' });
  assert.deepEqual(r.getters, { getStatementLabel: 'getStatement', getHistoryButton: 'getHistoryButtonGen' });
  assert.equal(r.added, 1); assert.equal(r.reused, 1);
  assert.match(r.text, /private static WebElement historyButtonGen;\n    \/\/ <<< Mobile Automation Agent: end of generated elements <<<\n\}\n$/, 'block inside the real class, not the commented-out one');
  assert.equal(MT.unmerge(r.text, r.addedImports), team);
  assert.ok(MT.emptyClass('public class HistoryAgentFeature extends HistoryAgentPageObj {\n    // only a comment\n}\n'));
});
