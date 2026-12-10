'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const SPEED = require('../src/env/deviceSpeed');
const SF = require('../src/generator/standardFramework');
const CG = require('../src/gen/codegen');

test('0.10.16: emulator starts with quick boot (except writable-system ones)', () => {
  assert.deepStrictEqual(SPEED.fastEmulatorArgs(['-avd', 'a', '-no-snapshot-load', '-no-audio']), ['-avd', 'a', '-no-audio', '-no-boot-anim']);
  assert.deepStrictEqual(SPEED.fastEmulatorArgs(['-avd', 'a', '-no-snapshot', '-no-boot-anim']), ['-avd', 'a', '-no-boot-anim']);
  const w = ['-avd', 'a', '-writable-system', '-no-snapshot'];
  assert.deepStrictEqual(SPEED.fastEmulatorArgs(w), w);
});

test('0.10.16: device tuning turns animations off, compiles a non-debuggable app once, never a debuggable one', async () => {
  const calls = [];
  const dump = (dbg) => `Package [com.a]\n pkgFlags=[ ${dbg ? 'DEBUGGABLE ' : ''}HAS_CODE ]\n lastUpdateTime=2026-01-01\n x86_64: [status=run-from-apk] [reason=unknown]`;
  const fake = (dbg) => async (adb, args) => {
    calls.push(args.slice(2).join(' '));
    const a = args.slice(3);
    if (a[0] === 'settings' && a[1] === 'get') return { ok: true, out: '1.0' };
    if (a[0] === 'pm') return { ok: true, out: 'package:/data/app/io.appium.settings/base.apk' };
    if (a[0] === 'dumpsys') return { ok: true, out: dump(dbg) };
    return { ok: true, out: 'Success' };
  };
  const memo = {};
  let r = await SPEED.tuneDevice(fake(false), 'adb', 'emulator-5554', { appPackage: 'com.a', memo });
  assert.ok(r.skipDeviceInit);
  assert.ok(r.steps.includes('animations turned off') && r.steps.includes('app compiled for a faster start'));
  assert.strictEqual(calls.filter((c) => /settings put global \w+ 0/.test(c)).length, 3);
  calls.length = 0;
  r = await SPEED.tuneDevice(fake(false), 'adb', 'emulator-5554', { appPackage: 'com.a', memo });
  assert.ok(!calls.some((c) => /compile/.test(c)), 'compiled once per app version');
  calls.length = 0;
  await SPEED.tuneDevice(fake(true), 'adb', 'emulator-5554', { appPackage: 'com.a', memo: {} });
  assert.ok(!calls.some((c) => /compile/.test(c)), 'debuggable builds cannot be compiled');
});

test('0.10.16: generated DriverManager starts faster and reads appium.skipDeviceInit', () => {
  const r = SF.generateStandardFramework({ clientName: 'Demo', basePackage: 'com.x.demo', app: { androidPackage: 'com.x' }, envs: [{ name: 'qa' }] });
  const dm = r.files.find((f) => /core\/DriverManager\.java$/.test(f.path)).content;
  assert.match(dm, /setDisableWindowAnimation\(Config\.getBoolean\("appium\.disableAnimations", true\)\)/);
  assert.match(dm, /appium\.skipDeviceInit/);
  assert.match(r.files.find((f) => /config\/qa\.properties$/.test(f.path)).content, /appium\.disableAnimations=true/);
});

test('0.10.16: "Start over" removes generated scripts but never the framework of an agent-made project', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-reset-'));
  const r = SF.generateStandardFramework({ clientName: 'Demo', basePackage: 'com.x.demo', app: { androidPackage: 'com.x' }, envs: [{ name: 'qa' }] });
  SF.writeFramework(root, r);
  CG.writeGenerated(root, [
    { path: 'src/test/java/com/x/demo/tests/LoginTest.java', content: 'class LoginTest {}' },
    { path: 'src/test/java/com/x/demo/pages/LoginPage.java', content: 'class LoginPage {}' },
  ]);
  const out = CG.resetGenerated(root);
  assert.ok(!fs.existsSync(path.join(root, 'src/test/java/com/x/demo/tests/LoginTest.java')));
  assert.ok(!fs.existsSync(path.join(root, 'src/test/java/com/x/demo/pages/LoginPage.java')));
  for (const f of r.files) assert.ok(fs.existsSync(path.join(root, ...f.path.split('/'))), `kept ${f.path}`);
  assert.ok(out.keptFramework.includes('pom.xml'));
  // stale clean-up keeps them too
  CG.removeStaleGenerated(root, new Set(), (rel) => /\.java$/.test(rel));
  for (const f of r.files) assert.ok(fs.existsSync(path.join(root, ...f.path.split('/'))), `still there: ${f.path}`);
  fs.rmSync(root, { recursive: true, force: true });
});
