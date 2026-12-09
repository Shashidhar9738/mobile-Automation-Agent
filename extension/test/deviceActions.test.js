'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/env/deviceActions');

const els = [
  { index: 0, label: 'Screen', bounds: [0, 0, 1080, 1920] },
  { index: 1, label: 'Mobile number', kind: 'Text field', bounds: [40, 400, 1000, 120] },
  { index: 2, label: 'Confirm', kind: 'Button', bounds: [40, 1700, 1000, 140] },
  { index: 3, label: 'تأكيد', kind: 'Button', bounds: [40, 1500, 1000, 140] },
];

test('a click on the screenshot finds the smallest element under it', () => {
  assert.equal(D.elementAt(els, 500, 450).label, 'Mobile number');
  assert.equal(D.elementAt(els, 500, 1000).label, 'Screen');
  assert.equal(D.elementAt(els, 5000, 5000), null);
  assert.deepEqual(D.centre(els[1]), [540, 460]);
});

test('buttons that confirm, pay or send are confirmed first (English and Arabic); others are not', () => {
  assert.equal(D.needsConfirm(els[2]), true);
  assert.equal(D.needsConfirm(els[3]), true);
  assert.equal(D.needsConfirm(els[1]), false);
  assert.equal(D.needsConfirm(null), false);
});

test('adb arguments: tap, keys, scroll within the screen; points outside refused', () => {
  const size = { width: 1080, height: 1920 };
  assert.deepEqual(D.adbArgs({ kind: 'tap', x: 540.4, y: 460 }, size), ['shell', 'input', 'tap', '540', '460']);
  assert.throws(() => D.adbArgs({ kind: 'tap', x: -1, y: 5 }, size), /outside the screen/);
  assert.deepEqual(D.adbArgs({ kind: 'back' }, size), ['shell', 'input', 'keyevent', '4']);
  assert.deepEqual(D.adbArgs({ kind: 'enter' }, size), ['shell', 'input', 'keyevent', '66']);
  assert.deepEqual(D.adbArgs({ kind: 'scrollDown' }, size), ['shell', 'input', 'swipe', '540', '1440', '540', '576', '400']);
  assert.throws(() => D.adbArgs({ kind: 'reboot' }, size), /Unknown action/);
});

test('typing: spaces and shell characters are safe, env:NAME types the variable, other scripts are explained', () => {
  assert.equal(D.adbText('a b'), 'a%sb');
  assert.equal(D.adbText(`x&y;"z"$(id)`), String.raw`x\&y\;\"z\"\$\(id\)`);
  assert.throws(() => D.adbText('مرحبا'), /plain English letters/);
  assert.throws(() => D.adbText(''), /Type something/);
  assert.deepEqual(D.adbArgs({ kind: 'type', text: 'env:MY_PIN' }, {}, { MY_PIN: '1234' }), ['shell', 'input', 'text', '1234']);
  assert.throws(() => D.adbArgs({ kind: 'type', text: 'env:NOT_SET_X' }, {}, {}), /NOT_SET_X is not set/);
});

test('live: one harmless action (scroll) reaches the emulator through adb', { timeout: 60000 }, async (t) => {
  const doctor = require('../src/env/doctor');
  const d = await doctor.diagnose({});
  const dev = d.devices.find((x) => x.state === 'device');
  if (!dev || !d.paths.adb) { t.skip('no device'); return; }
  const r = await doctor.run(d.paths.adb, ['-s', dev.id, ...D.adbArgs({ kind: 'scrollUp' }, { width: 1080, height: 1920 })], { timeout: 30000 });
  assert.ok(r.ok, r.out);
});
