'use strict';
/**
 * Review sessions (D65): before the agent, Copilot or a fix changes a client's project, the project's text files are
 * copied to <clientDir>/reviews/<id>/before/. Afterwards the Reviewer compares, and a person accepts, corrects or
 * undoes each file. Nothing here uses Git (team projects have uncommitted work that must never be touched).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SKIP_DIRS = /^(\.git|\.mobile-agent|node_modules|target|build|out|bin|\.idea|\.vscode|\.gradle|test-output|allure-results|allure-report|reports?|logs?|\.lambdatest|doctor-backups)$/i;
const TEXT = /\.(java|kt|properties|xml|json|feature|ya?ml|csv|md|txt|gradle)$/i;
const MAX_FILE = 1024 * 1024;
const MAX_FILES = 6000;
const KEEP = 30;   // newest sessions kept

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');

/** { rel: absolutePath } of the project's text files (skip build output, Git, agent backups). */
function projectFiles(root) {
  const out = {};
  const walk = (dir, depth) => {
    if (depth > 14 || Object.keys(out).length >= MAX_FILES) return;
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) walk(p, depth + 1); continue; }
      if (!TEXT.test(e.name) || /\.agent-(backup|new)$/.test(e.name)) continue;
      try { if (fs.statSync(p).size > MAX_FILE) continue; } catch { continue; }
      out[path.relative(root, p).split(path.sep).join('/')] = p;
    }
  };
  walk(root, 0);
  return out;
}

class ReviewStore {
  constructor(clientDir) { this.dir = path.join(clientDir, 'reviews'); }

  sessionDir(id) { if (!/^[\w-]+$/.test(String(id))) throw new Error('Bad review id.'); return path.join(this.dir, id); }

  get(id) { try { return JSON.parse(fs.readFileSync(path.join(this.sessionDir(id), 'session.json'), 'utf8')); } catch { return null; } }

  save(s) { const d = this.sessionDir(s.id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'session.json'), JSON.stringify(s, null, 1)); return s; }

  list() {
    let ids = []; try { ids = fs.readdirSync(this.dir); } catch { return []; }
    return ids.map((id) => this.get(id)).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  /** Open sessions (not yet merged or undone) for this project. */
  open(root) { return this.list().filter((s) => s.status === 'open' && (!root || path.resolve(s.root) === path.resolve(root))); }

  /** Copy the project's text files before a change. origin: rules | ai | doctor | healing | manual. */
  begin({ root, origin, label, cases }) {
    if (!root || !fs.existsSync(root)) throw new Error('The project folder was not found.');
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    let id = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${origin}`;
    let i = 2; while (fs.existsSync(path.join(this.dir, id))) id = `${id.replace(/_\d+$/, '')}_${i++}`;
    const before = path.join(this.sessionDir(id), 'before');
    const manifest = {};
    for (const [rel, abs] of Object.entries(projectFiles(root))) {
      const buf = fs.readFileSync(abs);
      const to = path.join(before, ...rel.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, buf);
      manifest[rel] = sha(buf);
    }
    fs.writeFileSync(path.join(this.sessionDir(id), 'manifest.json'), JSON.stringify(manifest));
    this.prune();
    return this.save({ id, root, origin, label: label || '', cases: cases || [], createdAt: d.toISOString(), status: 'open', decisions: {} });
  }

  beforePath(id, rel) { return path.join(this.sessionDir(id), 'before', ...String(rel).split('/')); }

  /** [{ path, status: added|modified|deleted, before, after }] — the files that differ from the copy. */
  changes(id) {
    const s = this.get(id); if (!s) throw new Error('Review not found.');
    let manifest = {}; try { manifest = JSON.parse(fs.readFileSync(path.join(this.sessionDir(id), 'manifest.json'), 'utf8')); } catch { /* empty */ }
    const now = projectFiles(s.root); const out = [];
    for (const [rel, abs] of Object.entries(now)) {
      const buf = fs.readFileSync(abs);
      if (!manifest[rel]) out.push({ path: rel, status: 'added', before: null, after: buf.toString('utf8') });
      else if (manifest[rel] !== sha(buf)) out.push({ path: rel, status: 'modified', before: fs.readFileSync(this.beforePath(id, rel), 'utf8'), after: buf.toString('utf8') });
    }
    // folders a review never covers (also in copies made before they were skipped, e.g. .mobile-agent before 0.10.18)
    const skipped = (rel) => rel.split('/').slice(0, -1).some((seg) => SKIP_DIRS.test(seg));
    for (const rel of Object.keys(manifest)) if (!now[rel] && !skipped(rel)) out.push({ path: rel, status: 'deleted', before: fs.readFileSync(this.beforePath(id, rel), 'utf8'), after: null });
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The unchanged files, for the Reviewer's duplicate and known-locator checks. */
  unchanged(id, changed) {
    const s = this.get(id); const skip = new Set(changed.map((c) => c.path));
    return Object.entries(projectFiles(s.root)).filter(([rel]) => !skip.has(rel) && /\.java$/i.test(rel))
      .map(([rel, abs]) => ({ path: rel, content: fs.readFileSync(abs, 'utf8') }));
  }

  /** Put one file back as it was before the change (a new file is removed). */
  undoFile(id, rel) {
    const s = this.get(id); if (!s) throw new Error('Review not found.');
    const abs = path.join(s.root, ...String(rel).split('/'));
    if (!path.resolve(abs).startsWith(path.resolve(s.root) + path.sep)) throw new Error('Bad file.');
    const bp = this.beforePath(id, rel);
    if (fs.existsSync(bp)) { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.copyFileSync(bp, abs); } else if (fs.existsSync(abs)) fs.unlinkSync(abs);
    s.decisions[rel] = { decision: 'undone', at: new Date().toISOString() };
    return this.save(s);
  }

  decide(id, rel, decision) {
    const s = this.get(id); if (!s) throw new Error('Review not found.');
    s.decisions[rel] = { decision, at: new Date().toISOString() }; return this.save(s);
  }

  /** Close: 'merged' (kept) or 'undone' (every file put back). */
  finish(id, status, summary) {
    const s = this.get(id); if (!s) throw new Error('Review not found.');
    if (status === 'undone') for (const c of this.changes(id)) this.undoFile(id, c.path);
    const s2 = this.get(id); s2.status = status; s2.closedAt = new Date().toISOString(); if (summary) s2.summary = summary;
    return this.save(s2);
  }

  /** Keep the newest sessions; open ones are never removed. */
  prune() {
    const all = this.list(); const closed = all.filter((s) => s.status !== 'open');
    for (const s of closed.slice(Math.max(0, KEEP - (all.length - closed.length)))) fs.rmSync(this.sessionDir(s.id), { recursive: true, force: true });
  }
}

module.exports = { ReviewStore, projectFiles };
