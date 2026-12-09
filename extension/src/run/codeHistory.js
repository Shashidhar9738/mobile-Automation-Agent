'use strict';
/**
 * Code history per run (D66): every run keeps which version of each project file it ran with (runs/<id>/code.json,
 * contents stored once in runs/blobs/<sha>). When a test fails, the agent finds the last run where the same test
 * passed and lists the files changed since then — the "previous code" next to the healing dumps ("previous screen").
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { projectFiles } = require('../review/workSession');

const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

function blobsDir(clientDir) { return path.join(clientDir, 'runs', 'blobs'); }

/** Save the project's text files of src/ + pom.xml for a run. Returns the number of files. */
function snapshot(clientDir, runDir, root) {
  const files = projectFiles(root); const manifest = {};
  const bd = blobsDir(clientDir); fs.mkdirSync(bd, { recursive: true });
  for (const [rel, abs] of Object.entries(files)) {
    if (!/^src\//.test(rel) && rel !== 'pom.xml') continue;
    const buf = fs.readFileSync(abs); const h = sha(buf);
    const to = path.join(bd, h); if (!fs.existsSync(to)) fs.writeFileSync(to, buf);
    manifest[rel] = h;
  }
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'code.json'), JSON.stringify(manifest));
  return Object.keys(manifest).length;
}

function manifestOf(runDir) { try { return JSON.parse(fs.readFileSync(path.join(runDir, 'code.json'), 'utf8')); } catch { return null; } }

function blob(clientDir, h) { try { return fs.readFileSync(path.join(blobsDir(clientDir), h), 'utf8'); } catch { return null; } }

/** The newest run before `run` in which the test (className#method) passed and whose code was kept. */
function lastPass(runs, run, test, hasCode) {
  return runs.filter((r) => r.id !== run.id && String(r.startedAt) < String(run.startedAt) && hasCode(r.id))
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
    .find((r) => (r.tests || []).some((t) => `${t.className}#${t.method}` === test && t.status === 'PASS')) || null;
}

/** [{ path, status }] files that differ between two manifests. */
function changedFiles(a, b) {
  const out = [];
  for (const [p, h] of Object.entries(b)) if (!a[p]) out.push({ path: p, status: 'added' }); else if (a[p] !== h) out.push({ path: p, status: 'modified' });
  for (const p of Object.keys(a)) if (!b[p]) out.push({ path: p, status: 'deleted' });
  return out.sort((x, y) => (/Test\.java$|Page|Feature/.test(y.path) - /Test\.java$|Page|Feature/.test(x.path)) || x.path.localeCompare(y.path));
}

module.exports = { snapshot, manifestOf, blob, lastPass, changedFiles };
