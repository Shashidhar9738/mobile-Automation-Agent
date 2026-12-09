'use strict';
/**
 * ZIP upload support for "Upload existing automation framework" (chunk C04).
 * Uses the operating system's own unzip tool, so no extra library is shipped:
 *   Windows: %SystemRoot%\System32\tar.exe (bsdtar, ships with Windows 10+), fallback PowerShell Expand-Archive
 *   macOS: bsdtar (`tar`); Linux: `unzip`, fallback `bsdtar`
 * bsdtar refuses absolute paths and ".." entries by default; we additionally verify every extracted
 * path stays inside the destination.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.message = `${err.message}\n${stderr || ''}`.trim(); reject(err); } else resolve(stdout);
    });
  });
}

async function extractZip(zipPath, destDir) {
  if (!fs.existsSync(zipPath)) throw new Error(`File not found: ${zipPath}`);
  const head = Buffer.alloc(4); const fd = fs.openSync(zipPath, 'r'); fs.readSync(fd, head, 0, 4, 0); fs.closeSync(fd);
  if (head.toString('hex') !== '504b0304') throw new Error('This file is not a ZIP archive. Please choose a .zip file of your automation project.');
  fs.mkdirSync(destDir, { recursive: true });
  const attempts = [];
  if (process.platform === 'win32') {
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(sysTar)) attempts.push([sysTar, ['-xf', zipPath, '-C', destDir]]);
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;          // PowerShell single-quoted literal
    attempts.push(['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath ${q(zipPath)} -DestinationPath ${q(destDir)} -Force`]]);
  } else if (process.platform === 'darwin') {
    attempts.push(['tar', ['-xf', zipPath, '-C', destDir]]);
  } else {
    attempts.push(['unzip', ['-q', '-o', zipPath, '-d', destDir]], ['bsdtar', ['-xf', zipPath, '-C', destDir]]);
  }
  let lastErr;
  for (const [cmd, args] of attempts) {
    try { await run(cmd, args); lastErr = null; break; } catch (e) { lastErr = e; }
  }
  if (lastErr) throw new Error(`Could not unzip the file: ${lastErr.message}`);
  assertInside(destDir);
  return projectRoot(destDir);
}

/** Every extracted entry must resolve inside destDir (defence against "zip slip"). */
function assertInside(destDir) {
  const base = fs.realpathSync(destDir); const stack = [base];
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name); const real = fs.realpathSync(p);
      if (real !== base && !real.startsWith(base + path.sep)) throw new Error(`Unsafe path in ZIP: ${e.name}`);
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(p);
    }
  }
}

/** If the ZIP wraps everything in one top folder (common), return that folder. */
function projectRoot(dir) {
  let cur = dir;
  for (let i = 0; i < 3; i++) {
    const entries = fs.readdirSync(cur, { withFileTypes: true }).filter((e) => !/^(__MACOSX|\.DS_Store)$/.test(e.name));
    if (entries.length === 1 && entries[0].isDirectory()) cur = path.join(cur, entries[0].name); else break;
  }
  return cur;
}

module.exports = { extractZip, projectRoot };
