'use strict';
// 0.10.5: Screen analyzer on a cloud phone (LambdaTest): capture, person-driven actions, safety, idle close
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CloudScreen } = require('../src/integrations/cloudScreen');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
function fakeWd(source = '<hierarchy><node text="Hello"/></hierarchy>') {
  const calls = [];
  return {
    calls,
    source: async () => source,
    screenshot: async () => PNG,
    currentApp: async () => ({ currentPackage: 'com.acme.pay', currentActivity: '.ui.LoginActivity' }),
    tapAt: async (x, y) => { calls.push(['tap', x, y]); },
    focused: async () => 'el-1',
    type: async (el, v) => { calls.push(['type', el, v]); },
    back: async () => { calls.push(['back']); },
    pressKey: async (k) => { calls.push(['key', k]); },
    scroll: async (d) => { calls.push(['scroll', d]); },
    quit: async () => { calls.push(['quit']); },
  };
}
const analyze = async (file) => ({ width: 1080, height: 1920, elements: [
  { index: 1, label: 'Login', text: 'Login', bounds: [100, 100, 200, 100], locators: [] },
  { index: 2, label: 'Pay now', text: 'Pay now', bounds: [100, 1500, 400, 120], locators: [] },
], xml: fs.readFileSync(file, 'utf8') });
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maa-cloudscr-'));

test('capture returns the same shape as a local capture, marked as cloud, with the files saved', async () => {
  const cs = new CloudScreen({ wd: fakeWd(), analyze, dir: dir(), device: { name: 'Galaxy S23', version: '14' }, provider: 'LambdaTest' });
  const cap = await cs.capture();
  assert.equal(cap.cloud, true);
  assert.equal(cap.device.currentActivity, '.ui.LoginActivity');
  assert.match(cap.device.deviceModel, /Galaxy S23 \(LambdaTest\)/);
  assert.ok(fs.existsSync(cap.sourceFile) && fs.existsSync(cap.screenshotFile));
  assert.match(cap.screenshot, /^data:image\/png;base64,/);
  await cs.close();
});

test('taps on a point or an element go to the cloud phone; pay/confirm buttons ask first', async () => {
  const wd = fakeWd(); const cs = new CloudScreen({ wd, analyze, dir: dir(), provider: 'LambdaTest' });
  const cap = await cs.capture();
  await cs.act({ kind: 'tap', index: 1 }, cap);
  assert.deepEqual(wd.calls.at(-1), ['tap', 200, 150]);
  const asked = [];
  const r = await cs.act({ kind: 'tap', x: 300, y: 1560 }, cap, async (el) => { asked.push(el.label); return false; });
  assert.deepEqual(r, { cancelled: true });
  assert.deepEqual(asked, ['Pay now']);
  assert.ok(!wd.calls.some((c) => c[0] === 'tap' && c[2] === 1560), 'nothing tapped when the person says no');
  await assert.rejects(cs.act({ kind: 'tap', x: 5000, y: 10 }, cap), /outside the screen/);
  await cs.close();
});

test('env:NAME is typed from the environment and blanked in later saved screens', async () => {
  const wd = fakeWd('<hierarchy><node text="PIN 482915"/></hierarchy>');
  const cs = new CloudScreen({ wd, analyze, dir: dir(), env: { ACME_PIN: '482915' } });
  await cs.act({ kind: 'type', text: 'env:ACME_PIN' }, null);
  assert.deepEqual(wd.calls.at(-1), ['type', 'el-1', '482915']);
  const cap = await cs.capture();
  assert.ok(!fs.readFileSync(cap.sourceFile, 'utf8').includes('482915'), 'the PIN is not in the saved screen');
  await assert.rejects(cs.act({ kind: 'type', text: 'env:MISSING_PIN' }, null), /not set on this computer/);
  await cs.close();
});

test('Back, Enter and scrolling; the session closes when idle and refuses work afterwards', async () => {
  const wd = fakeWd(); const reasons = [];
  const cs = new CloudScreen({ wd, analyze, dir: dir(), idleMs: 40, onClose: (r) => reasons.push(r) });
  await cs.act({ kind: 'back' }, null); await cs.act({ kind: 'enter' }, null); await cs.act({ kind: 'scrollDown' }, null);
  assert.deepEqual(wd.calls.slice(0, 3), [['back'], ['key', 66], ['scroll', 'down']]);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(reasons, ['idle']);
  assert.deepEqual(wd.calls.at(-1), ['quit']);
  await assert.rejects(cs.capture(), /was closed/);
});
