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
