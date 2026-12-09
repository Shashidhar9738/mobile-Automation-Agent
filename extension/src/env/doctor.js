'use strict';
/**
 * Environment doctor (chunk C17). Checks everything needed to run Java + Appium tests and explains
 * each result in plain language with how to fix it. Read-only: it only runs "--version"-style commands.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';

/** Quote one argument for cmd.exe (used only for .cmd/.bat tools such as mvn.cmd, appium.cmd). */
function cmdQuote(a) {
  const s = String(a);
  if (/[\r\n%]/.test(s)) throw new Error(`Unsafe character in argument: ${s}`);
  return `"${s.replace(/"/g, '""')}"`;
}

/** Build the program + args to run a tool; .cmd/.bat on Windows go through cmd.exe with explicit quoting (no shell:true). */
function commandFor(cmd, args) {
  if (IS_WIN && /\.(cmd|bat)$/i.test(cmd)) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[cmd, ...args].map(cmdQuote).join(' ')}"`], verbatim: true };
  }
  return { file: cmd, args, verbatim: false };
}

function run(cmd, args, { timeout = 20000, env, cwd } = {}) {
  return new Promise((resolve) => {
    const c = commandFor(cmd, args);
    execFile(c.file, c.args, { timeout, cwd, windowsHide: true, windowsVerbatimArguments: c.verbatim, env: env || process.env, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({ ok: !err, code: err ? err.code : 0, out: `${stdout || ''}${stderr || ''}`.trim() }));
  });
}

/** Find an executable on PATH (plus optional extra dirs). Returns full path or null. */
function which(name, extraDirs = []) {
  const exts = IS_WIN ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase()) : [''];
  const dirs = [...extraDirs, ...(process.env.PATH || '').split(path.delimiter)].filter(Boolean);
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, IS_WIN && !path.extname(name) ? name + e : name);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
  }
  return null;
}

/** "version" from <dir>/package.json, or null. */
function pkgVersion(dir) {
  try { const v = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version; return /^\d+\.\d+\.\d+/.test(v || '') ? v : null; } catch { return null; }
}

function javaMajor(text) {
  const m = /version "(\d+)(?:\.(\d+))?/.exec(text) || /openjdk (\d+)/i.exec(text);
  if (!m) return null;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]);
}

/** Emulators defined on this computer, with the command line they were last started with (if recorded). */
function listAvds() {
  const dir = path.join(process.env.ANDROID_AVD_HOME || path.join(os.homedir(), '.android', 'avd'));
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.ini')).map((f) => f.slice(0, -4)); } catch { return []; }
  return names.map((name) => {
    let launch = null;
    try {
      // emu-launch-params.txt: working dir, emulator path, arg count, then emulator path + args one per line
      const lines = fs.readFileSync(path.join(dir, `${name}.avd`, 'emu-launch-params.txt'), 'utf8').split(/\r?\n/).filter((l) => l !== '');
      const exe = lines[1]; const n = Number(lines[2]);
      if (exe && Number.isInteger(n)) launch = { emulator: exe, args: lines.slice(4, 3 + n) };
    } catch { /* never started from the command line */ }
    let api = null;
    try { api = (/image\.sysdir\.1\s*=\s*system-images[\\/]android-(\d+)/.exec(fs.readFileSync(path.join(dir, `${name}.avd`, 'config.ini'), 'utf8')) || [])[1] || null; } catch { /* ignore */ }
    return { name, api, launch };
  });
}

function sdkRoot() {
  const cands = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    IS_WIN ? path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk') : path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk')];
  // an emulator that was started before tells us where its SDK is (<sdk>/emulator/emulator[.exe])
  for (const a of listAvds()) if (a.launch && a.launch.emulator) cands.push(path.dirname(path.dirname(a.launch.emulator)));
  return cands.find((p) => p && fs.existsSync(path.join(p, 'platform-tools'))) || cands.find((p) => p && fs.existsSync(p)) || null;
}

/** All Java installations we can find: PATH, JAVA_HOME, and the usual JDK folders. Best (newest) first. */
async function findJavas() {
  const bins = new Set();
  const onPath = which('java'); if (onPath) bins.add(onPath);
  const exe = IS_WIN ? 'java.exe' : 'java';
  if (process.env.JAVA_HOME) bins.add(path.join(process.env.JAVA_HOME, 'bin', exe));
  const roots = [path.join(os.homedir(), '.jdks'), IS_WIN ? 'C:\\Program Files\\Java' : '/usr/lib/jvm', IS_WIN ? 'C:\\Program Files\\Eclipse Adoptium' : '/Library/Java/JavaVirtualMachines',
    IS_WIN ? 'C:\\Program Files\\Microsoft' : null, IS_WIN ? 'C:\\Program Files\\Zulu' : null].filter(Boolean);
  for (const r of roots) {
    let entries = []; try { entries = fs.readdirSync(r); } catch { continue; }
    for (const e of entries) for (const sub of [['bin', exe], ['Contents', 'Home', 'bin', exe]]) { const p = path.join(r, e, ...sub); if (fs.existsSync(p)) bins.add(p); }
  }
  const out = [];
  for (const b of bins) { if (!fs.existsSync(b)) continue; const v = await run(b, ['-version']); const major = javaMajor(v.out); if (major) out.push({ bin: b, major }); }
  return out.sort((a, b) => b.major - a.major);
}

/**
 * @param opts.toolsDir  folder with tools downloaded by the agent (maven/, platform-tools/)
 * @param opts.appiumUrl Appium server address to probe
 * @returns {Promise<{checks: Array, devices: Array, ready: {android: boolean, ios: boolean}}>}
 */
async function diagnose(opts = {}) {
  const toolsDir = opts.toolsDir || path.join(os.homedir(), 'MobileAutomationAgent', 'tools');
  const appiumUrl = (opts.appiumUrl || 'http://127.0.0.1:4723').replace(/\/+$/, '');
  const checks = []; const add = (c) => { checks.push(c); return c; };

  // Java: use the newest JDK found anywhere usual (PATH, JAVA_HOME, ~/.jdks, Program Files...)
  const javas = await findJavas();
  const javaBin = javas.length ? javas[0].bin : null;
  const major = javas.length ? javas[0].major : null;
  add({ key: 'java', label: 'Java', what: 'The programming language the tests are written in. Needed to build and run them.',
    status: !major ? 'missing' : major >= 17 ? 'ok' : major >= 11 ? 'warn' : 'bad',
    found: major ? `Java ${major} (${javaBin})${javas.length > 1 ? ` — also found: ${javas.slice(1).map((j) => `Java ${j.major}`).join(', ')}` : ''}` : 'not found',
    fix: !major ? 'Install a Java Development Kit (JDK) 17 — for example "Eclipse Temurin 17" from adoptium.net — then restart VS Code.'
      : major < 11 ? `Java ${major} is too old. Install JDK 17 (adoptium.net).`
        : major < 17 ? `Java ${major} works for most projects, but the newest Appium libraries need Java 17. If your existing project uses Java ${major}, keep it.` : null,
    action: null });

  // Maven (PATH or agent-managed)
  // the agent's own download folder, or the standard one when another settings folder is used
  const managedMvn = findManagedMaven(toolsDir) || findManagedMaven(path.join(os.homedir(), 'MobileAutomationAgent', 'tools'));
  const mvnBin = which('mvn') || managedMvn;
  const mv = mvnBin ? await run(mvnBin, ['-v'], { env: javaEnv(javaBin) }) : null;
  const mvVer = mv && (/Apache Maven ([\d.]+)/.exec(mv.out) || [])[1];
  add({ key: 'maven', label: 'Maven', what: 'Downloads the libraries the tests need and runs them with one command.',
    status: mvVer ? 'ok' : 'missing', found: mvVer ? `Maven ${mvVer}${mvnBin === managedMvn ? ' (downloaded by this agent)' : ''}` : 'not found',
    fix: mvVer ? null : 'Press "Download Maven" — the agent downloads the official Apache Maven, checks its fingerprint, and keeps it in its own folder (nothing is installed system-wide).',
    action: mvVer ? null : 'downloadMaven', path: mvnBin || null });

  // Node.js (Appium needs it)
  const nodeBin = which('node'); const nv = nodeBin ? await run(nodeBin, ['-v']) : null;
  const nodeMajor = nv ? Number((/v(\d+)/.exec(nv.out) || [])[1]) : null;
  add({ key: 'node', label: 'Node.js', what: 'Appium (the phone-control tool) runs on Node.js.',
    status: !nodeMajor ? 'missing' : nodeMajor >= 20 ? 'ok' : 'warn', found: nodeMajor ? `Node ${nv.out}` : 'not found',
    fix: !nodeMajor ? 'Install Node.js LTS from nodejs.org, then restart VS Code.' : nodeMajor < 20 ? 'Appium 3+ needs Node 20 or newer. Update Node.js from nodejs.org.' : null, action: null });

  // Appium server + drivers
  // npm's global folder is added to PATH by the Node installer, but VS Code started before that install doesn't see it
  const appiumBin = which('appium', IS_WIN && process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : []);
  // read the version from Appium's own files first: "appium -v" can take 30s+ when it validates old drivers
  let appiumVer = appiumBin ? pkgVersion(path.join(path.dirname(appiumBin), 'node_modules', 'appium')) : null;
  let appiumSlow = false;
  if (appiumBin && !appiumVer) {
    const av = await run(appiumBin, ['-v'], { timeout: 90000 });
    appiumVer = (/^(\d+\.\d+\.\d+)/m.exec(av.out) || [])[1] || null;
    appiumSlow = !av.ok && !appiumVer;
  }
  add({ key: 'appium', label: 'Appium', what: 'The free tool that controls the phone or emulator for the tests.',
    status: appiumVer ? 'ok' : appiumBin ? 'warn' : 'missing', found: appiumVer ? `Appium ${appiumVer}` : appiumBin ? `found at ${appiumBin}, but it did not answer` : 'not found',
    fix: appiumVer ? null : appiumBin ? `Appium is installed but "appium -v" did not reply${appiumSlow ? ' in time' : ''}. Run "appium -v" in a terminal to see why, then press "Check again".`
      : nodeMajor ? 'Press "Install Appium" — it runs "npm install -g appium" in a VS Code terminal so you can watch it. If you just installed it, press "Check again".' : 'Install Node.js first (see above).',
    action: appiumVer || appiumBin || !nodeMajor ? null : 'installAppium' });
  let drivers = [];
  if (appiumVer) {
    // drivers live in APPIUM_HOME (default ~/.appium) as npm packages: reading them is instant
    const nm = path.join(process.env.APPIUM_HOME || path.join(os.homedir(), '.appium'), 'node_modules');
    for (const [name, pkg] of [['uiautomator2', 'appium-uiautomator2-driver'], ['xcuitest', 'appium-xcuitest-driver']]) {
      const v = pkgVersion(path.join(nm, pkg)); if (v) drivers.push({ name, version: v });
    }
    if (!drivers.length) {
      const dl = await run(appiumBin, ['driver', 'list', '--installed', '--json'], { timeout: 90000 });
      try { const j = JSON.parse(dl.out.slice(dl.out.indexOf('{'))); drivers = Object.entries(j).map(([name, d]) => ({ name, version: d.version })); } catch { /* older appium */ }
    }
  }
  const ua2 = drivers.find((d) => d.name === 'uiautomator2'); const xcui = drivers.find((d) => d.name === 'xcuitest');
  add({ key: 'uiautomator2', label: 'Android driver (UiAutomator2)', what: 'The Appium add-on that controls Android phones.',
    status: ua2 ? 'ok' : appiumVer ? 'missing' : 'skipped', found: ua2 ? `uiautomator2 ${ua2.version}` : appiumVer ? 'not installed' : 'needs Appium first',
    fix: ua2 || !appiumVer ? null : 'Press "Install Android driver" (runs "appium driver install uiautomator2").', action: ua2 || !appiumVer ? null : 'installUia2' });

  // Android SDK / adb
  const sdk = sdkRoot(); const managedPt = path.join(toolsDir, 'platform-tools');
  const adbBin = which('adb', [sdk && path.join(sdk, 'platform-tools'), fs.existsSync(managedPt) ? managedPt : null].filter(Boolean));
  const adbv = adbBin ? await run(adbBin, ['version']) : null;
  add({ key: 'adb', label: 'Android tools (adb)', what: 'Lets the computer talk to an Android phone or emulator.',
    status: adbv && adbv.ok ? 'ok' : 'missing', found: adbv && adbv.ok ? `${(/Android Debug Bridge version ([\d.]+)/.exec(adbv.out) || [])[1] || 'adb'} (${adbBin})` : 'not found',
    fix: adbv && adbv.ok ? null : 'Press "Download Android tools" — downloads Google\'s official platform-tools (adb) into the agent\'s folder. For emulators you also need Android Studio.',
    action: adbv && adbv.ok ? null : 'downloadPlatformTools', path: adbBin || null });
  add({ key: 'androidHome', label: 'ANDROID_HOME setting', what: 'Tells Appium where the Android tools are.',
    status: process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ? 'ok' : (sdk || adbBin) ? 'warn' : 'missing',
    found: process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || (sdk ? `not set (SDK found at ${sdk})` : 'not set'),
    fix: process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ? null : 'The agent sets this automatically when it starts Appium for you. Only needed by hand if you start Appium yourself.', action: null });

  // devices
  const devices = [];
  if (adbBin) {
    const d = await run(adbBin, ['devices', '-l']);
    for (const line of d.out.split(/\r?\n/).slice(1)) {
      const m = /^(\S+)\s+(device|unauthorized|offline)\b(.*)$/.exec(line.trim()); if (!m) continue;
      devices.push({ platform: 'android', id: m[1], state: m[2], emulator: /^emulator-/.test(m[1]), model: (/model:(\S+)/.exec(m[3]) || [])[1] || '' });
    }
  }
  const emuBin = sdk ? which('emulator', [path.join(sdk, 'emulator')]) : null;
  const avdInfo = listAvds();
  const avds = avdInfo.map((a) => a.name);
  const ready = devices.filter((x) => x.state === 'device');
  add({ key: 'device', label: 'Phone or emulator', what: 'A real Android phone (USB, with "USB debugging" on) or an emulator that the tests run on.',
    status: ready.length ? 'ok' : devices.length ? 'warn' : 'missing',
    found: ready.length ? ready.map((x) => `${x.model || x.id}${x.emulator ? ' (emulator)' : ''}`).join(', ') : devices.length ? devices.map((x) => `${x.id}: ${x.state}`).join(', ') : avds.length ? `none running (emulators available: ${avds.join(', ')})` : 'none',
    fix: ready.length ? null : devices.some((x) => x.state === 'unauthorized') ? 'Unlock the phone and tap "Allow" on the "Allow USB debugging?" message.'
      : 'Connect an Android phone with a USB cable and turn on "USB debugging" (Settings → About phone → tap "Build number" 7 times → Developer options → USB debugging). Or start an emulator from Android Studio.',
    action: ready.length || !avdInfo.length || !emuBin ? null : 'startEmulator', avds, avdInfo, emulator: emuBin });

  // iOS
  add({ key: 'ios', label: 'iPhone testing', what: 'Running tests on iPhones/simulators (XCUITest driver).',
    status: process.platform === 'darwin' ? (xcui ? 'ok' : 'missing') : 'unavailable',
    found: process.platform === 'darwin' ? (xcui ? `xcuitest ${xcui.version}` : 'xcuitest driver not installed') : 'needs a Mac',
    fix: process.platform === 'darwin' ? (xcui ? null : 'Run "appium driver install xcuitest" and install Xcode.') : 'Apple only allows iPhone automation from a Mac (local or cloud). Android works on this computer.',
    action: null });

  // Appium server running?
  let server = null;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 3000);
    const r = await fetch(`${appiumUrl}/status`, { signal: ctl.signal }); clearTimeout(t);
    const j = await r.json(); server = (j.value && j.value.build && j.value.build.version) || 'running';
  } catch { server = null; }
  add({ key: 'appiumServer', label: 'Appium server running', what: `Appium must be running (at ${appiumUrl}) while tests run.`,
    status: server ? 'ok' : appiumVer ? 'warn' : 'skipped', found: server ? `running (${server})` : 'not running',
    fix: server ? null : appiumVer ? 'Press "Start Appium" — it starts in a VS Code terminal. Keep that terminal open while testing.' : null,
    action: server || !appiumVer ? null : 'startAppium' });

  const st = (k) => (checks.find((c) => c.key === k) || {}).status;
  return {
    checkedAt: new Date().toISOString(), checks, devices, avds, avdInfo: listAvds(),
    paths: { java: javaBin, maven: mvnBin, adb: adbBin, appium: appiumBin, sdk },
    ready: {
      build: ['ok', 'warn'].includes(st('java')) && st('maven') === 'ok',
      android: ['ok', 'warn'].includes(st('java')) && st('maven') === 'ok' && st('appium') === 'ok' && st('uiautomator2') === 'ok' && st('adb') === 'ok' && st('device') === 'ok',
      ios: st('ios') === 'ok',
    },
  };
}

function findManagedMaven(toolsDir) {
  const d = path.join(toolsDir, 'maven');
  if (!fs.existsSync(d)) return null;
  for (const e of fs.readdirSync(d)) {
    const bin = path.join(d, e, 'bin', IS_WIN ? 'mvn.cmd' : 'mvn');
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

/**
 * Environment for child processes that need Java: JAVA_HOME (and PATH) point to the JDK the agent chose (javaBin),
 * even when JAVA_HOME is already set. An older JAVA_HOME (Java 11 while the agent chose Java 21) made Maven fail with
 * "release version 21 not supported". Without javaBin the environment is left as it is.
 */
function javaEnv(javaBin, base = process.env) {
  const env = { ...base };
  if (!javaBin) return env;
  let real = javaBin; try { real = fs.realpathSync(javaBin); } catch { /* keep */ }
  const home = path.dirname(path.dirname(real));
  if (!fs.existsSync(path.join(home, 'bin'))) return env;
  env.JAVA_HOME = home;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = [path.join(home, 'bin'), env[key]].filter(Boolean).join(path.delimiter);
  return env;
}

/**
 * The DNS server this computer really uses (the one `nslookup` reports). Emulators started without -dns-server copy the
 * DNS list once at start and break when VPN adapters change, so the agent passes this one explicitly.
 */
async function hostDnsServer() {
  try {
    const r = await run('nslookup', ['localhost'], { timeout: 8000 });
    const m = /Address:\s*((?:\d{1,3}\.){3}\d{1,3})/.exec(r.out || '');
    return m && !/^127\./.test(m[1]) ? m[1] : null;
  } catch { return null; }
}

/** Emulator arguments with the computer's DNS server added (unless -dns-server is already given). */
function withDnsServer(args, dns) {
  return !dns || args.includes('-dns-server') ? args : [...args, '-dns-server', dns];
}

module.exports = { listAvds, findJavas, diagnose, which, javaMajor, run, commandFor, cmdQuote, findManagedMaven, javaEnv, sdkRoot, hostDnsServer, withDnsServer };
