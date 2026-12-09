'use strict';
/** C29/C30: run options, Maven arguments, TestNG results, history. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const RUN = require('../src/run/runner');
const { RunStore } = require('../src/run/runStore');
const { scanFramework } = require('../src/core/frameworkScanner');

const ACME = path.join(__dirname, 'fixtures', 'acme-framework');

test('maven arguments: suite chosen through the pom property, chosen tests, settings', () => {
  const suiteProp = { name: 'testSuiteXml', base: 'src/test/resources/testngXml/', suffix: '' };
  assert.deepStrictEqual(RUN.buildArgs({ suiteFile: 'src/test/resources/testngXml/P0.Consumer.xml', suiteProp, props: { env: 'ce1', platform: '', build: 'consumer' } }),
    ['-B', 'test', '-DtestSuiteXml=P0.Consumer.xml', '-Denv=ce1', '-Dbuild=consumer']);
  assert.deepStrictEqual(RUN.buildArgs({ suiteFile: 'testng.xml', suiteProp: null }), ['-B', 'test', '-Dsurefire.suiteXmlFiles=testng.xml']);
  assert.deepStrictEqual(RUN.buildArgs({ tests: ['a.B#x', 'a.B#y', 'c.D#z'] }), ['-B', 'test', '-Dtest=a.B#x+y,c.D#z', '-Dsurefire.failIfNoSpecifiedTests=false']);
  assert.throws(() => RUN.buildArgs({ props: { 'bad name': 'x' } }), /not a valid setting/);
  assert.throws(() => RUN.buildArgs({ props: { env: 'x"; rm' } }), /not allowed/);
});

test('run options are discovered from the project itself', () => {
  const scan = scanFramework(ACME);
  const o = RUN.discoverRunOptions(ACME, scan);
  assert.ok(o.suites.some((x) => x.file === 'src/test/resources/testngXml/ALL.Acme.Consumer.xml' && x.classes.length > 0));
  const g = RUN.discoverRunOptions(ACME, scan, { generated: true });
  assert.ok(['env', 'platform', 'android.udid'].every((n) => g.props.some((p) => p.name === n)));
});

test('TestNG results: passed, failed with reason, skipped; set-up methods left out', () => {
  const xml = `<?xml version="1.0"?><testng-results skipped="1" failed="1" total="3" passed="1"><suite name="S"><test name="T">
    <class name="com.x.tests.TopupTest">
      <test-method status="PASS" signature="setUp()" name="setUp" is-config="true" duration-ms="5" started-at="2026-11-24T10:00:00 IST"/>
      <test-method status="PASS" signature="a()" name="validTopup" duration-ms="1200" started-at="2026-11-24T10:00:01 IST" description="TC_01: top up"></test-method>
      <test-method status="FAIL" signature="b()" name="amountLimit" duration-ms="900" started-at="2026-11-24T10:00:03 IST">
        <exception class="java.lang.AssertionError"><message><![CDATA[Limit message is shown expected [true] but found [false]]]></message><full-stacktrace><![CDATA[java.lang.AssertionError: ...
  at com.x.tests.TopupTest.amountLimit(TopupTest.java:42)]]></full-stacktrace></exception>
      </test-method>
      <test-method status="SKIP" signature="c()" name="later" duration-ms="0" started-at="2026-11-24T10:00:04 IST"/>
    </class></test></suite></testng-results>`;
  const r = RUN.parseTestngResults(xml);
  assert.deepStrictEqual(r.totals, { total: 3, passed: 1, failed: 1, skipped: 1 });
  const f = r.tests.find((t) => t.status === 'FAIL');
  assert.strictEqual(f.className, 'com.x.tests.TopupTest');
  assert.match(f.error.message, /Limit message is shown/);
  assert.match(f.error.stack, /TopupTest\.java:42/);
  assert.strictEqual(r.tests[0].description, 'TC_01: top up');
});

test('tests that may move money are recognised so a person confirms first', () => {
  assert.deepStrictEqual(RUN.sensitiveTests(['tests.acme.ACMEMoneyTransferTest', 'tests.acme.ACMESplashTest', 'x.TopupTest.validTopup', 'x.LoginTest.login']),
    ['tests.acme.ACMEMoneyTransferTest', 'x.TopupTest.validTopup']);
});

test('history: runs kept per client, results attached to test cases, flaky detection data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'));
  const rs = new RunStore(dir);
  rs.recordAutomation([{ key: 'TC1', testClass: 'p.T', method: 'a' }, { key: 'TC2', testClass: 'p.T', method: 'b', draft: true }]);
  const id = rs.newId();
  const run = { id, startedAt: new Date().toISOString(), status: 'failed', tests: [{ className: 'p.T', method: 'a', status: 'FAIL', error: { message: 'boom' } }, { className: 'p.T', method: 'zz', status: 'PASS' }] };
  assert.deepStrictEqual(rs.recordCaseResults(run), ['TC1']);
  rs.save(run);
  assert.strictEqual(rs.list()[0].id, id);
  assert.strictEqual(rs.caseResults().TC1[0].status, 'FAIL');
  assert.strictEqual(rs.caseResults().TC1[0].message, 'boom');
  assert.throws(() => rs.runDir('../x'), /Bad run id/);
});

test('a real Maven process is streamed, logged and can be stopped', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-'));
  const node = process.execPath; const m = new RUN.RunManager(); const lines = [];
  const script = path.join(dir, 's.js'); fs.writeFileSync(script, 'console.log("one"); console.log("two"); setTimeout(() => {}, 60000);');
  const p = m.start('c/1', { mvn: node, args: [script], cwd: dir, env: process.env, logFile: path.join(dir, 'log.txt'), onLines: (l) => lines.push(...l) });
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(m.isRunning('c/1'));
  assert.ok(m.cancel('c/1'));
  const res = await p;
  assert.strictEqual(res.cancelled, true);
  assert.deepStrictEqual(lines.slice(0, 2), ['one', 'two']);
  assert.match(fs.readFileSync(path.join(dir, 'log.txt'), 'utf8'), /one\s+two/);
});

test('locators are re-ranked by what actually worked on the device', () => {
  const { LocatorRepo } = require('../src/gen/locatorRepo');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-')); const repo = new LocatorRepo(dir); const db = repo.load();
  const a = repo.add(db, { name: 'Display', screen: 'Settings', platform: 'android', strategy: 'androidUiAutomator', value: 'new UiSelector().text("Display")', source: 'screen' });
  repo.add(db, { name: 'Display', screen: 'Settings', platform: 'android', strategy: 'id', value: 'android:id/title', source: 'screen' });
  repo.add(db, { name: 'Display', screen: 'Settings', platform: 'android', strategy: 'xpath', value: '//*[@text="Display"]', source: 'screen' });
  repo.save(db);
  assert.strictEqual(repo.load().elements[a.key].strategies[0].strategy, 'id');
  const r = repo.learnFromUsage([
    { element: 'Display', platform: 'ANDROID', by: 'AppiumBy.id: android:id/title', worked: 0, didNotMatch: 3 },
    { element: 'Display', platform: 'ANDROID', by: 'AppiumBy.androidUIAutomator: new UiSelector().text("Display")', worked: 3, didNotMatch: 0 },
    { element: 'Unknown', platform: 'ANDROID', by: 'By.xpath: //x', worked: 1, didNotMatch: 0 },
  ], { Display: a.key }, 'run1');
  assert.deepStrictEqual(r, { counted: 2, elements: 1, reranked: ['Display'] });
  const el = repo.load().elements[a.key];
  assert.deepStrictEqual(el.strategies.map((x) => x.strategy), ['androidUiAutomator', 'xpath', 'id']);
  assert.strictEqual(el.strategies[0].device.worked, 3);
  assert.strictEqual(el.strategies.length, 3, 'nothing deleted');
  assert.match(el.history.at(-1).change, /re-ranked/);
});
