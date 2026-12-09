'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { extractZip } = require('../src/core/archive');
const { scanFramework } = require('../src/core/frameworkScanner');

function makeZip(srcParent, folderName, zipPath) {
  if (process.platform === 'win32') {
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tar, ['-a', '-c', '-f', zipPath, '-C', srcParent, folderName]);
  } else {
    execFileSync('zip', ['-qr', zipPath, folderName], { cwd: srcParent });
  }
}

test('ZIP upload: extracts, finds the project root inside the wrapper folder, and scans', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-zip-'));
  const zip = path.join(tmp, 'acme.zip');
  makeZip(path.join(__dirname, 'fixtures'), 'acme-framework', zip);
  const root = await extractZip(zip, path.join(tmp, 'out'));
  assert.equal(path.basename(root), 'acme-framework');
  assert.ok(fs.existsSync(path.join(root, 'pom.xml')));
  assert.equal(scanFramework(root).assessment.scenario, 'A');
});

test('non-ZIP file is rejected with a plain message', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-zip-'));
  const f = path.join(tmp, 'not.zip'); fs.writeFileSync(f, 'hello');
  await assert.rejects(extractZip(f, path.join(tmp, 'out')), /not a ZIP archive/);
});
