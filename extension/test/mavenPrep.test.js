'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../src/env/mavenPrep');
const doctor = require('../src/env/doctor');
const A = require('../src/env/appInstall');
const { generateStandardFramework, writeFramework } = require('../src/generator/standardFramework');

const OPTS = { clientName: 'Contoso', clientId: 'contoso', app: { androidPackage: 'com.example.app' }, environments: [{ name: 'QA', secrets: {} }] };
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-prep-')), 'contoso-mobile-automation');
const regeneratePom = () => generateStandardFramework(OPTS).files.find((f) => f.path === 'pom.xml').content;
// stand-ins for installed JDKs (javaEnv only uses a folder that really has bin/)
const fakeJdk = (major) => { const home = fs.mkdtempSync(path.join(os.tmpdir(), `jdk${major}-`)); fs.mkdirSync(path.join(home, 'bin')); fs.mkdirSync(path.join(home, 'lib')); return { bin: path.join(home, 'bin', 'java.exe'), major }; };

/** A project as 0.9.16 and earlier made it on a Java 21 computer. */
function oldAgentProject() {
  const d = tmp();
  writeFramework(d, generateStandardFramework(OPTS));
  const pom = path.join(d, 'pom.xml');
  // 0.9.16 wrote <maven.compiler.release> = the newest JDK found (21)
  fs.writeFileSync(pom, fs.readFileSync(pom, 'utf8').replace('<project.build.sourceEncoding>', '<maven.compiler.release>21</maven.compiler.release>\n        <project.build.sourceEncoding>'));
  return d;
}

test('requiredJava reads release, source/target, plugin settings and ${java.version}', () => {
  assert.equal(P.requiredJava('<properties><maven.compiler.release>21</maven.compiler.release></properties>'), 21);
  assert.equal(P.requiredJava('<properties><maven.compiler.source>1.8</maven.compiler.source></properties>'), 8);
  assert.equal(P.requiredJava('<properties><java.version>17</java.version></properties><plugin><artifactId>maven-compiler-plugin</artifactId><configuration><release>${java.version}</release></configuration></plugin>'), 17);
  assert.equal(P.requiredJava('<!-- <maven.compiler.release>21</maven.compiler.release> --><project/>'), null);
});

test('friend\'s case: an agent-made project asking for Java 21 on a Java 11 computer is set to 11 and built with Java 11', () => {
  const d = oldAgentProject();
  const jdk11 = fakeJdk(11);
  const r = P.prepare(d, { javas: [jdk11], regeneratePom, baseEnv: { JAVA_HOME: 'C:\\old', PATH: '' } });
  assert.equal(r.required, 11);
  assert.match(fs.readFileSync(path.join(d, 'pom.xml'), 'utf8'), /<maven\.compiler\.release>11</);
  assert.match(fs.readFileSync(path.join(d, 'pom.xml.agent-backup'), 'utf8'), /<maven\.compiler\.release>21</);
  assert.equal(r.env.JAVA_HOME, path.dirname(path.dirname(jdk11.bin)));
  assert.match(r.fixed.join(' '), /asked for Java 21; it was set to Java 11/);
  // a second check changes nothing more
  assert.deepEqual(P.prepare(d, { javas: [jdk11], regeneratePom }).fixed, []);
});

test('a team\'s own pom.xml is never changed: a new enough JDK is chosen, or the message says which to install', () => {
  const d = tmp(); fs.mkdirSync(d, { recursive: true });
  const pom = '<project><properties><maven.compiler.release>21</maven.compiler.release></properties></project>';
  fs.writeFileSync(path.join(d, 'pom.xml'), pom);
  const j11 = fakeJdk(11); const j21 = fakeJdk(21);
  const r = P.prepare(d, { javas: [j21, j11] });
  assert.equal(r.javaMajor, 21); assert.equal(r.env.JAVA_HOME, path.dirname(path.dirname(j21.bin)));
  assert.throws(() => P.prepare(d, { javas: [j11] }), /needs Java 21.*newest Java on this computer is 11.*Install JDK 21.*not changed/s);
  assert.equal(fs.readFileSync(path.join(d, 'pom.xml'), 'utf8'), pom);
  assert.ok(!fs.existsSync(path.join(d, 'pom.xml.agent-backup')));
});

test('friend\'s case: pom.xml missing from an agent-made project is written again', () => {
  const d = oldAgentProject();
  fs.rmSync(path.join(d, 'pom.xml'));
  const r = P.prepare(d, { javas: [fakeJdk(11)], regeneratePom });
  assert.equal(r.cwd, d);
  assert.match(fs.readFileSync(path.join(d, 'pom.xml'), 'utf8'), /<artifactId>mobile-agent-runtime<\/artifactId>/);
  assert.match(r.fixed.join(' '), /pom\.xml was missing .* written again/);
});

test('pom.xml one folder down is used; none at all gives a plain message', () => {
  const outer = tmp(); const inner = path.join(outer, 'contoso-mobile-automation');
  fs.mkdirSync(inner, { recursive: true }); fs.writeFileSync(path.join(inner, 'pom.xml'), '<project/>');
  const r = P.prepare(outer, { javas: [fakeJdk(11)] });
  assert.equal(r.cwd, inner); assert.match(r.fixed[0], /that folder is used/);
  const empty = tmp(); fs.mkdirSync(empty, { recursive: true });
  assert.throws(() => P.prepare(empty, { javas: [] }), /has no pom\.xml.*OneDrive/s);
  assert.throws(() => P.prepare(path.join(empty, 'gone'), { javas: [] }), /not there any more/);
});

test('real build: an old Java 21 project is corrected and builds with Java 11', { timeout: 900000 }, async (t) => {
  const mvn = doctor.which('mvn') || doctor.findManagedMaven(path.join(os.homedir(), 'MobileAutomationAgent', 'tools'));
  const j11 = (await doctor.findJavas()).find((j) => j.major === 11 && fs.existsSync(path.join(path.dirname(path.dirname(j.bin)), 'lib')));
  if (!mvn || !j11) { t.skip('Maven or a Java 11 JDK not available'); return; }
  const d = oldAgentProject();
  writeFramework(path.join(d, '..', 'unused'), generateStandardFramework(OPTS), { runtimeJar: path.join(__dirname, '..', 'runtime', 'mobile-agent-runtime.jar') });
  fs.cpSync(path.join(d, '..', 'unused', 'lib-repo'), path.join(d, 'lib-repo'), { recursive: true });
  const r = P.prepare(d, { javas: [j11], regeneratePom, baseEnv: { ...process.env, JAVA_HOME: path.join(os.tmpdir(), 'no-jdk') } });
  const b = await doctor.run(mvn, ['-B', '-q', 'test-compile'], { cwd: r.cwd, timeout: 900000, env: r.env });
  assert.ok(b.ok, b.out.slice(-2000));
});

test('app builds: package and version are read from the APK; the apps folder is listed', (t) => {
  const apk = ['Sah_1.1.0.apk', 'ACME_Consumer_New_api.apk'].map((n) => path.join(os.homedir(), 'Downloads', n)).find((f) => fs.existsSync(f));
  assert.throws(() => A.apkInfo('x.ipa'), /Only Android app builds/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-apps-'));
  fs.writeFileSync(path.join(dir, 'a.apk'), 'x'); fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.deepEqual(A.listApps(dir).map((x) => x.name), ['a.apk']);
  assert.deepEqual(A.listApps(path.join(dir, 'missing')), []);
  if (!apk) { t.diagnostic('no real APK on this computer: manifest reading not checked'); return; }
  const i = A.apkInfo(apk);
  assert.match(i.package, /^[a-z][\w.]+$/); assert.match(i.versionName, /^\d+\./); assert.ok(i.versionCode > 0);
});

test('install: adb errors are explained in plain words; success opens the app', async () => {
  const apk = ['Sah_1.1.0.apk', 'ACME_Consumer_New_api.apk'].map((n) => path.join(os.homedir(), 'Downloads', n)).find((f) => fs.existsSync(f));
  if (!apk) return;
  const calls = [];
  const ok = await A.installApk({ adb: 'adb', device: 'emulator-5554', file: apk, run: async (b, args) => { calls.push(args.join(' ')); return { ok: true, out: args.includes('install') ? 'Performing Streamed Install\nSuccess' : 'Events injected: 1' }; } });
  assert.ok(ok.installed && ok.opened);
  assert.match(calls[0], /-s emulator-5554 install -r -g /);
  assert.match(calls[1], /monkey -p \S+ -c android.intent.category.LAUNCHER 1/);
  await assert.rejects(A.installApk({ adb: 'adb', device: 'emulator-5554', file: apk, run: async () => ({ ok: false, out: 'Failure [INSTALL_FAILED_NO_MATCHING_ABIS: ...]' }) }), /not made for this device's processor/);
  await assert.rejects(A.installApk({ adb: null, device: 'x', file: apk, run: async () => ({}) }), /adb\) were not found/);
});

test('moving to another laptop: the client finds its project again under the new user\'s folders', () => {
  const { relocate, ClientStore } = require('../src/core/clientStore');
  const userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-user-'));
  const home = path.join(userHome, 'MobileAutomationAgent');
  fs.mkdirSync(path.join(home, 'clients', 'globex', 'framework', 'x', 'proj'), { recursive: true });
  fs.mkdirSync(path.join(userHome, 'OneDrive - Initech Technologies Ltd', 'Desktop', 'contoso'), { recursive: true });
  fs.mkdirSync(path.join(userHome, 'Downloads', 'ACME_Premaster'), { recursive: true });
  const OLD_AGENT = String.raw`C:\Users\olduser\MobileAutomationAgent\clients\globex\framework\x\proj`;
  assert.equal(relocate(OLD_AGENT, home, userHome), path.join(home, 'clients', 'globex', 'framework', 'x', 'proj'));
  assert.equal(relocate('C:/Users/olduser/Downloads/ACME_Premaster', home, userHome), path.join(userHome, 'Downloads', 'ACME_Premaster'));
  assert.equal(relocate(String.raw`C:\Users\olduser\Desktop\contoso`, home, userHome), path.join(userHome, 'OneDrive - Initech Technologies Ltd', 'Desktop', 'contoso'));
  assert.equal(relocate(String.raw`C:\Users\olduser\Desktop\missing`, home, userHome), null);
  // through the store: the saved path is corrected once and kept
  const store = new ClientStore(home);
  const c = store.create('Shop', {});
  const target = path.join(home, 'clients', 'globex', 'framework', 'x', 'proj');
  c.framework = { sourceType: 'folder', path: OLD_AGENT };
  store.save(c);
  const got = store.get(c.id);
  if (path.resolve(got.framework.path) === path.resolve(target)) {
    assert.match(got.framework.movedFrom, /olduser/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(store.dir(c.id), 'client.json'), 'utf8')).framework.path, got.framework.path);
  } else assert.fail(`not relocated: ${got.framework.path}`);
});
