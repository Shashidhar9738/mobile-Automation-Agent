'use strict';
/**
 * Where is the generated script of a test case? (C61)
 *
 * automation.json says which test class + method the agent generated for each test case. After a team merge (D40)
 * the method lives in the team's class (and may carry a "Generated" suffix), so the method is looked up in the
 * project itself: first in the recorded class, then anywhere under src/test/java. Whether it is a draft is read
 * from the code (@Test(enabled = false)), so a test a person has since fixed shows as ready.
 *
 * The code itself is the main source: every generated test method starts with a comment "<case id> - <title>".
 * Only code the agent wrote counts (files listed in .mobile-agent/generated.json and the marked blocks it adds to
 * team classes), so a team test that happens to mention "TC_01" is never taken for a generated script.
 */
const fs = require('fs');
const path = require('path');

const SKIP_DIR = /^(target|build|out|node_modules|\.git|\.idea|\.mobile-agent)$/;

function listJava(root) {
  const base = fs.existsSync(path.join(root, 'src', 'test', 'java')) ? path.join(root, 'src', 'test', 'java') : root;
  const out = [];
  (function walk(d, depth) {
    if (depth > 20) return;
    let entries = []; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(path.join(d, e.name), depth + 1); } else if (/\.java$/.test(e.name)) out.push(path.join(d, e.name));
    }
  })(base, 0);
  return out;
}

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Index of a project's test sources; read lazily and once. */
function createIndex(root) {
  const files = root && fs.existsSync(root) ? listJava(root) : [];
  const cache = new Map();
  const lines = (f) => { if (!cache.has(f)) { let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { /* unreadable */ } cache.set(f, t.split(/\r?\n/)); } return cache.get(f); };

  function at(file, re) {
    const ls = lines(file);
    for (let i = 0; i < ls.length; i++) {
      if (!re.test(ls[i])) continue;
      if (/^\s*(\/\/|\*)/.test(ls[i])) continue;                        // commented out
      let ann = '';
      for (let j = i - 1; j >= Math.max(0, i - 6); j--) { if (/@Test\b/.test(ls[j])) { ann = ls.slice(j, i).join(' '); break; } if (/[;}]\s*$/.test(ls[j])) break; }
      return { line: i + 1, isTest: !!ann, disabled: /enabled\s*=\s*false/.test(ann) };
    }
    return null;
  }

  /** @returns {{file, rel, line, cls, method, draft}|null} */
  function locate({ testClass, method, id }) {
    if (id && byId().has(String(id))) return byId().get(String(id));
    if (!method) return null;
    const simple = String(testClass || '').split('.').pop();
    const ordered = [...files.filter((f) => path.basename(f, '.java') === simple), ...files.filter((f) => path.basename(f, '.java') !== simple)];
    for (const name of [method, `${method}Generated`]) {
      const re = new RegExp(`\\bvoid\\s+${escRe(name)}\\s*\\(`);
      for (const f of ordered) {
        const hit = at(f, re);
        if (hit) return { file: f, rel: path.relative(root, f).split(path.sep).join('/'), line: hit.line, cls: path.basename(f, '.java'), method: name, draft: hit.disabled };
      }
    }
    return null;
  }

  let ids = null;
  /** case id -> generated method, read from the agent's own code */
  function byId() {
    if (ids) return ids;
    ids = new Map();
    let owned = new Set();
    try { owned = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'generated.json'), 'utf8')))); } catch { /* none */ }
    for (const f of files) {
      const rel = path.relative(root, f).split(path.sep).join('/');
      const ls = lines(f);
      const whole = owned.has(rel);
      if (!whole && !ls.some((l) => />>> Mobile Automation Agent: generated tests/.test(l))) continue;
      let inside = whole;
      for (let i = 0; i < ls.length; i++) {
        if (!whole) {
          if (/>>> Mobile Automation Agent: generated tests/.test(ls[i])) { inside = true; continue; }
          if (/<<< Mobile Automation Agent: end of generated tests/.test(ls[i])) { inside = false; continue; }
        }
        if (!inside || !/^\s*\/\*\*\s*$/.test(ls[i])) continue;
        const m = /^\s*\*\s+(\S+)\s+-\s/.exec(ls[i + 1] || '');
        if (!m) continue;
        let ann = '';
        for (let j = i + 2; j < Math.min(ls.length, i + 60); j++) {
          if (/^\s*\/\*\*/.test(ls[j])) break;
          if (/@Test\b/.test(ls[j])) ann = ls[j];
          const mm = /\bvoid\s+(\w+)\s*\(/.exec(ls[j]);
          if (mm) {
            if (ann && !ids.has(m[1])) ids.set(m[1], { file: f, rel, line: j + 1, cls: path.basename(f, '.java'), method: mm[1], draft: /enabled\s*=\s*false/.test(ann) });
            break;
          }
        }
      }
    }
    return ids;
  }

  return { locate, byId, files };
}

/**
 * Script state of one test case: ready | draft | missing (recorded but no longer in the project) | none.
 */
function scriptFor(index, entry, caseId) {
  const code = caseId ? index.byId().get(String(caseId)) : null;
  if (code) return { state: code.draft ? 'draft' : 'ready', cls: code.cls, method: code.method, rel: code.rel, line: code.line };
  if (!entry) return { state: 'none' };
  const hit = index.locate(entry);
  if (!hit) return { state: 'missing', testClass: entry.testClass, method: entry.method };
  return { state: hit.draft ? 'draft' : 'ready', cls: hit.cls, method: hit.method, rel: hit.rel, line: hit.line };
}

module.exports = { createIndex, scriptFor, listJava };
