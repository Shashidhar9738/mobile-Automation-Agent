// 0.10.28: faster runs - one phone session per run, Maven offline first, kept tunnel, safe framework upgrade
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../src/generator/standardFramework');
const RUN = require('../src/run/runner');

const gen = () => F.generateStandardFramework({ clientName: 'Acme Pay', clientId: 'acme', javaVersion: 17, app: {} });
const file = (r, end) => r.files.find((f) => f.path.endsWith(end)).content;

test('framework v8: app.session=run keeps one phone session and resets the app before each test', () => {
  assert.equal(F.GENERATOR_VERSION, 10);
  const r = gen();
  const base = file(r, 'core/BaseTest.java'); const dm = file(r, 'core/DriverManager.java');
  assert.match(base, /protected static boolean sessionPerRun\(\)/);
  assert.match(base, /if \(sessionPerRun\(\)\) \{\s+if \(DriverManager\.isRunning\(\)\) \{\s+DriverManager\.resetApp\(\);/);
  assert.match(base, /if \(!sessionPerRun\(\) && \(!sessionPerClass\(\) \|\| failed\)\)/, 'run mode keeps the phone after a failure too');
  assert.match(dm, /public static void resetApp\(\)/);
  assert.match(dm, /mobile: clearApp/);
  assert.match(dm, /mobile: activateApp/);
  assert.match(dm, /starting a new session/, 'falls back to a new session when the reset fails');
  assert.match(dm, /permissioncontroller/, 'a permission dialog is never taken for the app');
  assert.match(r.files.find((f) => /config\/.*\.properties$/.test(f.path)).content, /# run = one phone session for the whole run/);
});

test('framework upgrade replaces only framework Java files nobody changed, and records the new version', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-upg-'));
  try {
    const r = gen();
    F.writeFramework(dir, r);
    const marker = path.join(dir, '.mobile-agent', 'framework.json');
    const m = JSON.parse(fs.readFileSync(marker, 'utf8')); m.generatorVersion = 7; fs.writeFileSync(marker, JSON.stringify(m));
    // make the project look like v7: BaseTest + DriverManager as the agent wrote them then (manifest hash matches)
    const man = JSON.parse(fs.readFileSync(path.join(dir, '.mobile-agent', 'generated.json'), 'utf8'));
    const sha = (t) => require('crypto').createHash('sha1').update(t).digest('hex');
    const bt = r.files.find((f) => f.path.endsWith('core/BaseTest.java')).path;
    const dm = r.files.find((f) => f.path.endsWith('core/DriverManager.java')).path;
    const oldBt = '// old v7 BaseTest\n'; fs.writeFileSync(path.join(dir, bt), oldBt); man[bt] = sha(oldBt);
    fs.writeFileSync(path.join(dir, dm), '// a person changed this DriverManager\n');   // hash no longer matches: kept
    const cfg = r.files.find((f) => /config\/.*\.properties$/.test(f.path)).path;
    fs.writeFileSync(path.join(dir, cfg), 'app.session=method\n# my settings\n'); man[cfg] = sha('x');
    fs.writeFileSync(path.join(dir, '.mobile-agent', 'generated.json'), JSON.stringify(man));
    assert.equal(F.frameworkVersionOf(dir), 7);
    // a framework file someone changed blocks the whole upgrade (the files depend on each other): nothing is touched
    const blocked = F.upgradeFramework(dir, gen());
    assert.deepEqual([blocked.blocked, blocked.updated, blocked.kept], [true, [], [dm]]);
    assert.equal(fs.readFileSync(path.join(dir, bt), 'utf8'), oldBt);
    assert.equal(F.frameworkVersionOf(dir), 7);
    // untouched v7 files: replaced, and a framework file new in v8 (locators/Busy.java) is added
    const oldDm = '// old v7 DriverManager\n'; fs.writeFileSync(path.join(dir, dm), oldDm); man[dm] = sha(oldDm);
    const busy = r.files.find((f) => f.path.endsWith('locators/Busy.java')).path;
    fs.rmSync(path.join(dir, busy)); delete man[busy];
    fs.writeFileSync(path.join(dir, '.mobile-agent', 'generated.json'), JSON.stringify(man));
    const u = F.upgradeFramework(dir, gen());
    assert.deepEqual(u.updated.sort(), [bt, dm, busy].sort());
    assert.deepEqual(u.kept, []);
    assert.equal(fs.readFileSync(path.join(dir, bt), 'utf8'), file(r, 'core/BaseTest.java'));
    assert.equal(fs.readFileSync(path.join(dir, busy), 'utf8'), file(r, 'locators/Busy.java'));
    assert.equal(fs.readFileSync(path.join(dir, cfg), 'utf8'), 'app.session=method\n# my settings\n', 'settings are never touched');
    assert.equal(F.frameworkVersionOf(dir), 10);
    assert.deepEqual(F.upgradeFramework(dir, gen()).updated, [], 'nothing to do the second time');
    assert.equal(F.frameworkVersionOf(fs.mkdtempSync(path.join(os.tmpdir(), 'maa-none-'))), null, 'not agent-made');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an offline Maven run is retried online only when a library is missing, never after tests ran', () => {
  assert.equal(RUN.offlineMissing('[ERROR] Cannot access central (https://repo.maven.apache.org/maven2) in offline mode and the artifact io.appium:java-client:jar:9.3.0 has not been downloaded from it before.'), true);
  assert.equal(RUN.offlineMissing('[ERROR] Failed to execute goal ... offline mode\nTests run: 3, Failures: 1'), false);
  assert.equal(RUN.offlineMissing('[ERROR] Tests run: 1, Failures: 1\nBUILD FAILURE'), false);
  assert.equal(RUN.offlineMissing(''), false);
});

test('the agent keeps its LambdaTest tunnel between runs, for the same login only, and closes it when asked', () => {
  // panel.js needs a 'vscode' module: any property is a do-nothing stand-in (only the tunnel helpers are used here)
  const Module = require('module'); const orig = Module._load;
  const stub = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : stub), apply: () => stub, construct: () => stub });
  Module._load = function (req, ...rest) { return req === 'vscode' ? stub : orig.call(this, req, ...rest); };
  let P; try { P = require('../src/panel').Panel; } finally { Module._load = orig; }
  assert.ok(P && P.prototype.keepTunnel, 'Panel.keepTunnel exists');
  const self = Object.create(P.prototype);
  let killed = 0; const child = { exitCode: null, killed: false, kill() { killed++; this.exitCode = 0; } };
  self.keepTunnel('acme', { child, name: 'maa-acme-x1', user: 'u1' });
  assert.equal(self.keptTunnel('acme', 'u1').name, 'maa-acme-x1');
  assert.equal(self.keptTunnel('acme', 'other-user'), null, 'another login never reuses it (and it is closed)');
  assert.equal(killed, 1);
  const c2 = { exitCode: null, killed: false, kill() { killed++; this.exitCode = 0; } };
  self.keepTunnel('acme', { child: c2, name: 'maa-acme-x2', user: 'u1' });
  self.stopKeptTunnels();
  assert.equal(killed, 2);
  assert.equal(self.keptTunnel('acme', 'u1'), null);
});
