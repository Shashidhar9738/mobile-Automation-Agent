'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../src/run/runner');

const SUITE = `<?xml version="1.0"?>
<suite name="Regression">
  <parameter name="platform" value="android"/>
  <listeners><listener class-name="a.Listener"/></listeners>
  <test name="Login">
    <classes><class name="a.LoginTest"/><class name="a.LogoutTest"/></classes>
  </test>
  <test name="Payments" enabled="false">
    <packages><package name="a.pay.*"/></packages>
  </test>
  <!-- <test name="Old"><classes><class name="a.Old"/></classes></test> -->
  <test name="Profile"><classes><class name="a.ProfileTest"/></classes></test>
</suite>
`;

test('suite modules: <test> blocks with their classes; commented-out ones ignored', () => {
  assert.deepStrictEqual(R.suiteModules(SUITE).map((m) => [m.name, m.enabled, m.classes.length]), [['Login', true, 2], ['Payments', false, 1], ['Profile', true, 1]]);
});

test('filterSuite keeps only the chosen modules and the suite\'s parameters and listeners', () => {
  const x = R.filterSuite(SUITE, ['Profile']);
  assert.deepStrictEqual(R.suiteModules(x).map((m) => m.name), ['Profile']);
  assert.match(x, /<parameter name="platform" value="android"\/>/);
  assert.match(x, /<listener class-name="a.Listener"\/>/);
});

test('a suite copy in target/ is reached through the pom\'s suite property', () => {
  const sp = { name: 'testSuiteXml', base: 'src/test/resources/testngXml/', suffix: '' };
  assert.ok(R.buildArgs({ suiteFile: 'target/agent-suites/All.xml', suiteProp: sp }).includes('-DtestSuiteXml=../../../../target/agent-suites/All.xml'));
  assert.ok(R.buildArgs({ suiteFile: 'src/test/resources/testngXml/All.xml', suiteProp: sp }).includes('-DtestSuiteXml=All.xml'));
  assert.ok(R.buildArgs({ suiteFile: 'target/agent-suites/x.xml', suiteProp: { ...sp, suffix: '.xml' } }).includes('-DtestSuiteXml=../../../../target/agent-suites/x'));
});

test('run options read the suite property from the pom; a fixed suite file is flagged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pom-'));
  fs.writeFileSync(path.join(dir, 'pom.xml'), '<project><build><suiteXmlFiles><suiteXmlFile>./src/test/resources/testngXml/${testSuiteXml}</suiteXmlFile></suiteXmlFiles></build></project>');
  const a = R.discoverRunOptions(dir, {});
  assert.deepStrictEqual([a.suiteProp && a.suiteProp.name, a.suiteFixed], ['testSuiteXml', false]);
  fs.writeFileSync(path.join(dir, 'pom.xml'), '<project><suiteXmlFile>testng.xml</suiteXmlFile></project>');
  const b = R.discoverRunOptions(dir, {});
  assert.deepStrictEqual([b.suiteProp, b.suiteFixed], [null, true]);
});

test('every @Test method is found, with description and switched-off state; comments and abstract classes skipped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tests-'));
  const d = path.join(dir, 'src', 'test', 'java', 'a'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'LoginTest.java'), `package a;
import org.testng.annotations.Test;
public class LoginTest extends BaseTest {
  @Test(description = "TC_01: login (with PIN)", groups = {"smoke"})
  public void loginWorks() { }
  @Test
  @SuppressWarnings("unused")
  public void second() throws Exception { }
  @Test(enabled = false, description = "DRAFT TC_02")
  public void draft() { }
  // @Test public void commented() {}
  private void helper() { }
}`);
  fs.writeFileSync(path.join(d, 'BaseTest.java'), 'package a;\npublic abstract class BaseTest { @Test public void inherited() {} }');
  const t = R.discoverTests(dir);
  assert.strictEqual(t.length, 1);
  assert.strictEqual(t[0].cls, 'a.LoginTest');
  assert.deepStrictEqual(t[0].methods.map((m) => [m.name, m.enabled]), [['loginWorks', true], ['second', true], ['draft', false]]);
  assert.strictEqual(t[0].methods[0].description, 'TC_01: login (with PIN)');
});
