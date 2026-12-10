'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const CLOUD = require('../src/integrations/cloud');
const { buildArgs } = require('../src/run/runner');

const KEY = 'fakeKey123456'; // secret-scan: ignore (fake value)
const res = (status, body) => ({ ok: status < 400, status, json: async () => body });

test('login check: accepted, rejected, unreachable', async () => {
  let seen = null;
  const ok = await CLOUD.checkLogin({ provider: 'lambdatest', username: 'qa' }, KEY, { fetchImpl: async (url, init) => { seen = { url, init }; return res(200, {}); } });
  assert.equal(ok.ok, true);
  assert.match(seen.url, /api\.lambdatest\.com/);
  assert.equal(seen.init.headers.Authorization, `Basic ${Buffer.from(`qa:${KEY}`).toString('base64')}`);
  const bad = await CLOUD.checkLogin({ provider: 'browserstack', username: 'qa' }, KEY, { fetchImpl: async () => res(401, {}) });
  assert.equal(bad.ok, false); assert.match(bad.message, /did not accept/);
  const err = new TypeError('fetch failed'); err.cause = { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' };
  const proxy = await CLOUD.checkLogin({ provider: 'saucelabs', username: 'qa', region: 'eu-central-1' }, KEY, { fetchImpl: async (u) => { assert.match(u, /eu-central-1/); throw err; } });
  assert.match(proxy.message, /certificate|proxy/i);
  const none = await CLOUD.checkLogin({ provider: 'lambdatest', username: 'qa' }, '');
  assert.equal(none.ok, false); assert.match(none.message, /access key/);
});

test('upload returns the provider app id', async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-cloud-')), 'app.apk'); fs.writeFileSync(f, 'PK fake');
  const lt = await CLOUD.uploadApp({ provider: 'lambdatest', username: 'qa' }, KEY, f, { fetchImpl: async (url, init) => { assert.match(url, /app\/upload\/realDevice/); assert.ok(init.body.get('appFile')); return res(200, { app_id: 'APP1001', name: 'app.apk' }); } });
  assert.equal(lt.appId, 'lt://APP1001'); assert.equal(lt.platform, 'android');
  const bs = await CLOUD.uploadApp({ provider: 'browserstack', username: 'qa' }, KEY, f, { fetchImpl: async () => res(200, { app_url: 'bs://abc' }) });
  assert.equal(bs.appId, 'bs://abc');
  const sl = await CLOUD.uploadApp({ provider: 'saucelabs', username: 'qa' }, KEY, f, { fetchImpl: async (u, init) => { assert.ok(init.body.get('payload')); return res(201, { item: { id: 'x-1' } }); } });
  assert.equal(sl.appId, 'storage:x-1');
  await assert.rejects(CLOUD.uploadApp({ provider: 'browserstack', username: 'qa' }, KEY, f, { fetchImpl: async () => res(422, { error: 'Invalid file' }) }), /Invalid file/);
});

test('device lists: live (BrowserStack and LambdaTest)', async () => {
  const bs = await CLOUD.listDevices({ provider: 'browserstack', username: 'qa' }, KEY, { fetchImpl: async () => res(200, [{ os: 'android', os_version: '13.0', device: 'Samsung Galaxy S23', realMobile: true }, { os: 'ios', os_version: '17', device: 'iPhone 15', realMobile: true }, { os: 'android', os_version: '13.0', device: 'Samsung Galaxy S23', realMobile: true }]) });
  assert.equal(bs.live, true); assert.equal(bs.devices.length, 2, 'duplicates removed');
  const lt = await CLOUD.listDevices({ provider: 'lambdatest', username: 'qa' }, KEY, { fetchImpl: async () => res(200, [{ deviceName: 'Galaxy S23', platformVersion: '13', platformName: 'android' }, { deviceName: 'iPhone 15', platformVersion: '17', platformName: 'ios' }]) });
  assert.equal(lt.live, true); assert.ok(lt.devices.some((d) => d.platform === 'ios' && d.name === 'iPhone 15'));
});

test('run setup: secrets only as env vars / env: references; args are valid', () => {
  const cfg = { provider: 'lambdatest', username: 'qa user', device: { name: 'Galaxy S23', platform: 'android', version: '13', real: true }, apps: { android: { appId: 'lt://APP1' } } };
  const r = CLOUD.runSetup(cfg, 'k:ey/1', { generated: true, runName: 'R1' });
  assert.equal(r.env.LT_USERNAME, 'qa user'); assert.equal(r.env.LT_ACCESS_KEY, 'k:ey/1');
  const u = new URL(r.env.MA_CLOUD_URL);
  assert.equal(u.host, 'mobile-hub.lambdatest.com'); assert.equal(decodeURIComponent(u.password), 'k:ey/1'); assert.equal(decodeURIComponent(u.username), 'qa user');
  assert.equal(r.props['appium.url'], 'env:MA_CLOUD_URL');
  assert.equal(r.props['capability.lt:options.deviceName'], 'Galaxy S23');
  assert.equal(r.props['capability.lt:options.accessKey'], 'env:LT_ACCESS_KEY');
  assert.equal(r.props['android.app'], 'lt://APP1');
  const args = buildArgs({ props: r.props });
  assert.ok(!args.join(' ').includes('k:ey/1'), 'access key never on the command line');
  assert.ok(args.includes('-Dcapability.lt:options.isRealMobile=true'));
  assert.ok(r.redact.includes('k:ey/1'));
  // existing framework: only env vars, no -D settings
  assert.deepEqual(CLOUD.runSetup(cfg, KEY, { generated: false }).props, {});
  // missing pieces give plain messages
  assert.throws(() => CLOUD.runSetup({ ...cfg, apps: {} }, KEY, { generated: true }), /Upload the Android/);
  assert.throws(() => CLOUD.runSetup({ ...cfg, device: null }, KEY, {}), /Choose a LambdaTest device/);
  assert.throws(() => CLOUD.runSetup(cfg, '', {}), /access key/);
  const bs = CLOUD.runSetup({ provider: 'browserstack', username: 'qa', device: { name: 'iPhone 15', platform: 'ios', version: '17' }, apps: { ios: { appId: 'bs://i' } } }, KEY, { generated: true });
  assert.equal(bs.props.platform, 'ios'); assert.equal(bs.props['capability.bstack:options.osVersion'], '17'); assert.equal(bs.props['ios.app'], 'bs://i');
});

test('redaction hides the key in log lines', () => {
  assert.equal(CLOUD.redact('https://qa:SECRETKEY@hub', ['SECRETKEY']), 'https://qa:****@hub');
});

test('key file: per-client key wins over the all-clients key; bad or missing file is ignored', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-keys-'));
  assert.equal(CLOUD.keyFromFile(home, 'globex', 'lambdatest'), null, 'no file');
  fs.writeFileSync(path.join(home, CLOUD.KEY_FILE), '{ not json');
  assert.equal(CLOUD.keyFromFile(home, 'globex', 'lambdatest'), null, 'broken file');
  fs.writeFileSync(path.join(home, CLOUD.KEY_FILE), JSON.stringify({ lambdatest: { accessKey: 'ALL_KEY' }, clients: { globex: { lambdatest: { accessKey: 'GLOBEX_KEY' } } } })); // secret-scan: ignore (fake value)
  assert.equal(CLOUD.keyFromFile(home, 'globex', 'lambdatest'), 'GLOBEX_KEY');
  assert.equal(CLOUD.keyFromFile(home, 'other', 'lambdatest'), 'ALL_KEY');
  assert.equal(CLOUD.keyFromFile(home, 'globex', 'browserstack'), null);
});
