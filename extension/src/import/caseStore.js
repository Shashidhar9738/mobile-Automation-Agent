'use strict';
/**
 * Per-client test-case store (chunk C12).
 *   <clientDir>/testcases/cases.json     all imported cases, suites, import history
 *   <clientDir>/testcases/sources/       an untouched copy of every uploaded file (the original is never modified)
 *
 * Re-import compares content hashes: new / changed / unchanged / missing-from-file.
 * A changed case that was already automated is flagged "needs review" — never silently regenerated.
 */
const fs = require('fs');
const path = require('path');

const STATUSES = {
  'not-automated': 'Not automated yet',
  draft: 'Draft script (has open questions)',
  automated: 'Automated',
  'needs-review': 'Changed since automated — review',
  'cannot-automate': 'Cannot be automated (e.g. needs real OTP/biometrics)',
};
const MAX_HISTORY = 10;

class CaseStore {
  constructor(clientDir) {
    this.dir = path.join(clientDir, 'testcases');
    this.file = path.join(this.dir, 'cases.json');
  }

  load() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return { schemaVersion: 1, cases: {}, suites: {}, imports: [] }; }
  }

  save(db) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(db, null, 1)); fs.renameSync(tmp, this.file);
  }

  /** Keep an untouched copy of the uploaded file. */
  keepSource(filePath) {
    const d = path.join(this.dir, 'sources'); fs.mkdirSync(d, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(d, `${stamp}-${path.basename(filePath)}`);
    fs.copyFileSync(filePath, dest);
    return dest;
  }

  /**
   * IDs of these cases that already belong to a case from ANOTHER file or sheet (teams often restart TC_01 per sheet).
   * @returns [{ key, id, existingFrom, existingTitle, newTitle }]
   */
  clashes(cases, info) {
    const db = this.load(); const out = [];
    for (const c of cases) {
      const old = db.cases[c.key];
      if (old && old.source && (old.source.originalName !== info.originalName || old.source.sheet !== info.sheet)) {
        out.push({ key: c.key, id: c.id, existingFrom: `${old.source.originalName} › ${old.source.sheet}`, existingTitle: old.fields.title || old.fields.description || '', newTitle: c.fields.title || c.fields.description || '' });
      }
    }
    return out;
  }

  /**
   * Save imported cases. Cases are matched by key (= test case ID).
   * @returns diff { added, changed, unchanged, missing } (lists of keys)
   */
  commit(cases, info) {
    const db = this.load(); const now = new Date().toISOString();
    const diff = { added: [], changed: [], unchanged: [], missing: [] };
    const seen = new Set();
    for (const c of cases) {
      seen.add(c.key);
      const old = db.cases[c.key];
      const record = { key: c.key, id: c.id, idGenerated: c.idGenerated, fields: c.fields, extra: c.extra, steps: c.steps, hash: c.hash,
        source: { ...c.source, originalName: info.originalName, storedCopy: info.storedCopy }, updatedAt: now };
      if (!old) {
        db.cases[c.key] = { ...record, status: 'not-automated', importedAt: now, history: [] };
        diff.added.push(c.key);
      } else if (old.hash !== c.hash) {
        const history = [{ at: old.updatedAt, hash: old.hash, fields: old.fields }, ...(old.history || [])].slice(0, MAX_HISTORY);
        const status = ['automated', 'draft'].includes(old.status) ? 'needs-review' : old.status;
        db.cases[c.key] = { ...old, ...record, status, missingInSource: false, history };
        diff.changed.push(c.key);
      } else {
        db.cases[c.key] = { ...old, source: record.source, missingInSource: false };
        diff.unchanged.push(c.key);
      }
    }
    // cases that came from the same file+sheet before but are not in it any more: flag, never delete
    for (const c of Object.values(db.cases)) {
      if (!seen.has(c.key) && c.source && c.source.originalName === info.originalName && c.source.sheet === info.sheet && !c.missingInSource) {
        c.missingInSource = true; diff.missing.push(c.key);
      }
    }
    db.imports.unshift({ at: now, originalName: info.originalName, sheet: info.sheet, storedCopy: info.storedCopy,
      counts: { total: cases.length, added: diff.added.length, changed: diff.changed.length, unchanged: diff.unchanged.length, missing: diff.missing.length } });
    db.imports = db.imports.slice(0, 50);
    this.save(db);
    return diff;
  }

  /** @param note why (shown with the status), e.g. the reason a case cannot be automated */
  setStatus(keys, status, note) {
    if (!STATUSES[status]) throw new Error(`Unknown status "${status}".`);
    const db = this.load(); let n = 0;
    for (const k of keys) {
      if (!db.cases[k]) continue;
      db.cases[k].status = status; n++;
      if (note !== undefined) { if (note) db.cases[k].statusNote = String(note).slice(0, 500); else delete db.cases[k].statusNote; }
    }
    this.save(db); return n;
  }

  /** After scripts are written: ready -> automated, drafts -> draft. A person's "cannot be automated" decision is kept. */
  recordGenerated(ready, drafts) {
    const db = this.load();
    const keep = (k) => db.cases[k] && db.cases[k].status !== 'cannot-automate';
    const r = ready.filter(keep); const d = drafts.filter(keep);
    if (r.length) this.setStatus(r, 'automated', '');
    if (d.length) this.setStatus(d, 'draft');
  }

  addToSuite(name, keys) {
    const nm = String(name || '').trim(); if (!nm) throw new Error('Please type a suite name.');
    const db = this.load();
    const s = db.suites[nm] || { name: nm, keys: [], createdAt: new Date().toISOString() };
    s.keys = [...new Set([...s.keys, ...keys.filter((k) => db.cases[k])])];
    db.suites[nm] = s; this.save(db); return s;
  }

  removeFromSuite(name, keys) {
    const db = this.load(); const s = db.suites[name]; if (!s) return null;
    s.keys = s.keys.filter((k) => !keys.includes(k)); this.save(db); return s;
  }

  deleteSuite(name) { const db = this.load(); delete db.suites[name]; this.save(db); }

  /** Record which cases already appear in the existing automation project. */
  markExistingAutomation(found) {
    const db = this.load();
    for (const c of Object.values(db.cases)) {
      const hits = found[c.id];
      c.existingAutomation = hits && hits.length ? hits.slice(0, 5) : undefined;
    }
    this.save(db);
  }
}

/**
 * Look for test-case IDs inside an existing automation project (Java/Kotlin/feature/properties/xml files).
 * A hit means the ID string appears there, e.g. TestCases.getTestCase("ACME_Consumer_Topup_01") or a properties key.
 * @returns { [id]: [{file, line}] }
 */
function findIdsInProject(root, ids, { maxFiles = 20000 } = {}) {
  const wanted = new Set(ids.filter((id) => id && id.length >= 3));
  const found = {}; if (!wanted.size || !root || !fs.existsSync(root)) return found;
  const skip = new Set(['.git', 'target', 'build', 'node_modules', 'out', '.idea', '.gradle', 'allure-results', 'test-output']);
  const stack = [root]; let files = 0;
  while (stack.length && files < maxFiles) {
    const d = stack.pop(); let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name)) stack.push(p); continue; }
      if (!/\.(java|kt|feature|properties|xml|json|ya?ml|groovy)$/i.test(e.name)) continue;
      files++;
      let text; try { const st = fs.statSync(p); if (st.size > 2e6) continue; text = fs.readFileSync(p, 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        for (const tok of line.match(/[A-Za-z0-9][A-Za-z0-9_.\-]{2,}/g) || []) {
          if (wanted.has(tok)) (found[tok] = found[tok] || []).push({ file: path.relative(root, p).split(path.sep).join('/'), line: i + 1 });
        }
      });
    }
  }
  return found;
}

module.exports = { CaseStore, STATUSES, findIdsInProject };
