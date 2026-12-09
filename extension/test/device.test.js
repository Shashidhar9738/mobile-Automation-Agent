'use strict';
/**
 * Device tests: run only when Appium is running and an Android device/emulator is connected (otherwise skipped).
 * They use the real runtime jar shipped in the extension.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const doctor = require('../src/env/doctor');

const JAR = path.join(__dirname, '..', 'runtime', 'mobile-agent-runtime.jar');

async function ready() {
  const d = await doctor.diagnose({ toolsDir: path.join(os.homedir(), 'MobileAutomationAgent', 'tools') });
  const server = d.checks.find((c) => c.key === 'appiumServer').status === 'ok';
  const device = d.devices.find((x) => x.state === 'device');
  return server && device && d.paths.java ? { d, device } : null;
}

test('capture the current screen of a real device and analyse it', { timeout: 300000 }, async (t) => {
  const r = await ready();
  if (!r) { t.skip('Appium or an Android device is not available'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-cap-'));
  const out = await doctor.run(r.d.paths.java, ['-jar', JAR, 'capture', 'http://127.0.0.1:4723', dir, 'now', 'android', r.device.id], { timeout: 280000 });
  const res = JSON.parse(out.out.slice(out.out.indexOf('{')));
  assert.ok(!res.error, res.error);
  assert.equal(res.platform, 'ANDROID');
  assert.ok(res.totalNodes > 0);
  assert.ok(res.device.currentPackage, 'knows which app is in front');
  assert.ok(fs.statSync(path.join(dir, 'now.png')).size > 1000, 'screenshot saved');
  assert.match(fs.readFileSync(path.join(dir, 'now.xml'), 'utf8'), /<hierarchy/);
});
