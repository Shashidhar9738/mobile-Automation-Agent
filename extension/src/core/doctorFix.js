'use strict';
/**
 * Framework Doctor, fix and prove (repeated locators -> one field in CommonPageObj).
 * Everything happens on a private copy first: the copy is compiled before and after, and the calls in the compiled
 * classes are counted (javap): the moved ones, and every other method call of the project. Only when they match is a plan returned. The real project is written by applyPlan(), after
 * a person approved it, with a backup, and only if its files are still exactly those that were proved.
 */
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { scanDoctor } = require('./frameworkDoctor');

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const getter = (f) => `get${cap(f)}`;
const short = (n) => n.split('.').pop().split('$')[0];
const walk = (d, re) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), re) : re.test(e.name) ? [path.join(d, e.name)] : []));

function execp(file, args, opts) {
  return new Promise((resolve, reject) => execFile(file, args, { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, ...opts }, (e, out) => (e ? reject(e) : resolve(out))));
}
/** Every class: its parent, members and the calls/field uses in its code. */
async function readBytecode(javap, dir) {
  const files = walk(dir, /\.class$/).map((f) => path.relative(dir, f)); const classes = {};
  for (let i = 0; i < files.length; i += 40) {
    const text = await execp(javap, ['-c', '-p', ...files.slice(i, i + 40)], { cwd: dir });
    let cur = null; let meth = null;
    for (const l of text.split(/\r?\n/)) {
      let m;
      if (/\{$/.test(l) && (m = /^(?:[\w-]+ )*(?:class|interface|enum) ([\w.$]+)(?:<.*?>)?(?: extends ([\w.$]+))?/.exec(l))) { cur = { name: m[1], sup: m[2], members: new Set(), refs: [] }; classes[m[1]] = cur; meth = null; } else if (cur && (m = /^ {2}(?:.* )?([\w$.<>]+)\((.*?)\)(?: throws .*)?;$/.exec(l))) { meth = m[1]; cur.members.add(meth); } else if (cur && (m = /^ {2}.* ([\w$]+);$/.exec(l))) cur.members.add(m[1]);
      else if (cur && (m = /(?:invoke\w+|[gp]et(?:field|static))\s.*\/\/ (?:Interface)?(?:Method|Field|InterfaceMethod) (?:([\w/$]+)\.)?"?([\w$<>]+)"?:/.exec(l))) cur.refs.push({ owner: (m[1] || cur.name).split('/').join('.'), name: m[2], meth, call: !/[gp]et(?:field|static)\s/.test(l) });
    }
  }
  return classes;
}
const owner = (classes, o, name) => { let c = classes[o]; while (c) { if (c.members.has(name)) return c.name; c = classes[c.sup]; } return null; };
/** { fullClassName or fullClassName#f : number of uses } of Class.field */
function uses(classes, full, field) {
  const out = {};
  for (const k of Object.values(classes)) {
    for (const r of k.refs) {
      if (r.name !== getter(field) && r.name !== field) continue;
      if (owner(classes, r.owner, r.name) !== full) continue;
      if (r.name === field && k.name === full && (r.meth === getter(field) || r.meth === '<init>' || r.meth === '<clinit>')) continue;
      const key = k.name.split('$')[0] + (r.name === field ? '#f' : ''); out[key] = (out[key] || 0) + 1;
    }
  }
  return out;
}
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const javaRoot = (file, s) => { const pk = (/^\s*package\s+([\w.]+)\s*;/m.exec(s) || [])[1] || ''; return { pk, root: path.resolve(path.dirname(file), ...pk.split('.').filter(Boolean).map(() => '..')) }; };

/** Small line diff: [{ t: ' '|'-'|'+', line, text }] with 2 lines of context. */
function diff(a, b) {
  const A = a.split('\n'); const B = b.split('\n'); let p = 0; while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let q = 0; while (q < A.length - p && q < B.length - p && A[A.length - 1 - q] === B[B.length - 1 - q]) q++;
  const x = A.slice(p, A.length - q); const y = B.slice(p, B.length - q); const W = y.length + 1;
  const t = new Uint32Array((x.length + 1) * W);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i * W + j] = x[i] === y[j] ? t[(i + 1) * W + j + 1] + 1 : Math.max(t[(i + 1) * W + j], t[i * W + j + 1]);
  const all = []; let i = 0; let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { all.push({ t: ' ', line: p + i + 1, text: x[i] }); i++; j++; } else if (i < x.length && (j >= y.length || t[(i + 1) * W + j] >= t[i * W + j + 1])) { all.push({ t: '-', line: p + i + 1, text: x[i] }); i++; } else { all.push({ t: '+', line: p + j + 1, text: y[j] }); j++; }
  }
  const keep = all.map((l, k) => l.t !== ' ' || all.slice(Math.max(0, k - 2), k + 3).some((z) => z.t !== ' '));
  return all.filter((l, k) => keep[k]);
}

/** Remove one field declaration (with its annotations and the comment attached to it). */
function removeField(s, name) {
  const L = s.split('\n'); const re = new RegExp(`^\\s*(?:(?:private|public|protected|static|final)\\s+)*WebElement\\s+${name}\\s*;\\s*$`);
  const hits = L.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0);
  if (hits.length !== 1) throw new Error(`the declaration of ${name} could not be found on its own line`);
  let a = hits[0]; while (a > 0 && /^\s*(@|\/\/|\/?\*)/.test(L[a - 1])) a--;
  // a section heading or a disabled field above is not part of this field
  while (a < hits[0] && !/^\s*@/.test(L[a]) && /[=─-]{4,}/.test(L[a])) a++;
  const removed = L.slice(a, hits[0] + 1); let e = hits[0] + 1;
  if (L[e] !== undefined && !L[e].trim() && (a === 0 || /^\s*$|\{\s*$/.test(L[a - 1]))) e++;
  L.splice(a, e - a); return { s: L.join('\n'), removed };
}
/** Text between quotes and comments stays untouched. */
function replaceInCode(s, re, to) {
  let n = 0;
  const out = s.replace(new RegExp(`("(?:\\\\.|[^"\\\\\\n])*"|//[^\\n]*|/\\*[\\s\\S]*?\\*/)|${re.source}`, 'g'), (m, skip) => { if (skip !== undefined) return skip; n++; return to; });
  return { out, n };
}

/**
 * Prove a fix on a private copy.
 * @param o.root     the project
 * @param o.ids      group ids of the scan ('L1'), all must be fixable
 * @param o.compile  (dir) => Promise<{ ok, output }>
 * @param o.javap    path of javap
 * @param o.step     (text) => void (progress)
 */
async function proveFix(o) {
  const step = o.step || (() => {});
  const scan = scanDoctor(o.root); const groups = scan.groups.filter((g) => o.ids.includes(g.id));
  if (!groups.length || groups.some((g) => !g.fixable)) throw new Error('Scan again: one of these locators can no longer be moved automatically.');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-doctor-'));
  const t0 = Date.now();
  try {
    step('Making a private copy…');
    for (const n of ['src', 'pom.xml', 'lib', 'libs', 'lombok.config']) { const f = path.join(o.root, n); if (fs.existsSync(f)) fs.cpSync(f, path.join(work, n), { recursive: true }); }
    const original = new Map(); for (const f of walk(path.join(work, 'src'), /\.java$/)) original.set(path.relative(work, f).split(path.sep).join('/'), fs.readFileSync(f, 'latin1'));
    const classesDir = () => { const d = ['test-classes', 'classes'].map((n) => path.join(work, 'target', n)).filter((d2) => fs.existsSync(d2)); return d.length ? d : null; };
    const load = async () => { const all = {}; for (const d of classesDir() || []) Object.assign(all, await readBytecode(o.javap, d)); return all; };
    step('Compiling the copy before the change…');
    const c1 = await o.compile(work); if (!c1.ok) throw new Error(`The project does not compile even before the change, so a fix cannot be proved.\n${String(c1.output || '').slice(0, 1500)}`);
    step('Counting the calls before the change…');
    const before = await load(); if (!Object.keys(before).length) throw new Error('No compiled classes found.');

    const files = new Map(); const read = (rel) => { if (!files.has(rel)) files.set(rel, original.get(rel).split('\r\n').join('\n')); return files.get(rel); };
    const fullOf = (rel) => { const { pk } = javaRoot(path.join(work, rel), original.get(rel)); return `${pk ? `${pk}.` : ''}${path.basename(rel, '.java')}`; };
    const relOf = (full) => [...original.keys()].find((r) => r.endsWith(`/${full.split('.').join('/')}.java`));
    const items = []; const skipped = []; const expect = [];
    for (const g of groups) {
      const snap = new Map(files);
      try {
        const common = g.common; const cFull = fullOf(common); const cCls = short(cFull);
        // an unused field in CommonPageObj often has an unrelated name: it is replaced by one named after the locator
        let target = g.target && sum(uses(before, cFull, g.target)) ? g.target : null; const isNew = !target;
        const others = g.fields.filter((f) => !(f.file === common && f.name === target));
        if (isNew) {
          const cs = read(common); const taken = (n) => new RegExp(`\\b(?:${n}|${getter(n)})\\b`).test(cs);
          const text = (/accessibility="([^"]+)"/.exec(g.sig) || /@(?:content-desc|name|text)=\\?["']([^"'\\|]+)/.exec(g.sig) || [])[1] || '';
          const named = text.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w, i) => (i ? cap(w) : w[0].toLowerCase() + w.slice(1))).join('');
          const base = [...(/^[a-z]\w{2,39}$/.test(named) ? [named] : []), ...others.map((f) => f.name.replace(/^[A-Z]/, (x) => x.toLowerCase()))]; target = base.find((n) => !taken(n));
          for (let i = 2; !target; i++) if (!taken(`${base[0]}${i}`)) target = `${base[0]}${i}`;
        }
        let total = isNew ? 0 : sum(uses(before, cFull, target)); const changed = new Set([common]); let calls = 0;
        const jobs = others.map((f) => ({ ...f, full: fullOf(f.file), u: uses(before, fullOf(f.file), f.name) }));
        if (isNew) {
          const src = read(others[0].file).split('\n'); const at = src.findIndex((l) => new RegExp(`WebElement\\s+${others[0].name}\\s*;`).test(l));
          let a = at; while (a > 0 && /^\s*(@|\/\/|\/?\*)/.test(src[a - 1])) a--;
          const annos = src.slice(a, at).filter((l) => /^\s*@(?:AndroidFindBy|iOSXCUITFindBy|FindBy)\b/.test(l)).map((l) => `    ${l.trim()}`);
          const cs = read(common); const m = /\n([ \t]*@(?:Getter|AndroidFindBy|iOSXCUITFindBy|FindBy)\b)/.exec(cs); if (!m || !annos.length) throw new Error('no safe place in CommonPageObj');
          files.set(common, `${cs.slice(0, m.index + 1)}    @Getter\n${annos.join('\n')}\n    private static WebElement ${target};\n\n${cs.slice(m.index + 1)}`);
        }
        for (const j of jobs) {
          for (const [k, n] of Object.entries(j.u)) {
            const isField = k.endsWith('#f'); const rel = relOf(k.replace('#f', '')); if (!rel) throw new Error(`${k} has no source file`);
            let s = read(rel);
            const re = isField ? new RegExp(`(?<![\\w."])(?:this\\.)?${j.name}(?!\\w|\\s*;|\\s*=[^=])`) : new RegExp(`(?<![\\w.])(?:(?:this|[A-Za-z]\\w*)\\s*\\.\\s*)?${getter(j.name)}\\(\\)`);
            const lines = []; let c = 0;
            // the field's own declaration and a hand-written getter are not uses
            const hold = s.replace(new RegExp(`public\\s+(?:static\\s+)?WebElement\\s+${getter(j.name)}\\(\\)\\s*\\{\\s*return\\s+(?:this\\.)?${j.name};\\s*\\}`), (m) => { lines.push(m); return `\u0001${lines.length - 1}\u0001`; });
            const r = replaceInCode(hold, re, `${cCls}.${getter(target)}()`); c = r.n;
            if (c !== n) throw new Error(`${short(k)} uses ${j.name} ${n} time(s) in the compiled code but ${c} in its text`);
            s = r.out.replace(/\u0001(\d+)\u0001/g, (m, i) => lines[i]);
            if (rel !== common) {
              const imp = cFull; const { pk } = javaRoot(path.join(work, rel), original.get(rel));
              const pkg = imp.slice(0, imp.lastIndexOf('.'));
              if (pk !== pkg && !new RegExp(`import\\s+${pkg.replace(/\./g, '\\.')}\\.(?:${cCls}|\\*)\\s*;`).test(s)) s = s.replace(/^(package [^\n]*\n\n?)/m, (m) => `${m}import ${imp};\n`);
            }
            files.set(rel, s); changed.add(rel); total += n; calls += n;
          }
          let s = read(j.file);
          s = s.replace(new RegExp(`\\n[ \\t]*public\\s+(?:static\\s+)?WebElement\\s+${getter(j.name)}\\(\\)\\s*\\{\\s*return\\s+(?:this\\.)?${j.name};\\s*\\}[ \\t]*\\n`), '\n');
          files.set(j.file, removeField(s, j.name).s); changed.add(j.file);
        }
        if (!total) throw new Error('no code uses these locators, so there is nothing to share');
        expect.push({ cFull, target, total }); items.push({ id: g.id, sig: g.sig, target: `${cCls}.${target}`, isNew, removed: others.length, calls, files: changed.size, expected: total });
      } catch (e) { files.clear(); for (const [k, v] of snap) files.set(k, v); skipped.push({ id: g.id, sig: g.sig, reason: e.message }); }
    }
    if (!items.length) throw new Error(`Nothing could be moved safely. ${skipped.map((x) => x.reason).join('; ')}`);
    const out = [];
    for (const [rel, s] of files) {
      const orig = original.get(rel); const text = orig.includes('\r\n') ? s.split('\n').join('\r\n') : s;
      if (text === orig) continue;
      fs.writeFileSync(path.join(work, rel), text, 'latin1');
      const show = (x) => Buffer.from(x, 'latin1').toString('utf8');
      out.push({ rel, before: orig, after: text, diff: diff(show(orig.split('\r\n').join('\n')), show(s)) });
    }
    step('Compiling the copy after the change…');
    fs.rmSync(path.join(work, 'target'), { recursive: true, force: true });
    const c2 = await o.compile(work); if (!c2.ok) throw new Error(`The changed copy does not compile, so nothing was changed in your project.\n${String(c2.output || '').slice(0, 1500)}`);
    step('Counting the calls after the change…');
    const after = await load();
    const proof = expect.map((e) => ({ name: `${short(e.cFull)}.${e.target}`, before: e.total, after: sum(uses(after, e.cFull, e.target)) }));
    // a call that silently moved to another field would change these totals too
    const moved = new Set(); for (const g of groups) for (const f of g.fields) { moved.add(`${fullOf(f.file)}.${f.name}`); moved.add(`${fullOf(f.file)}.${getter(f.name)}`); }
    for (const e of expect) { moved.add(`${e.cFull}.${e.target}`); moved.add(`${e.cFull}.${getter(e.target)}`); }
    const others = (c) => { const m = new Map(); let n = 0; for (const k of Object.values(c)) for (const r of k.refs) { if (!r.call) continue; const key = `${owner(c, r.owner, r.name) || r.owner}.${r.name}`; if (moved.has(key)) continue; const kk = `${k.name} -> ${key}`; m.set(kk, (m.get(kk) || 0) + 1); n++; } return { m, n }; };
    const o1 = others(before); const o2 = others(after); const odd = [...new Set([...o1.m.keys(), ...o2.m.keys()])].filter((k) => (o1.m.get(k) || 0) !== (o2.m.get(k) || 0));
    if (odd.length) throw new Error(`Another call changed (${odd.slice(0, 3).map((k) => `${k}: ${o1.m.get(k) || 0} before, ${o2.m.get(k) || 0} after`).join('; ')}), so nothing was changed in your project.`);
    const bad = proof.filter((p) => p.before !== p.after);
    if (bad.length) throw new Error(`The number of calls does not match (${bad.map((b) => `${b.name}: ${b.before} before, ${b.after} after`).join('; ')}), so nothing was changed in your project.`);
    const scan2 = scanDoctor(work);
    return { ok: true, ms: Date.now() - t0, items, skipped, proof, files: out, classes: Object.keys(after).length, sourceFiles: original.size, otherCalls: o2.n, score: [scan.score, scan2.score], groups: [scan.groups.length, scan2.groups.length], root: o.root };
  } finally { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* temp folder */ } }
}

/** Write a proved plan to the real project. Nothing is written unless every file is still exactly the one that was proved. */
const RECORD = 'fix.json';
const hash = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'latin1')).digest('hex');
function inside(root, rel) { const r = path.resolve(root); const f = path.resolve(r, ...String(rel).split('/')); if (!f.startsWith(r + path.sep)) throw new Error('File outside the project.'); return f; }
function stateOf(root, f) { try { const h = hash(fs.readFileSync(inside(root, f.rel), 'latin1')); return h === f.after ? 'fixed' : h === f.before ? 'original' : 'changed'; } catch { return 'changed'; } }
function applyPlan(plan, backupDir) {
  const at = (rel) => path.join(plan.root, ...rel.split('/'));
  for (const f of plan.files) if (!fs.existsSync(at(f.rel)) || fs.readFileSync(at(f.rel), 'latin1') !== f.before) throw new Error(`${f.rel} changed since the proof. Nothing was written. Prove the fix again.`);
  for (const f of plan.files) { const b = path.join(backupDir, ...f.rel.split('/')); fs.mkdirSync(path.dirname(b), { recursive: true }); fs.writeFileSync(b, f.before, 'latin1'); }
  // the record is written before the project, so a fix that was interrupted can still be seen
  fs.writeFileSync(path.join(backupDir, RECORD), JSON.stringify({ root: plan.root, at: new Date().toISOString(), score: plan.score, items: plan.items.map((x) => ({ target: x.target, removed: x.removed })), files: plan.files.map((f) => ({ rel: f.rel, before: hash(f.before), after: hash(f.after) })) }, null, 1));
  const done = [];
  try { for (const f of plan.files) { done.push(f); fs.writeFileSync(at(f.rel), f.after, 'latin1'); } } catch (e) { for (const f of done) try { fs.writeFileSync(at(f.rel), f.before, 'latin1'); } catch { /* the record shows it */ } throw e; }
  return { written: plan.files.length, backupDir };
}
/** Put the files back. A file a person changed after the fix is left alone and listed. */
/** The fixes made on this computer, newest first. Each one's state is read from the project's files, not remembered. */
function history(home) {
  const base = path.join(home, 'doctor-backups'); let ids = [];
  try { ids = fs.readdirSync(base); } catch { return []; }
  const out = [];
  for (const id of ids) {
    let r; try { r = JSON.parse(fs.readFileSync(path.join(base, id, RECORD), 'utf8')); } catch { continue; }   // a folder without a readable record is not a fix
    if (!r || !r.root || !Array.isArray(r.files)) continue;
    const files = r.files.map((f) => ({ rel: f.rel, state: stateOf(r.root, f) })); const n = (s) => files.filter((f) => f.state === s).length;
    const state = !fs.existsSync(r.root) ? 'missing' : n('fixed') === files.length ? 'applied' : n('original') === files.length ? 'undone' : 'changed';
    out.push({ id, root: r.root, name: path.basename(r.root), at: r.at, undoneAt: r.undoneAt || null, score: r.score, items: r.items, files, state, backupDir: path.join(base, id) });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
/** Puts every file of one fix back, or changes nothing: half an undo could leave a project that does not compile. */
function undoFix(home, id) {
  if (!/^[\w-]+$/.test(String(id))) throw new Error('Unknown fix.');
  const dir = path.join(home, 'doctor-backups', id); const recFile = path.join(dir, RECORD);
  const r = JSON.parse(fs.readFileSync(recFile, 'utf8'));
  if (!fs.existsSync(r.root)) throw new Error('The project folder is no longer there.');
  const bad = r.files.filter((f) => stateOf(r.root, f) !== 'fixed').map((f) => f.rel);
  if (bad.length === r.files.length && r.files.every((f) => stateOf(r.root, f) === 'original')) throw new Error('This fix is already undone.');
  if (bad.length) throw new Error(`Nothing was undone, because these files changed after the fix: ${bad.join(', ')}. If a newer fix changed them, undo that one first.`);
  const before = r.files.map((f) => { const s = fs.readFileSync(inside(dir, f.rel), 'latin1'); if (hash(s) !== f.before) throw new Error(`Nothing was undone, because the backup of ${f.rel} is damaged.`); return s; });
  const after = r.files.map((f) => fs.readFileSync(inside(r.root, f.rel), 'latin1')); const done = [];
  try { r.files.forEach((f, k) => { done.push(k); fs.writeFileSync(inside(r.root, f.rel), before[k], 'latin1'); }); } catch (e) { for (const k of done) try { fs.writeFileSync(inside(r.root, r.files[k].rel), after[k], 'latin1'); } catch { /* reported below */ } throw e; }
  r.undoneAt = new Date().toISOString(); fs.writeFileSync(recFile, JSON.stringify(r, null, 1));
  return { restored: r.files.length, root: r.root };
}

module.exports = { proveFix, applyPlan, history, undoFix, diff, removeField, replaceInCode };
