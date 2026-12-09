'use strict';
/**
 * Put an app build on a phone or emulator for the Screen analyzer (D49): read which app the APK is (package, version)
 * from its own manifest, install it with adb (keeping the app's data, granting its permissions), then open it.
 * The client's builds are kept in <client folder>/apps, so they are listed without searching the computer.
 */
const fs = require('fs');
const path = require('path');
const { openBuild } = require('../forge/locatorFinder');
const { readAxml, readResources } = require('../forge/nativeLayouts');

/** { package, versionName, versionCode } of an APK, from its AndroidManifest.xml. */
function apkInfo(file) {
  if (!/\.apk$/i.test(file)) throw new Error('Only Android app builds (.apk) can be installed on an Android phone or emulator.');
  const z = openBuild(file);
  if (!z.has('AndroidManifest.xml')) throw new Error(`${path.basename(file)} has no AndroidManifest.xml, so it is not an Android app build.`);
  const resources = readResources(z.has('resources.arsc') ? z.read('resources.arsc') : null);
  const m = readAxml(z.read('AndroidManifest.xml'), resources);
  const top = (m[0] && m[0].attrs) || {};
  if (!top.package) throw new Error(`The app name (package) could not be read from ${path.basename(file)}.`);
  return { package: top.package, versionName: top.versionName || '', versionCode: top.versionCode || null };
}

/** APK files in the client's apps folder, newest first. */
function listApps(dir) {
  let names = []; try { names = fs.readdirSync(dir).filter((n) => /\.apk$/i.test(n)); } catch { return []; }
  return names.map((n) => { const st = fs.statSync(path.join(dir, n)); return { file: path.join(dir, n), name: n, sizeMb: Math.round(st.size / 1048576), at: st.mtime.toISOString() }; })
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** adb's install failures in plain words. */
const INSTALL_ERRORS = [
  [/INSTALL_FAILED_VERSION_DOWNGRADE/, 'The device already has a NEWER version of this app. Uninstall the app on the device first (or use the newer build).'],
  [/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i, 'The device has this app signed by someone else (for example a store or another build type). Uninstall the app on the device first, then install again.'],
  [/INSTALL_FAILED_NO_MATCHING_ABIS/, 'This build is not made for this device\'s processor (common with emulators). Ask for a build that includes x86_64, or use a real phone.'],
  [/INSTALL_FAILED_INSUFFICIENT_STORAGE|not enough space/i, 'The device has no space left. Remove other apps or wipe the emulator\'s data, then try again.'],
  [/INSTALL_FAILED_OLDER_SDK/, 'This build needs a newer Android version than the device has. Use a newer emulator or phone.'],
  [/INSTALL_PARSE_FAILED|INSTALL_FAILED_INVALID_APK/, 'The file is damaged or not a complete APK. Copy it again.'],
  [/device (offline|unauthorized)|no devices/i, 'The device is not ready: unlock the phone and allow USB debugging, or wait until the emulator has started.'],
];

/**
 * @param run  doctor.run
 * @returns {{ package, versionName, installed: true, opened: boolean }}
 */
async function installApk({ adb, device, file, run }) {
  if (!adb) throw new Error('Android tools (adb) were not found. Open "Computer setup" to get them.');
  if (!device) throw new Error('No phone or emulator is connected. Start an emulator or connect a phone (see Computer setup).');
  if (!fs.existsSync(file)) throw new Error(`The file is not there any more: ${file}`);
  const info = apkInfo(file);
  const r = await run(adb, ['-s', device, 'install', '-r', '-g', file], { timeout: 900000 });
  if (!r.ok || !/Success/.test(r.out)) {
    const known = INSTALL_ERRORS.find(([re]) => re.test(r.out));
    throw new Error(`The app could not be installed on ${device}. ${known ? known[1] : `adb said: ${r.out.trim().split(/\r?\n/).slice(-2).join(' ')}`}`);
  }
  const o = await run(adb, ['-s', device, 'shell', 'monkey', '-p', info.package, '-c', 'android.intent.category.LAUNCHER', '1'], { timeout: 60000 });
  return { ...info, installed: true, opened: o.ok && !/No activities found|monkey aborted/i.test(o.out) };
}

module.exports = { apkInfo, listApps, installApk, INSTALL_ERRORS };
