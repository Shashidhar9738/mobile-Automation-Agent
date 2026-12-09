'use strict';
// 0.10.4: frameworks of any layout can be copied for another client; the tunnel login never on the command line
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { copyFrameworkAsIs, writeClone } = require('../src/generator/frameworkClone');

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-asis-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return root;
}

test('a framework not laid out like ACME is copied as it is, without its tests, apps, suites or secrets', () => {
  const src = project({
    'pom.xml': '<project><dependencies></dependencies></project>',
    'src/test/java/com/acme/base/BaseTest.java': 'package com.acme.base;\npublic class BaseTest { }\n',
    'src/test/java/com/acme/pages/LoginPage.java': 'package com.acme.pages;\npublic class LoginPage { }\n',
    'src/test/java/com/acme/tests/LoginTests.java': 'package com.acme.tests;\nimport org.testng.annotations.Test;\npublic class LoginTests { @Test public void a() {} }\n',
    'src/test/java/com/acme/util/Creds.java': 'package com.acme.util;\npublic enum Creds { LT_ACCESS_KEY("abcd1234secret"); Creds(String v) {} }\n',
    'src/test/resources/config.properties': 'server.url = https://acme.example.com/api\nlambdatest.accessKey = abcdEFGH1234567890abcdEFGH1234567890abcd\nimplicit.wait = 10\n',
    'src/test/resources/testng.xml': '<?xml version="1.0"?>\n<suite name="Acme"><test name="t"><classes><class name="com.acme.tests.LoginTests"/></classes></test></suite>\n',
    'src/test/java/com/acme/tests/OtpSteps.java': 'package com.acme.tests;\nimport org.testng.annotations.Test;\npublic class OtpSteps { public static void otp() {} @Test public void t() {} }\n',
    'src/test/java/com/acme/flows/LoginFlow.java': 'package com.acme.flows;\nimport static com.acme.tests.OtpSteps.otp;\npublic class LoginFlow { }\n',
    'apps/acme.apk': 'binary',
    'data/users.xlsx': 'binary',
    'target/classes/x.class': 'old build',
  });
  const r = copyFrameworkAsIs({ sourceRoot: src, from: { name: 'Acme' }, to: { name: 'Globex' } });
  const paths = r.files.map((f) => f.path);
  assert.ok(paths.includes('src/test/java/com/acme/base/BaseTest.java'), 'base classes kept, packages unchanged');
  assert.ok(paths.includes('src/test/java/com/acme/pages/LoginPage.java'));
  assert.ok(!paths.includes('src/test/java/com/acme/tests/LoginTests.java'), 'the other client\'s tests are left out');
  assert.deepEqual(r.report.leftOutTests, ['src/test/java/com/acme/tests/LoginTests.java']);
  assert.deepEqual(r.report.keptTests, ['src/test/java/com/acme/tests/OtpSteps.java'], 'a test class the framework code uses is kept, so the copy compiles');
  assert.ok(!paths.some((p) => /testng\.xml$|\.apk$|\.xlsx$|^target\//.test(p)), 'suites, apps, data and build output left out');
  const props = r.files.find((f) => f.path.endsWith('config.properties')).content;
  assert.match(props, /lambdatest\.accessKey = env:LT_ACCESS_KEY/);
  assert.match(props, /server\.url = \s*$/m, 'the other client\'s server is emptied');
  assert.match(props, /implicit\.wait = 10/, 'ordinary settings are kept');
  const creds = r.files.find((f) => f.path.endsWith('Creds.java')).content;
  assert.ok(!creds.includes('abcd1234secret'), 'secret literal in code is taken out');
  assert.ok(r.files.some((f) => f.path === 'AGENT_CHANGES.md' && f.content.includes('LoginTests.java')));
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-asis-out-'));
  writeClone(target, r);
  assert.ok(fs.existsSync(path.join(target, 'pom.xml')));
  assert.equal(fs.readFileSync(path.join(src, 'src/test/resources/config.properties'), 'utf8').includes('abcdEFGH'), true, 'source untouched');
});

test('a folder without a build file is refused with a reason', () => {
  const src = project({ 'src/test/java/A.java': 'class A {}' });
  assert.throws(() => copyFrameworkAsIs({ sourceRoot: src, from: { name: 'Acme' }, to: { name: 'Globex' } }), /no pom\.xml or build\.gradle/);
});

test('the tunnel login is written to a private config file, not the command line', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'integrations', 'ltTunnel.js'), 'utf8');
  assert.match(code, /spawn\(exe, \["--config", cfg\]/);
  assert.doesNotMatch(code, /'--key', key/);
  assert.match(code, /dropCfg\(\); if \(err\)/, 'the config file is removed when the start finishes either way');
});
