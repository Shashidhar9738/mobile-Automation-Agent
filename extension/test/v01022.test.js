'use strict';
const test = require('node:test');
const assert = require('node:assert');
const CLOUD = require('../src/integrations/cloud');

const LIST = CLOUD.PROVIDERS.lambdatest.parseDevices([
  { deviceName: 'Galaxy S23', platformVersion: '13', platformName: 'android' },
  { deviceName: 'Galaxy S23', platformVersion: '16', platformName: 'android' },
  { deviceName: 'Galaxy S23 Ultra', platformVersion: '13', platformName: 'android' },
  { deviceName: 'Pixel 8', platformVersion: '14', platformName: 'android' },
  { deviceName: 'iPhone 15', platformVersion: '17', platformName: 'ios' },
]);

test('0.10.22: LambdaTest lists its devices; the saved phone is checked against them', () => {
  assert.ok(CLOUD.PROVIDERS.lambdatest.devices());
  assert.strictEqual(LIST.length, 5);
  assert.deepStrictEqual(CLOUD.matchDevice(LIST, { name: 'Galaxy S23', platform: 'android', version: '13' }), { ok: true });
  assert.deepStrictEqual(CLOUD.matchDevice(LIST, { name: 'Galaxy S23', platform: 'android', version: '' }), { ok: true });
  // The GETESA case: a name LambdaTest does not use and an Android version that phone does not have
  const bad = CLOUD.matchDevice(LIST, { name: 'Samsung s23', platform: 'android', version: '17' }, 'LambdaTest');
  assert.strictEqual(bad.ok, false);
  assert.match(bad.message, /no phone called "Samsung s23"/);
  assert.match(bad.message, /Galaxy S23 \(Android 13\)/);
  // Same phone, version not offered
  const ver = CLOUD.matchDevice(LIST, { name: 'Galaxy S23', platform: 'android', version: '17' }, 'LambdaTest');
  assert.strictEqual(ver.ok, false); assert.match(ver.message, /not offered with Android 17/);
  // Only the spelling differs: corrected, not refused
  const fix = CLOUD.matchDevice(LIST, { name: 'galaxy s23', platform: 'android', version: '16' }, 'LambdaTest');
  assert.deepStrictEqual(fix.fix, { name: 'Galaxy S23' });
  // Emulators and an empty list are not checked
  assert.ok(CLOUD.matchDevice(LIST, { name: 'Anything', platform: 'android', real: false }).ok);
  assert.ok(CLOUD.matchDevice([], { name: 'Anything', platform: 'android' }).ok);
});

test('0.10.22: "Press Enter" is the keyboard key, not an element called "Enter"', () => {
  const U = require('../src/gen/understand');
  for (const t of ['Press Enter', 'press the Enter key', 'Hit return', 'Tap the Done key']) assert.strictEqual(U.parseAction(t, {}).action, 'enterKey', t);
  assert.strictEqual(U.parseAction('Tap Done', {}).action, 'tap');
  assert.strictEqual(U.parseAction('Tap "Enter"', {}).action, 'tap');
});

test('0.10.24: an answer can hold several actions ("Tap Language, then tap English")', () => {
  const U = require('../src/gen/understand');
  const tc = { key: 'k', id: 'k', fields: { title: 't', steps: 'change via dropdown' } };
  const q = U.analyzeCase(tc, {}, {}).steps[0];
  assert.strictEqual(q.action, 'unknown');
  const a = U.analyzeCase(tc, { case: { [`step:${q.id}`]: 'Tap "Language", then tap "English"' } }, {});
  assert.deepStrictEqual(a.steps.map((s) => [s.action, s.target]), [['tap', 'Language'], ['tap', 'English']]);
  assert.strictEqual(new Set(a.steps.map((s) => s.id)).size, 2);
  const one = U.analyzeCase(tc, { case: { [`step:${q.id}`]: 'Select English' } }, {});
  assert.deepStrictEqual(one.steps.map((s) => s.target), ['English']);
});

test('0.10.25: LambdaTest runs grant Android permissions inside lt:options; the framework presses Allow and waits for a slow start', () => {
  const CL = require('../src/integrations/cloud');
  const cfg = { provider: 'lambdatest', username: 'qa', device: { name: 'Galaxy S25', platform: 'android', version: '15', real: true }, apps: { android: { appId: 'lt://APP1' } } };
  const r = CL.runSetup(cfg, 'k3y-value', { generated: true, runName: 'R' });
  assert.strictEqual(r.props['capability.lt:options.autoGrantPermissions'], 'true');
  const SF = require('../src/generator/standardFramework');
  const files = SF.generateStandardFramework({ clientName: 'Demo', clientId: 'demo', app: {} }).files;
  const loc = files.find((f) => f.path.endsWith('/locators/Locator.java')).content;
  assert.match(loc, /permissioncontroller:id\/permission_allow_button/);
  assert.match(loc, /allowPermissionDialog\(d\);/);
  const dm = files.find((f) => f.path.endsWith('/core/DriverManager.java')).content;
  assert.match(dm, /app\.startSeconds/); assert.match(dm, /STARTED\.set/);
  const bp = files.find((f) => f.path.endsWith('/core/BasePage.java')).content;
  assert.doesNotMatch(bp, /driver, timeout/); assert.match(bp, /waitTime\(\)/);
});
