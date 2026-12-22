'use strict';
/**
 * 0.10.26: one place to see and edit every value in the project's test data file(s) (testdata.properties).
 * The file is edited in place: comments, blank lines and the order of keys stay as they are; only the values that
 * changed are rewritten, new keys are added at the end and removed keys are taken out.
 */
const fs = require('fs');
const path = require('path');

const SKIP = new Set(['.git', 'target', 'build', 'node_modules', 'out', '.idea', '.gradle', 'allure-results', 'test-output', '.mobile-agent']);
const SECRET_KEY = /(^|[._])(pin|m-?pin|secret|password|passcode|otp)([._]|$)/i;

/** Every test data .properties file of the project: the framework's own first, then any under a testdata folder. */
function findDataFiles(root, preferred) {
  const out = [];
  const add = (rel) => { rel = rel.replace(/\\/g, '/'); if (!out.includes(rel) && fs.existsSync(path.join(root, rel))) out.push(rel); };
  if (preferred) add(preferred);
  add('src/test/resources/testdata/testdata.properties');
  const stack = [path.join(root, 'src')]; let n = 0;
  while (stack.length && n < 5000) {
    const d = stack.pop(); let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of es) {
      const p = path.join(d, e.name); n++;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) stack.push(p); continue; }
      if (/\.properties$/i.test(e.name) && (/test[-_]?data/i.test(e.name) || /[\\/]test[-_]?data[\\/]/i.test(p))) add(path.relative(root, p));
    }
  }
  return out;
}

const unKey = (s) => s.replace(/\\(.)/g, '$1');
const unVal = (s) => s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (m, c) => (c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c));
const propKey = (s) => String(s).replace(/([=:#!\\\s])/g, '\\$1');
const propVal = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/^\s/, '\\ ');
const LINE = /^(\s*)((?:\\.|[^=:\s\\])+)(\s*[=:]\s*|\s+)(.*)$/;

/** Read one file: [{ key, value, line, secret, group }] (continuation lines are joined). */
function readDataFile(file) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = text.split(/\r?\n/); const entries = [];
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i]; const start = i;
    if (/^\s*([#!]|$)/.test(l)) continue;
    while (/(^|[^\\])(\\\\)*\\$/.test(l) && i + 1 < lines.length) { l = l.slice(0, -1) + lines[++i].replace(/^\s+/, ''); }
    const m = LINE.exec(l); if (!m) continue;
    const key = unKey(m[2]);
    entries.push({ key, value: unVal(m[4]), line: start + 1, secret: SECRET_KEY.test(key), group: key.includes('.') ? key.split('.')[0] : key.includes('_') && /\d/.test(key.split('_').slice(0, 2).join('_')) ? key.split('_').slice(0, 2).join('_') : '' });
  }
  return entries;
}

/**
 * Write changes: { set: {key: value}, remove: [key] }. Keys not in the file are added at the end.
 * @returns { changed, added, updated, removed }
 */
function writeDataFile(file, { set = {}, remove = [] } = {}) {
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const eol = /\r\n/.test(before) ? '\r\n' : '\n';
  const lines = before ? before.split(/\r?\n/) : [];
  const drop = new Set(remove); const pending = new Map(Object.entries(set)); const updated = []; const removed = [];
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i]; let j = i;
    if (/^\s*([#!]|$)/.test(l)) { out.push(l); continue; }
    while (/(^|[^\\])(\\\\)*\\$/.test(l) && j + 1 < lines.length) { l = l.slice(0, -1) + lines[++j].replace(/^\s+/, ''); }
    const m = LINE.exec(l);
    if (!m) { out.push(...lines.slice(i, j + 1)); i = j; continue; }
    const key = unKey(m[2]);
    if (drop.has(key)) { removed.push(key); i = j; continue; }
    if (pending.has(key)) {
      const v = String(pending.get(key)); pending.delete(key);
      if (unVal(m[4]) !== v) { out.push(`${m[1]}${m[2]}${/[=:]/.test(m[3]) ? m[3] : '='}${propVal(v)}`); updated.push(key); i = j; continue; }
    }
    out.push(...lines.slice(i, j + 1)); i = j;
  }
  const added = [];
  if (pending.size) {
    while (out.length && out[out.length - 1] === '') out.pop();
    for (const [k, v] of pending) { if (!String(k).trim()) continue; out.push(`${propKey(String(k).trim())}=${propVal(v)}`); added.push(k); }
    out.push('');
  }
  const text = out.join(eol);
  const changed = text !== before;
  if (changed) {
    if (before && !fs.existsSync(`${file}.agent-backup`)) fs.writeFileSync(`${file}.agent-backup`, before);   // one-time copy of the original
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
  }
  return { changed, added, updated, removed };
}

module.exports = { findDataFiles, readDataFile, writeDataFile, SECRET_KEY };
