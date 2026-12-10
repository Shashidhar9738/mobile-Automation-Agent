'use strict';
/**
 * 0.10.16 (D87): make the app open faster on a local emulator/phone. Everything here is best effort: a step that fails
 * is reported in the result and the run goes on.
 *  - emulator start: quick boot (resume from the saved state in a few seconds) instead of a full cold boot
 *  - device: system animations off (screen changes are instant; Appium waits less)
 *  - app: compiled ahead of time once per installed version (not possible for debuggable builds - Android refuses)
 *  - computer: too little free memory makes everything slow - said plainly, with what to close
 */
const os = require('os');

const ANIMATIONS = ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'];

/** Emulator options for a fast start. An emulator with a writable system image keeps its options (it cannot use quick boot). */
function fastEmulatorArgs(args) {
  const a = [...(args || [])];
  if (a.includes('-writable-system')) return a;
  const out = a.filter((x) => x !== '-no-snapshot' && x !== '-no-snapshot-load');
  if (!out.includes('-no-boot-anim')) out.push('-no-boot-anim');
  return out;
}

/** Free memory of this computer and whether it is too little for an emulator plus the tools. */
function hostMemory() {
  const freeGb = os.freemem() / 1024 ** 3; const totalGb = os.totalmem() / 1024 ** 3;
  return { freeGb: Math.round(freeGb * 10) / 10, totalGb: Math.round(totalGb), low: freeGb < 2 };
}

function lowMemoryText(m) {
  return `This computer has only ${m.freeGb} GB of free memory (of ${m.totalGb} GB): the emulator and the app become slow. Close programs you do not need (browser tabs, Teams, other VS Code windows) before running.`;
}

/** What the app's compiled state is: { debuggable, compiled, updated } from `dumpsys package`. */
function parsePackageDump(text) {
  const t = String(text || '');
  const flags = (/pkgFlags=\[([^\]]*)\]/.exec(t) || [])[1] || '';
  const status = (/\[status=([\w-]+)\]/.exec(t) || [])[1] || '';
  return { installed: /Package \[/.test(t) || !!status, debuggable: /\bDEBUGGABLE\b/.test(flags), status, compiled: /^(speed|speed-profile|everything)$/.test(status), updated: (/lastUpdateTime=([^\r\n]+)/.exec(t) || [])[1] || '' };
}

/**
 * Tune a connected device. run(cmd,args,opts) is doctor.run. memo: an object kept by the caller (compiled app versions).
 * Returns { steps: [text], warnings: [text], skipDeviceInit } - skipDeviceInit: Appium's helper app is already there,
 * so the test session can skip setting the device up again (saves several seconds per test).
 */
async function tuneDevice(run, adb, id, { appPackage, memo = {} } = {}) {
  const steps = []; const warnings = [];
  const sh = (...a) => run(adb, ['-s', id, 'shell', ...a], { timeout: 20000 });
  try {
    const now = await Promise.all(ANIMATIONS.map((k) => sh('settings', 'get', 'global', k)));
    const on = ANIMATIONS.filter((k, i) => !(now[i].ok && /^0(\.0)?$/.test(now[i].out.trim())));
    if (on.length) { for (const k of on) await sh('settings', 'put', 'global', k, '0'); steps.push('animations turned off'); }
  } catch { warnings.push('Could not turn off the animations.'); }
  let skipDeviceInit = false;
  try { const r = await sh('pm', 'path', 'io.appium.settings'); skipDeviceInit = r.ok && /package:/.test(r.out); } catch { /* keep Appium's own setup */ }
  if (appPackage && /^[\w.]+$/.test(appPackage)) {
    try {
      const p = parsePackageDump((await sh('dumpsys', 'package', appPackage)).out);
      const k = `${id}|${appPackage}|${p.updated}`;
      if (p.status && !p.debuggable && !p.compiled && !memo[k]) {
        const r = await run(adb, ['-s', id, 'shell', 'cmd', 'package', 'compile', '-m', 'speed', '-f', appPackage], { timeout: 180000 });
        if (r.ok) { memo[k] = true; steps.push('app compiled for a faster start'); }
      } else if (p.compiled) memo[k] = true;
    } catch { /* the app is not installed or the device is busy: nothing to do */ }
  }
  return { steps, warnings, skipDeviceInit };
}

module.exports = { fastEmulatorArgs, hostMemory, lowMemoryText, parsePackageDump, tuneDevice, ANIMATIONS };
