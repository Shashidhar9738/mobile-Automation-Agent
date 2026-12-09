'use strict';
/**
 * Verified tool downloads into the agent's own folder (chunk C17). Nothing is installed system-wide.
 *  - Apache Maven: checked against the SHA-512 published by Apache.
 *  - Android platform-tools (adb): checked against the SHA-1 in Google's own repository index.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { extractZip } = require('../core/archive');
const { downloadFile, httpFetch } = require('../core/http');

const MAVEN_VERSION = '3.9.9';
const MAVEN_BASE = `https://archive.apache.org/dist/maven/maven-3/${MAVEN_VERSION}/binaries/apache-maven-${MAVEN_VERSION}-bin.zip`;
const ANDROID_REPO = 'https://dl.google.com/android/repository/repository2-3.xml';
const ANDROID_BASE = 'https://dl.google.com/android/repository/';

async function download(url, { fetchImpl = null, onProgress } = {}) {
  // office networks: trust the Windows certificates and fall back to Windows' own downloader (not Node's fetch)
  if (!fetchImpl) return downloadFile(url, { onProgress });
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body || !res.body.getReader) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader(); const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    chunks.push(Buffer.from(value)); got += value.length;
    if (onProgress && total) onProgress(Math.round((got / total) * 100));
  }
  return Buffer.concat(chunks);
}

/** Small text files (checksums, the Android repository list): Windows certificates, then Windows' downloader. */
const textGet = async (url) => { try { return await httpFetch(url, { timeoutMs: 60000 }); } catch { const b = await downloadFile(url); return { ok: true, status: 200, text: async () => b.toString('utf8') }; } };

const sha = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');

async function installZip(buf, destDir) {
  const tmpZip = `${destDir}.download.zip`;
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.writeFileSync(tmpZip, buf);
  try { return await extractZip(tmpZip, destDir); } finally { fs.rmSync(tmpZip, { force: true }); }
}

/** @returns path to mvn / mvn.cmd */
async function downloadMaven(toolsDir, opts = {}) {
  const expected = (await (await (opts.fetchImpl || textGet)(`${MAVEN_BASE}.sha512`)).text()).trim().split(/\s+/)[0].toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(expected)) throw new Error('Could not read the official Maven fingerprint from apache.org.');
  const buf = await download(MAVEN_BASE, opts);
  if (sha('sha512', buf) !== expected) throw new Error('The downloaded Maven file did not match its official fingerprint, so it was not used. Please try again.');
  const root = await installZip(buf, path.join(toolsDir, 'maven', `apache-maven-${MAVEN_VERSION}-tmp`));
  const final = path.join(toolsDir, 'maven', `apache-maven-${MAVEN_VERSION}`);
  if (fs.existsSync(final)) fs.rmSync(final, { recursive: true, force: true });
  fs.renameSync(root, final);
  fs.rmSync(path.join(toolsDir, 'maven', `apache-maven-${MAVEN_VERSION}-tmp`), { recursive: true, force: true });
  return path.join(final, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn');
}

/** Find the platform-tools archive for this OS in Google's repository index. */
function parsePlatformTools(xml, hostOs) {
  const pkg = /<remotePackage path="platform-tools">([\s\S]*?)<\/remotePackage>/.exec(xml);
  if (!pkg) throw new Error('Google\'s Android repository index has no platform-tools entry.');
  for (const a of pkg[1].matchAll(/<archive>([\s\S]*?)<\/archive>/g)) {
    const os = (/<host-os>([^<]+)<\/host-os>/.exec(a[1]) || [])[1];
    if (os !== hostOs) continue;
    const url = (/<url>([^<]+)<\/url>/.exec(a[1]) || [])[1];
    const checksum = (/<checksum(?: type="sha1")?>([0-9a-f]{40})<\/checksum>/.exec(a[1]) || [])[1];
    const size = Number((/<size>(\d+)<\/size>/.exec(a[1]) || [])[1]);
    const rev = /<major>(\d+)<\/major>\s*<minor>(\d+)<\/minor>\s*<micro>(\d+)<\/micro>/.exec(pkg[1]);
    if (url && checksum) return { url: ANDROID_BASE + url, sha1: checksum, size, version: rev ? `${rev[1]}.${rev[2]}.${rev[3]}` : '' };
  }
  throw new Error(`No platform-tools download for ${hostOs}.`);
}

/** @returns path to adb */
async function downloadPlatformTools(toolsDir, opts = {}) {
  const hostOs = { win32: 'windows', darwin: 'macosx', linux: 'linux' }[process.platform];
  const xml = await (await (opts.fetchImpl || textGet)(ANDROID_REPO)).text();
  const info = parsePlatformTools(xml, hostOs);
  const buf = await download(info.url, opts);
  if (sha('sha1', buf) !== info.sha1) throw new Error('The downloaded Android tools did not match Google\'s fingerprint, so they were not used. Please try again.');
  const tmp = path.join(toolsDir, 'platform-tools-tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  const root = await installZip(buf, tmp);                 // zip contains a "platform-tools" folder
  const final = path.join(toolsDir, 'platform-tools');
  fs.rmSync(final, { recursive: true, force: true });
  fs.renameSync(root, final);
  fs.rmSync(tmp, { recursive: true, force: true });
  return path.join(final, process.platform === 'win32' ? 'adb.exe' : 'adb');
}

module.exports = { downloadMaven, downloadPlatformTools, parsePlatformTools, MAVEN_VERSION };
