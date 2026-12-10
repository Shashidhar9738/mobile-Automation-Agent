'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const Module = require('module');
const SF = require('../src/generator/standardFramework');

const OPTS = { clientName: 'Demo', basePackage: 'com.x.demo', app: { androidPackage: 'com.x' }, envs: [{ name: 'qa' }] };

test('0.10.18: missing framework files are put back, files that are there are never touched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-restore-'));
  const r = SF.generateStandardFramework(OPTS);
  SF.writeFramework(root, r);
  const props = r.files.find((f) => /config\/qa\.properties$/.test(f.path)).path;
  fs.writeFileSync(path.join(root, ...props.split('/')), 'android.appPackage=mine\n');
  fs.rmSync(path.join(root, 'pom.xml')); fs.rmSync(path.join(root, '.mobile-agent', 'framework.json'));
  const cfg = r.files.find((f) => /config\/Config\.java$/.test(f.path)).path; fs.rmSync(path.join(root, ...cfg.split('/')));
  fs.mkdirSync(path.join(root, 'src/test/java/com/x/demo/tests'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/test/java/com/x/demo/tests/LoginTest.java'), 'class LoginTest {}');
  const written = SF.restoreMissingFramework(root, r);
  assert.deepStrictEqual(written.sort(), ['.mobile-agent/framework.json', cfg, 'pom.xml'].sort());
  assert.strictEqual(fs.readFileSync(path.join(root, ...props.split('/')), 'utf8'), 'android.appPackage=mine\n');
  assert.strictEqual(fs.readFileSync(path.join(root, 'src/test/java/com/x/demo/tests/LoginTest.java'), 'utf8'), 'class LoginTest {}');
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'generated.json'), 'utf8'))['pom.xml']);
  assert.deepStrictEqual(SF.restoreMissingFramework(root, r), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('0.10.18: Record gets the device ready and opens the app when it is not in front', async () => {
  const vscodeMock = { workspace: { getConfiguration: () => ({ get: (k, d) => d }) }, window: { showInformationMessage: async () => null, showWarningMessage: async () => null }, Uri: { file: (p) => ({ fsPath: p }) } };
  const orig = Module._load; Module._load = function (r, ...rest) { return r === 'vscode' ? vscodeMock : orig.call(this, r, ...rest); };
  const { Panel } = require('../src/panel'); Module._load = orig;
  const doctor = require('../src/env/doctor'); const run = doctor.run; const calls = [];
  doctor.run = async (cmd, args) => { calls.push(args.join(' ')); return args.includes('dumpsys') ? { ok: true, out: 'mCurrentFocus=Window{1 u0 com.google.android.apps.nexuslauncher/.NexusLauncherActivity}' } : { ok: true, out: 'Events injected: 1' }; };
  let prepared = null;
  const panel = { genCtx: () => ({ client: { projects: [{ apps: [{ androidPackage: 'com.getesa.consumer.uat' }] }] }, cases: { load: () => ({ cases: { k1: { key: 'k1', id: 'TC_01', fields: { title: 'Login' } } } }) } }),
    prepareLocalDevice: async (udid, o) => { prepared = o; return 'emulator-5554'; }, lastDoctor: { paths: { adb: 'adb' } }, recordingView: Panel.prototype.recordingView };
  try {
    const v = await Panel.prototype.handlers.recordStart.call(panel, { caseKey: 'k1' });
    assert.strictEqual(prepared.appPackage, 'com.getesa.consumer.uat', 'emulator + Appium started, device tuned for the app');
    assert.ok(calls.some((c) => /monkey -p com\.getesa\.consumer\.uat/.test(c)), 'the app is opened');
    assert.strictEqual(v.caseId, 'TC_01');
    calls.length = 0;
    doctor.run = async (cmd, args) => { calls.push(args.join(' ')); return { ok: true, out: 'mCurrentFocus=Window{1 u0 com.getesa.consumer.uat/com.comviva.Splash}' }; };
    await Panel.prototype.handlers.recordStart.call(panel, { caseKey: 'k1' });
    assert.ok(!calls.some((c) => /monkey/.test(c)), 'an app already in front is not restarted');
  } finally { doctor.run = run; }
});

test('0.10.19: reviews never cover the agent\'s own .mobile-agent folder (also in older copies)', () => {
  const { ReviewStore, projectFiles } = require('../src/review/workSession');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-rv-')); const cdir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-rvc-'));
  fs.mkdirSync(path.join(root, '.mobile-agent', 'old'), { recursive: true });
  fs.writeFileSync(path.join(root, '.mobile-agent', 'old', 'LoginPage.java'), 'class LoginPage {}');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true }); fs.writeFileSync(path.join(root, 'src', 'A.java'), 'class A {}');
  assert.deepStrictEqual(Object.keys(projectFiles(root)), ['src/A.java']);
  const rs = new ReviewStore(cdir); const s = rs.begin({ root, origin: 'rules' });
  // a copy made by an older version listed the folder: it is not reported as deleted
  const mf = path.join(rs.sessionDir(s.id), 'manifest.json'); const m = JSON.parse(fs.readFileSync(mf, 'utf8')); m['.mobile-agent/old/LoginPage.java'] = 'x'; fs.writeFileSync(mf, JSON.stringify(m));
  fs.rmSync(path.join(root, '.mobile-agent'), { recursive: true });
  assert.deepStrictEqual(rs.changes(s.id), []);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(cdir, { recursive: true, force: true });
});
