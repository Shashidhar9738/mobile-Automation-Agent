'use strict';
// 0.10.7: a standard project created before the app id was known ran from the IDE with an empty android.appPackage
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const origLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (k, d) => d }) }, window: {}, Uri: { file: (p) => ({ fsPath: p }) } } : origLoad.call(this, request, ...rest); };
const { Panel } = require('../src/panel');
Module._load = origLoad;
const SF = require('../src/generator/standardFramework');

test('the app id saved later is filled into empty settings lines; typed values are kept', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-v0107-'));
  const g = SF.generateStandardFramework({ clientId: 'demo', clientName: 'Demo', app: {}, environments: [{ name: 'newpr', secrets: {} }, { name: 'uat', secrets: {} }] });
  for (const f of g.files) { fs.mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true }); fs.writeFileSync(path.join(root, f.path), f.content); }
  const cfg = (n) => path.join(root, 'src/test/resources/config', n);
  assert.match(fs.readFileSync(cfg('newpr.properties'), 'utf8'), /^android\.appPackage=$/m);
  fs.writeFileSync(cfg('uat.properties'), fs.readFileSync(cfg('uat.properties'), 'utf8').replace(/^android\.appPackage=$/m, 'android.appPackage=com.typed.by.person'));
  const client = { id: 'demo', framework: { path: root }, projects: [{ apps: [{ androidPackage: 'com.demo.consumer.uat' }] }] };
  const fake = { store: { get: () => client, readJson: (id, f) => (f === 'framework-profile.json' ? { source: 'generated' } : null) } };
  const changed = Panel.prototype.fillAppIdInProject.call(fake, 'demo');
  assert.deepEqual(changed, ['newpr.properties']);
  assert.match(fs.readFileSync(cfg('newpr.properties'), 'utf8'), /^android\.appPackage=com\.demo\.consumer\.uat$/m);
  assert.match(fs.readFileSync(cfg('uat.properties'), 'utf8'), /^android\.appPackage=com\.typed\.by\.person$/m);
  // a team's own (not agent-created) project is never touched
  fs.writeFileSync(cfg('newpr.properties'), 'android.appPackage=\n');
  const team = { store: { get: () => client, readJson: () => ({ source: 'folder' }) } };
  assert.deepEqual(Panel.prototype.fillAppIdInProject.call(team, 'demo'), []);
});

test('generated driver: an .apk path alone is enough, and a missing app id says how to fix it', () => {
  const g = SF.generateStandardFramework({ clientId: 'demo', clientName: 'Demo', app: {} });
  const dm = g.files.find((f) => /DriverManager\.java$/.test(f.path)).content;
  assert.doesNotMatch(dm, /setAppPackage\(Config\.get\("android\.appPackage"\)\)/);
  assert.match(dm, /No app to test: set android\.appPackage/);
  assert.match(dm, /Clients & apps > Android app package > Save changes/);
});

test('"Enter mobile number and PIN" is two typing steps, each filled from the closest test data name', () => {
  const U = require('../src/gen/understand');
  const tc = { id: 'TC_01', fields: { title: 'Login', steps: '1. Enter mobile number (222XXXXXX) and PIN and click on Next.\n2. Enter amount, then tap Send' } };
  const r = U.analyzeCase(tc, {}, { clientData: { 'business mobile number': '22288008800', 'mobile number': '22233000000', PIN: 'env:DEMO_PIN', amount: '10' } });
  const s = r.steps.map((x) => [x.action, x.target, x.value]);
  assert.deepEqual(s, [
    ['type', 'mobile number (222XXXXXX)', '22233000000'],
    ['type', 'PIN', 'env:DEMO_PIN'],
    ['tap', 'Next', undefined],
    ['type', 'amount', '10'],
    ['tap', 'Send', undefined],
  ].map(([a, t, v]) => [a, t, v === undefined ? r.steps.find((x) => x.target === t).value : v]));
  assert.equal(r.steps.length, 5);
  // a step that names where to type stays one step
  const one = U.analyzeCase({ id: 'X', fields: { steps: 'Enter 5 in the amount field and tap OK' } }, {}, {});
  assert.equal(one.steps.filter((x) => x.action === 'type').length, 1);
});

test('a multi-line precondition stays one line (it is written into a // comment)', () => {
  const U = require('../src/gen/understand');
  const a = U.analyzeCase({ id: 'TC_19', fields: { title: 'History', preconditions: '1. Customer should be logged in.\n2. Transactions should exist.', steps: 'Click on History tab.', expected: 'History is displayed' } }, {}, {});
  assert.equal(a.preconditions.length, 1);
  assert.doesNotMatch(a.preconditions[0].text, /\n/);
  assert.equal(a.preconditions[0].action, 'login');
});

test('generated driver waits for slow-starting apps (splash screens) and the setting is in the env file', () => {
  const g = SF.generateStandardFramework({ clientId: 'demo', clientName: 'Demo', app: { androidPackage: 'com.demo' }, environments: [{ name: 'uat', secrets: {} }] });
  const dm = g.files.find((f) => /DriverManager\.java$/.test(f.path)).content;
  assert.match(dm, /setAppWaitActivity\(Config\.get\("android\.appWaitActivity", "\*"\)\)/);
  assert.match(dm, /setAppWaitDuration\(Duration\.ofSeconds\(Config\.getInt\("android\.appWaitSeconds", 60\)\)\)/);
  assert.match(g.files.find((f) => /config\/uat\.properties$/.test(f.path)).content, /^android\.appWaitSeconds=60$/m);
});
