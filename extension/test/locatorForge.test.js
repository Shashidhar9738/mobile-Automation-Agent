'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLocatorForge, EXPECTED } = require('../src/integrations/locatorForge');

const fakeFetch = (spec, status = 200) => async () => ({ ok: status < 400, status, json: async () => spec });

test('healthy service', async () => {
  const paths = Object.fromEntries(EXPECTED.map((p) => [p, {}]));
  const r = await checkLocatorForge('http://lf:8000/#sdui', { fetchImpl: fakeFetch({ info: { title: 'Locator Finder', version: '0.1.0' }, paths }) });
  assert.equal(r.ok, true);
  assert.equal(r.url, 'http://lf:8000', 'hash fragment stripped');
  assert.match(r.message, /all 6 expected functions/);
});

test('changed service reports missing endpoints', async () => {
  const r = await checkLocatorForge('http://lf:8000', { fetchImpl: fakeFetch({ info: { title: 'X' }, paths: { '/api/upload': {} } }) });
  assert.equal(r.ok, false);
  assert.equal(r.missing.length, 5);
});

test('connection refused gives a plain explanation', async () => {
  const err = new TypeError('fetch failed'); err.cause = { code: 'ECONNREFUSED' };
  const r = await checkLocatorForge('http://lf:8000', { fetchImpl: async () => { throw err; } });
  assert.equal(r.ok, false);
  assert.match(r.message, /Nothing is running/);
});

test('bad address', async () => {
  const r = await checkLocatorForge('lf:8000');
  assert.equal(r.ok, false);
  assert.match(r.message, /http:\/\//);
});

const { rowsToLocators } = require('../src/integrations/locatorForge');
const { humanize } = require('../src/gen/locatorRepo');

test('LocatorForge CSV rows become repository locators (rows copied from a real export)', () => {
  const rows = [['screen', 'name', 'strategy', 'value', 'platform', 'annotation'],
    ['dialog_mobile_network_rename', 'name_edittext', 'id', 'com.android.settings:id/name_edittext', 'android', '@FindBy(id = "com.android.settings:id/name_edittext")'],
    ['nfc_payment_empty', 'Pay with your phone in stores', 'xpath', "//TextView[@text='Pay with your phone in stores']", 'android', ''],
    ['screen_zoom_activity', 'Make smaller', 'accessibility', 'Make smaller', 'android', ''],
    ['x', 'y', 'xpath', "//android.widget.Button[@text='OK']", 'android', ''],
    ['x', 'empty', 'id', '', 'android', '']];
  const r = rowsToLocators(rows, humanize);
  assert.equal(r.locators.length, 4, 'empty values skipped');
  assert.deepEqual(r.locators[0], { screen: 'Dialog mobile network rename', name: 'Name edittext', strategy: 'id', value: 'com.android.settings:id/name_edittext', platform: 'android', note: '' });
  assert.equal(r.locators[1].value, "//*[@text='Pay with your phone in stores']", 'short class name XPath made usable on Appium');
  assert.equal(r.locators[1].note, 'xpath adjusted');
  assert.equal(r.locators[1].name, 'Pay with your phone in stores', 'visible text kept as the name');
  assert.equal(r.locators[2].strategy, 'accessibilityId');
  assert.equal(r.locators[3].value, "//android.widget.Button[@text='OK']", 'full class names left alone');
  assert.equal(r.adjusted, 1);
});

// Live round trip: emulator's Settings app -> LocatorForge -> CSV -> locators. Skipped without device or server.
test('live: upload a real APK to LocatorForge and convert its export', { timeout: 600000 }, async (t) => {
  const os = require('os'); const path = require('path'); const fs = require('fs');
  const doctor = require('../src/env/doctor'); const lf = require('../src/integrations/locatorForge'); const { parseCsv } = require('../src/import/sheets');
  const url = process.env.LOCATORFORGE_URL || 'http://192.0.2.10:8000';
  const h = await checkLocatorForge(url, { timeoutMs: 4000 });
  if (!h.ok) { t.skip(`LocatorForge not reachable: ${h.message}`); return; }
  const d = await doctor.diagnose({ toolsDir: path.join(os.homedir(), 'MobileAutomationAgent', 'tools') });
  const dev = d.devices.find((x) => x.state === 'device');
  if (!dev || !d.paths.adb) { t.skip('no Android device to take an APK from'); return; }
  const apkPath = (await doctor.run(d.paths.adb, ['-s', dev.id, 'shell', 'pm', 'path', 'com.android.settings'])).out.split(/\r?\n/)[0].replace('package:', '').trim();
  const local = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-lf-')), 'settings.apk');
  assert.ok((await doctor.run(d.paths.adb, ['-s', dev.id, 'pull', apkPath, local], { timeout: 120000 })).ok, 'apk pulled');
  const up = await lf.uploadBuild(url, local, 'native');
  assert.ok(up.session_id && up.element_count > 0, JSON.stringify(up));
  const rows = parseCsv(await lf.exportCsv(url, up.session_id));
  const conv = rowsToLocators(rows, humanize);
  // compare with the rows LocatorForge actually exported: its element_count can be higher than its own export
  // (9 Dec: 405 counted, 398 exported for the Android 16 Settings app)
  assert.equal(conv.locators.length, rows.length - 1, 'every exported row converted');
  assert.ok(conv.locators.every((l) => !/^\/\/[A-Za-z]+\[/.test(l.value) || l.value.startsWith('//android.') || l.value.startsWith('//*')), 'no unusable short-name XPaths left');
});

// Live check against the real service; skipped automatically when it can't be reached.
test('live LocatorForge (office network)', async (t) => {
  const url = process.env.LOCATORFORGE_URL || 'http://192.0.2.10:8000';
  const r = await checkLocatorForge(url, { timeoutMs: 4000 });
  if (!r.ok && !r.endpoints) { t.skip(`not reachable: ${r.message}`); return; }
  assert.equal(r.ok, true, r.message);
});
