'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scanFramework, parsePom, parseGradle } = require('../src/core/frameworkScanner');

const FIXTURE = path.join(__dirname, 'fixtures', 'acme-framework');

function snapshot(dir) {
  const out = {}; const stack = [dir];
  while (stack.length) { const d = stack.pop(); for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) stack.push(p); else out[p] = fs.statSync(p).mtimeMs + ':' + fs.statSync(p).size; } }
  return out;
}

test('scan is read-only: the scanned folder is unchanged', () => {
  const before = snapshot(FIXTURE);
  scanFramework(FIXTURE);
  assert.deepEqual(snapshot(FIXTURE), before);
});

test('fixture framework: build, roles and scenario', () => {
  const r = scanFramework(FIXTURE);
  assert.equal(r.build.tool, 'Maven');
  assert.equal(r.build.javaVersion, '11');
  assert.equal(r.build.libraries.appium.version, '8.6.0', 'resolves ${appium.version}');
  assert.ok(r.build.libraries.testng && r.build.libraries.extent && r.build.libraries.lombok);
  assert.equal(r.build.libraries.allure, undefined);
  const role = (n) => r.classes.find((c) => c.type.name === n).roles;
  assert.deepEqual(role('AcmeTopupTest'), ['test']);
  assert.ok(role('CommonPageObj').includes('pageObject'));
  assert.ok(role('TopupFeature').includes('feature'));
  assert.ok(role('DriverFactory').includes('driver'));
  assert.ok(!role('MobileDriverUtility').includes('driver'), 'a utility named *Driver* is not driver management');
  assert.ok(role('MobileDriverUtility').includes('utility'));
  assert.ok(role('Assertion').includes('assertion'));
  assert.equal(r.assessment.scenario, 'A');
  assert.equal(r.assessment.missing.length, 0);
  assert.ok(!r.classes.some((c) => c.type.name === 'Ignored'), 'target/ is ignored');
});

test('fixture framework: conventions the generator will follow', () => {
  const c = scanFramework(FIXTURE).conventions;
  assert.equal(c.testPackage, 'tests.acme.Consumer');
  assert.equal(c.pageObjectPackage, 'framework.AcmeFramework.pageObjects');
  assert.equal(c.featurePackage, 'framework.AcmeFramework.features');
  assert.equal(c.testBaseClass, 'TestInit');
  assert.equal(c.pageBaseClass, 'AppPageInit');
  assert.equal(c.naming.classPrefix, 'Acme');
  assert.equal(c.naming.testSuffix, 'Test');
  assert.equal(c.naming.pageObjectSuffix, 'PageObj (also PageObject)', 'mixed naming is reported, not hidden');
  assert.equal(c.featureBaseStyle, 'extends its page object');
  assert.deepEqual(c.assertionCalls.map((x) => x.name), ['Assertion.verifyEqual']);
  assert.equal(c.reportingCalls[0].name, 'ExtentManager.startTestFromProperty');
  assert.equal(c.testMethodCount, 3);
  assert.equal(c.locatorStyle.lombokGetter, true);
});

test('fixture framework: locator inventory and duplicates', () => {
  const L = scanFramework(FIXTURE).locators;
  const back = L.rows.find((x) => x.field === 'backButton');
  assert.equal(back.value, "//*[@content-desc='Back Button'] | //*[@name='Back Button'] | //*[contains(@text,'Back;{x}')]");
  assert.ok(!L.rows.some((x) => x.field === 'ghost'), 'commented-out locator ignored');
  assert.ok(!L.rows.some((x) => x.field === 'shouldNotCount'), 'nested-class locator ignored');
  assert.deepEqual(L.caseDuplicates, [{ class: 'AcmeTopupPageObject', fields: ['Amount', 'amount'] }]);
  const next = L.valueDuplicates.find((d) => d.value === 'Next');
  assert.deepEqual(next.where.sort(), ['AcmeTopupPageObject.nextBtn', 'CommonPageObj.next']);
  assert.equal(L.byStrategy.accessibilityId, 6);
});

test('fixture framework: resources, agent files, recommendations, profile', () => {
  const r = scanFramework(FIXTURE);
  assert.equal(r.suites.length, 1);
  assert.equal(r.suites[0].classes, 2);
  assert.deepEqual(r.agentFiles.sort(), ['.github/copilot-instructions.md', 'Docs/ACME_AGENT_FRAMEWORK_SPEC.md']);
  assert.ok(r.capabilities.threadSleep);
  assert.ok(r.assessment.recommendations.some((x) => /Thread\.sleep/.test(x)));
  assert.ok(r.assessment.recommendations.some((x) => /Amount \/ amount/.test(x)));
  assert.equal(r.profile.reporting.addAllure, false, 'existing reporting kept, Allure not forced');
  assert.deepEqual(r.profile.reporting.existing, ['extent']);
  assert.equal(r.profile.rules.exceptionHandling, 'log-and-rethrow');
});

test('empty folder => Scenario C with everything missing', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-empty-'));
  const r = scanFramework(d);
  assert.equal(r.assessment.scenario, 'C');
  assert.equal(r.assessment.present.length, 0);
  assert.match(r.assessment.scenarioText, /standard Java \+ Appium framework will be created/);
});

test('partly structured project => Scenario B', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-partial-'));
  fs.writeFileSync(path.join(d, 'pom.xml'), '<project><dependencies><dependency><groupId>io.appium</groupId><artifactId>java-client</artifactId><version>9.3.0</version></dependency><dependency><groupId>org.testng</groupId><artifactId>testng</artifactId><version>7.10.2</version></dependency></dependencies></project>');
  fs.mkdirSync(path.join(d, 'src'));
  fs.writeFileSync(path.join(d, 'src', 'LoginTest.java'), 'import org.testng.annotations.Test; public class LoginTest { @Test public void a() { driver.findElement(null).click(); } }');
  const r = scanFramework(d);
  assert.equal(r.assessment.scenario, 'B');
  assert.ok(r.assessment.missing.some((m) => m.key === 'pageObjects'));
});

test('missing folder gives a clear error', () => {
  assert.throws(() => scanFramework(path.join(os.tmpdir(), 'does-not-exist-xyz')), /Folder not found/);
});

test('parsePom / parseGradle', () => {
  const p = parsePom('<project><properties><java.version>17</java.version></properties><dependencies><dependency><groupId>g</groupId><artifactId>a</artifactId><version>1</version><scope>test</scope></dependency></dependencies></project>');
  assert.equal(p.javaVersion, '17');
  assert.deepEqual(p.deps, [{ groupId: 'g', artifactId: 'a', version: '1', scope: 'test' }]);
  const g = parseGradle("sourceCompatibility = JavaVersion.VERSION_17\ndependencies { testImplementation 'io.appium:java-client:9.3.0' }");
  assert.equal(g.javaVersion, '17');
  assert.equal(g.deps[0].artifactId, 'java-client');
});
