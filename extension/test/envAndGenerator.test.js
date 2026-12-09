'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const doctor = require('../src/env/doctor');
const tools = require('../src/env/tools');
const { generateStandardFramework, writeFramework, packageSegment } = require('../src/generator/standardFramework');
const { scanFramework } = require('../src/core/frameworkScanner');
const { stripComments } = require('../src/core/javaParse');

// ---------------------------------------------------------------- doctor helpers

test('javaMajor parses old and new version strings', () => {
  assert.equal(doctor.javaMajor('java version "1.8.0_381"'), 8);
  assert.equal(doctor.javaMajor('java version "11.0.17" 2022-10-18 LTS'), 11);
  assert.equal(doctor.javaMajor('openjdk version "17.0.9" 2023-10-17'), 17);
  assert.equal(doctor.javaMajor('openjdk 21.0.1 2023-10-17'), 21);
  assert.equal(doctor.javaMajor('nothing'), null);
});

test('cmd.exe quoting for .cmd tools: spaces and quotes are safe, % and newlines refused', () => {
  assert.equal(doctor.cmdQuote('a b'), '"a b"');
  assert.equal(doctor.cmdQuote('say "hi"'), '"say ""hi"""');
  assert.throws(() => doctor.cmdQuote('%PATH%'), /Unsafe/);
  assert.throws(() => doctor.cmdQuote('a\nb'), /Unsafe/);
  if (process.platform === 'win32') {
    const c = doctor.commandFor('C:\\tools\\mvn.cmd', ['-v', 'x y']);
    assert.match(c.file, /cmd(\.exe)?$/i);
    assert.equal(c.args[c.args.length - 1], '""C:\\tools\\mvn.cmd" "-v" "x y""');
    assert.equal(doctor.commandFor('C:\\x\\adb.exe', ['devices']).file, 'C:\\x\\adb.exe');
  }
});

test('doctor runs on this machine and reports every check with plain text', async () => {
  const r = await doctor.diagnose({ toolsDir: path.join(os.tmpdir(), 'ma-no-tools') });
  const keys = r.checks.map((c) => c.key);
  assert.deepEqual(keys, ['java', 'maven', 'node', 'appium', 'uiautomator2', 'adb', 'androidHome', 'device', 'ios', 'appiumServer']);
  for (const c of r.checks) {
    assert.ok(c.label && c.what && c.found, `${c.key} has label/what/found`);
    if (['missing', 'bad'].includes(c.status)) assert.ok(c.fix, `${c.key} explains how to fix`);
  }
  assert.equal(r.checks.find((c) => c.key === 'node').status, 'ok', 'node is running these tests');
  if (process.platform !== 'darwin') assert.equal(r.checks.find((c) => c.key === 'ios').status, 'unavailable');
});

test('platform-tools entry is found in Google\'s repository index format', () => {
  const xml = `<sdk:sdk-repository><remotePackage path="build-tools;34.0.0"><archives><archive><complete><checksum type="sha1">${'b'.repeat(40)}</checksum><url>bt.zip</url></complete><host-os>windows</host-os></archive></archives></remotePackage>
    <remotePackage path="platform-tools"><revision><major>36</major><minor>0</minor><micro>2</micro></revision><archives>
      <archive><complete><size>1</size><checksum type="sha1">${'a'.repeat(40)}</checksum><url>platform-tools_r36.0.2-darwin.zip</url></complete><host-os>macosx</host-os></archive>
      <archive><complete><size>7</size><checksum type="sha1">${'c'.repeat(40)}</checksum><url>platform-tools_r36.0.2-win.zip</url></complete><host-os>windows</host-os></archive>
    </archives></remotePackage></sdk:sdk-repository>`;
  const w = tools.parsePlatformTools(xml, 'windows');
  assert.equal(w.url, 'https://dl.google.com/android/repository/platform-tools_r36.0.2-win.zip');
  assert.equal(w.sha1, 'c'.repeat(40));
  assert.equal(w.version, '36.0.2');
  assert.throws(() => tools.parsePlatformTools(xml, 'linux'), /No platform-tools download/);
});

test('a download that does not match its fingerprint is rejected', async () => {
  const fake = async (url) => ({
    ok: true, status: 200, headers: { get: () => null }, body: null,
    text: async () => `${'0'.repeat(128)}  apache-maven.zip`,
    arrayBuffer: async () => new TextEncoder().encode(url.endsWith('.sha512') ? '' : 'not maven').buffer,
  });
  await assert.rejects(tools.downloadMaven(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-t-')), { fetchImpl: fake }), /did not match its official fingerprint/);
});

// ---------------------------------------------------------------- generator

const OPTS = { clientName: 'Acme Bank', clientId: 'acme-bank', javaVersion: 11,
  app: { name: 'Acme Pay', androidPackage: 'com.acme.pay', androidActivity: '', iosBundleId: '' },
  environments: [{ name: 'QA', notes: 'QA build', secrets: { LOGIN_PIN: 'env:ACME_QA_PIN' } }, { name: 'UAT Env', secrets: {} }] };

test('package names are always valid Java', () => {
  assert.equal(packageSegment('Acme Bank'), 'acmebank');
  assert.equal(packageSegment('3 Stars'), 'c3stars');
  assert.equal(packageSegment('class'), 'classapp');
  assert.equal(packageSegment('***'), 'client');
});

test('generated project: expected files, environments, secrets only as references, no Thread.sleep, no placeholders', () => {
  const r = generateStandardFramework(OPTS);
  const files = Object.fromEntries(r.files.map((f) => [f.path, f.content]));
  const P = 'src/test/java/com/mobileagent/acmebank';   // D58: one java folder, like the teams' projects
  assert.ok(!Object.keys(files).some((f) => f.startsWith('src/main/')), 'nothing under src/main');
  for (const f of ['pom.xml', 'src/test/resources/testngXml/ALL.AcmeBank.xml', 'apps/.gitkeep', 'README.md', `${P}/core/DriverManager.java`, `${P}/core/BasePage.java`, `${P}/core/BaseTest.java`,
    `${P}/locators/Locator.java`, `${P}/utilities/WaitUtils.java`, `${P}/utilities/GestureUtils.java`, `${P}/utilities/ScreenshotUtils.java`,
    `${P}/reporting/Evidence.java`, `${P}/config/Config.java`, `${P}/locators/Healing.java`, 'src/test/java/com/mobileagent/acmebank/tests/AppLaunchTest.java',
    'src/test/resources/config/qa.properties', 'src/test/resources/config/uatenv.properties', '.mobile-agent/framework.json']) assert.ok(f in files, `missing ${f}`);   // (apps/.gitkeep is empty)
  assert.match(files['src/test/resources/config/qa.properties'], /android\.appPackage=com\.acme\.pay/);
  assert.match(files['src/test/resources/config/qa.properties'], /login\.pin=env\\:ACME_QA_PIN/);
  // the team's pom (D52): its own versions, Java 11, suite from testngXml/${testSuiteXml} with defaults, Lombok once,
  // plus only what the generated code needs (Allure, a logging binding, the self-healing library)
  const pom = files['pom.xml'];
  assert.match(pom, /<groupId>org\.mobileagent\.tests<\/groupId>/);
  assert.match(pom, /<artifactId>java-client<\/artifactId>\s*<version>8\.6\.0</);
  assert.match(pom, /<source>11<\/source>\s*<target>11<\/target>/);
  assert.match(pom, /testngXml\/\$\{testSuiteXml\}/);
  assert.match(pom, /<testSuiteXml>ALL\.AcmeBank\.xml<\/testSuiteXml>/);
  assert.match(pom, /<env>qa<\/env>/);
  assert.equal((pom.match(/<artifactId>lombok<\/artifactId>/g) || []).length, 1);
  for (const a of ['allure-testng', 'slf4j-simple', 'mobile-agent-runtime', 'webdrivermanager', 'tesseract-platform']) assert.ok(pom.includes(`<artifactId>${a}</artifactId>`), a);
  assert.match(files['.gitignore'], /apps\/\*\.apk/);
  assert.match(files[`${P}/config/Config.java`], /getOrDefault\("TEST_ENV", "qa"\)/);
  const allJava = r.files.filter((f) => f.path.endsWith('.java')).map((f) => stripComments(f.content)).join('\n');   // code only, not comments
  assert.doesNotMatch(allJava, /Thread\.sleep/);
  assert.doesNotMatch(allJava, /TODO|FIXME|placeholder/i);
  assert.match(allJava, /^package com\.mobileagent\.acmebank\./m);
});

test('writeFramework never overwrites: non-empty folders are refused', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-gen-'));
  fs.writeFileSync(path.join(d, 'keep.txt'), 'mine');
  assert.throws(() => writeFramework(d, generateStandardFramework(OPTS)), /not empty/);
  assert.equal(fs.readFileSync(path.join(d, 'keep.txt'), 'utf8'), 'mine');
});

test('the agent\'s own scanner rates a generated project Scenario A and reads its layout from the marker', () => {
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-gen-')), 'proj');
  writeFramework(d, generateStandardFramework(OPTS));
  const s = scanFramework(d);
  assert.equal(s.assessment.scenario, 'A');
  assert.equal(s.profile.source, 'generated');
  assert.equal(s.conventions.pageObjectPackage, 'com.mobileagent.acmebank.pages');
  assert.equal(s.conventions.testBaseClass, 'BaseTest');
});

// Real compile with Maven (skipped when Maven is not available on this machine)
test('generated project compiles with Maven', { timeout: 900000 }, async (t) => {
  const toolsDir = path.join(os.homedir(), 'MobileAutomationAgent', 'tools');
  const mvn = doctor.which('mvn') || doctor.findManagedMaven(toolsDir);
  const java = doctor.which('java');
  if (!mvn || !java) { t.skip('Maven or Java not available'); return; }
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-gen-')), 'proj');
  const major = doctor.javaMajor((await doctor.run(java, ['-version'])).out) || 11;
  writeFramework(d, generateStandardFramework({ ...OPTS, javaVersion: major }), { runtimeJar: path.join(__dirname, '..', 'runtime', 'mobile-agent-runtime.jar') });
  const r = await doctor.run(mvn, ['-B', '-q', 'test-compile'], { cwd: d, timeout: 900000, env: doctor.javaEnv(java) });
  assert.ok(r.ok, r.out.slice(-3000));
  assert.ok(fs.existsSync(path.join(d, 'target', 'test-classes', 'com', 'mobileagent', 'acmebank', 'tests', 'AppLaunchTest.class')));
});

// a JDK with a real folder behind it (not Oracle's javapath shortcut, which has no JAVA_HOME)
const realJdk = (j) => j && fs.existsSync(path.join(path.dirname(path.dirname(j.bin)), 'lib'));

test('javaEnv uses the chosen JDK even when an older JAVA_HOME is set', async () => {
  const java = ((await doctor.findJavas()).find(realJdk) || {}).bin;
  const e0 = doctor.javaEnv(null, { JAVA_HOME: 'C:\\old-jdk-11', PATH: 'x' });
  assert.equal(e0.JAVA_HOME, 'C:\\old-jdk-11');   // nothing chosen: left as it is
  if (!java) return;
  const e = doctor.javaEnv(java, { JAVA_HOME: 'C:\\old-jdk-11', Path: 'x' });
  assert.notEqual(e.JAVA_HOME, 'C:\\old-jdk-11');
  assert.ok(fs.existsSync(path.join(e.JAVA_HOME, 'bin')));
  assert.ok(e.Path.startsWith(path.join(e.JAVA_HOME, 'bin')), 'the chosen JDK comes first on PATH');
});

// A friend's computer: the agent found Java 21, but Maven ran on Java 11 -> "release version 21 not supported".
// The project now targets Java 11 whatever the newest JDK is, so it builds on Java 11 too, without checksum warnings.
test('a project made on a Java 21 computer builds with Java 11', { timeout: 900000 }, async (t) => {
  const toolsDir = path.join(os.homedir(), 'MobileAutomationAgent', 'tools');
  const mvn = doctor.which('mvn') || doctor.findManagedMaven(toolsDir);
  const java11 = (await doctor.findJavas()).find((j) => j.major === 11 && realJdk(j));
  if (!mvn || !java11) { t.skip('Maven or a Java 11 JDK not available'); return; }
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-gen11-')), 'proj');
  const gen = generateStandardFramework({ ...OPTS, javaVersion: 21 });
  assert.match(gen.files.find((f) => f.path === 'pom.xml').content, /<source>11<\/source>/);
  writeFramework(d, gen, { runtimeJar: path.join(__dirname, '..', 'runtime', 'mobile-agent-runtime.jar') });
  const lib = path.join(d, 'lib-repo', 'com', 'mobileagent', 'mobile-agent-runtime', '0.1.0');
  for (const f of ['mobile-agent-runtime-0.1.0.jar.sha1', 'mobile-agent-runtime-0.1.0.pom.sha1']) assert.ok(fs.existsSync(path.join(lib, f)), f);
  const env = doctor.javaEnv(java11.bin, { ...process.env, JAVA_HOME: path.join(os.tmpdir(), 'no-such-jdk') });
  assert.match((await doctor.run(mvn, ['-v'], { env })).out, /Java version: 11./, 'Maven runs on Java 11');
  const r = await doctor.run(mvn, ['-B', 'test-compile'], { cwd: d, timeout: 900000, env });
  assert.ok(r.ok, r.out.slice(-3000));
  assert.doesNotMatch(r.out, /release version \d+ not supported/);
  assert.doesNotMatch(r.out, /Checksum validation failed/);
});
