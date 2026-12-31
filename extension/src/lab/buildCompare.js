'use strict';
/**
 * 0.10.29 App Lab: "what changed in the new build". Two recordings of the app (folders of screens the explorer saved,
 * one per build) are compared screen by screen:
 *   - new screens, screens that are gone
 *   - on screens in both: elements added / removed, texts that changed
 *   - locators of the locator repository that worked on the old build and find nothing on the new one, with the
 *     element they most likely became (pre-healing: fixed before a test breaks, after a person approves)
 *   - draft test cases for the new screens (how to reach them + what they show)
 */
const fs = require('fs');
const path = require('path');
const SCR = require('./screen');

/** A recording folder: [{ name, path:[labels], file, xml, nodes, tokens, png }] */
function loadRecording(dir) {
  if (!fs.existsSync(dir)) throw new Error(`That recording folder is not there: ${dir}`);
  let index = []; try { index = JSON.parse(fs.readFileSync(path.join(dir, '_screens.json'), 'utf8')); } catch { index = []; }
  const files = fs.readdirSync(dir).filter((f) => /\.xml$/i.test(f) && !f.startsWith('_')).sort();
  return files.map((f) => {
    const xml = fs.readFileSync(path.join(dir, f), 'utf8');
    const ix = index.find((x) => x.file === f);
    const name = ix ? ix.name : f.replace(/\.xml$/i, '').replace(/^[A-Z]?\d+_/, '').replace(/_/g, ' ');
    const png = path.join(dir, f.replace(/\.xml$/i, '.png'));
    return { name, path: ix ? ix.path || [] : [], file: path.join(dir, f), xml, nodes: SCR.nodes(xml), tokens: SCR.tokens(xml), png: fs.existsSync(png) ? png : null };
  });
}

const where = (s) => [...(s.path || []), s.name].join(' › ');
/** A stable name for an element across builds: id, else accessibility name, else its text. */
const identity = (n) => (n.id ? `id:${n.id}` : n.acc ? `a11y:${n.acc}` : n.text ? `text:${n.text}` : '');
const describe = (n) => SCR.labelOf(n) || n.id.replace(/^.*[:/]/, '') || n.cls.replace(/^.*\./, '');
const isNoise = (n) => !identity(n) || /^\d[\d.,:\s/-]*$/.test(n.text) || n.text.length > 80 || /\d{4,}/.test(n.text);

/** Pair the screens of two recordings: same name and path first, then the most similar (≥ 0.45). */
function pairScreens(oldS, newS) {
  const pairs = []; const usedN = new Set();
  for (const o of oldS) {
    let best = newS.findIndex((n, i) => !usedN.has(i) && where(n) === where(o));
    if (best < 0) {
      let score = 0.45; best = -1;
      newS.forEach((n, i) => { if (usedN.has(i)) return; const s = SCR.similarity(o.tokens, n.tokens); if (s > score) { score = s; best = i; } });
    }
    if (best >= 0) { usedN.add(best); pairs.push([o, newS[best]]); } else pairs.push([o, null]);
  }
  return { pairs: pairs.filter(([, n]) => n), gone: pairs.filter(([, n]) => !n).map(([o]) => o), added: newS.filter((_, i) => !usedN.has(i)) };
}

/** Element changes between two versions of one screen. */
function diffScreen(a, b) {
  const map = (list) => { const m = new Map(); for (const n of list) { if (isNoise(n)) continue; const k = identity(n); if (!m.has(k)) m.set(k, n); } return m; };
  const A = map(a.nodes); const B = map(b.nodes);
  const added = []; const removed = []; const changed = [];
  for (const [k, n] of A) if (!B.has(k)) removed.push(n);
  for (const [k, n] of B) if (!A.has(k)) added.push(n);
  // the same element (same id) with other words
  for (const [k, n] of B) { const o = A.get(k); if (o && n.id && o.text !== n.text && (o.text || n.text)) changed.push({ what: 'text', id: n.id, from: o.text, to: n.text }); }
  // same id, other text = a changed text (not an add + a remove)
  for (const r of removed.slice()) {
    if (!r.id) continue;
    const twin = b.nodes.find((n) => n.id === r.id);
    if (twin && twin.text !== r.text) { changed.push({ what: 'text', id: r.id, from: r.text || r.acc, to: twin.text || twin.acc }); removed.splice(removed.indexOf(r), 1); const i = added.findIndex((x) => x.id === r.id); if (i >= 0) added.splice(i, 1); }
  }
  // same place and kind, other words = a renamed label
  for (const r of removed.slice()) {
    if (!r.bounds) continue;
    const i = added.findIndex((n) => n.cls === r.cls && n.bounds && Math.abs(n.bounds[0] - r.bounds[0]) < 12 && Math.abs(n.bounds[1] - r.bounds[1]) < 12);
    if (i >= 0) { changed.push({ what: 'label', from: describe(r), to: describe(added[i]) }); removed.splice(removed.indexOf(r), 1); added.splice(i, 1); }
  }
  return { added: added.map(describe), removed: removed.map(describe), changed };
}

/** How alike two strings are (0..1), ignoring case, accents, spacing and separators. */
function strSim(a, b) {
  const x = SCR.norm(a).replace(/[^a-z0-9]+/g, ''); const y = SCR.norm(b).replace(/[^a-z0-9]+/g, '');
  if (!x || !y) return 0; if (x === y) return 1;
  const grams = (s) => { const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
  return SCR.similarity(grams(x), grams(y));
}

/**
 * Locators of the repository that found their element on the old build but find nothing on the new one, with the
 * new build's most likely element and its locators.
 * @param db  the locator repository (locators.json)
 */
function preHeal(db, pairs) {
  const out = [];
  for (const el of Object.values((db && db.elements) || {})) {
    const strategies = (el.strategies || []).filter((s) => s.platform !== 'ios' && !s.broken);
    if (!strategies.length) continue;
    for (const [o, n] of pairs) {
      const was = strategies.filter((s) => SCR.locatorMatches(s, o.nodes) === true);
      if (!was.length) continue;
      const still = strategies.filter((s) => SCR.locatorMatches(s, n.nodes) === true);
      if (still.length) break;   // at least one way still finds it: nothing to fix
      // what the element looked like on the old build
      const oldNode = o.nodes.find((x) => was.some((s) => SCR.locatorMatches(s, [x]) === true));
      if (!oldNode) break;
      let best = null; let score = 0;
      for (const c of n.nodes) {
        if (!c.visible || isNoise(c)) continue;
        let s = 0;
        if (c.cls === oldNode.cls) s += 0.2;
        s += 0.35 * Math.max(strSim(c.id.replace(/^.*[:/]/, ''), oldNode.id.replace(/^.*[:/]/, '')), strSim(c.acc, oldNode.acc));
        s += 0.3 * Math.max(strSim(c.text, oldNode.text), strSim(SCR.labelOf(c), SCR.labelOf(oldNode)));
        if (c.bounds && oldNode.bounds) { const d = Math.hypot(c.bounds[0] - oldNode.bounds[0], c.bounds[1] - oldNode.bounds[1]); s += 0.15 * Math.max(0, 1 - d / 400); }
        if (s > score) { score = s; best = c; }
      }
      const locs = best ? SCR.locatorsFor(best, n.nodes) : [];
      out.push({ key: el.key, name: el.name, screen: where(n), broken: was.map((s) => ({ strategy: s.strategy, value: s.value })),
        was: describe(oldNode), now: best ? describe(best) : null, confidence: best ? Math.round(score * 100) / 100 : 0, suggest: score >= 0.45 ? locs : [] });
      break;
    }
  }
  return out.sort((a, b) => b.confidence - a.confidence);
}

/** Draft test cases for screens that are new in this build: open it the way the explorer did, check what it shows. */
function draftCases(added, { prefix = 'NEW' } = {}) {
  const seen = new Set();
  return draftAll(added, prefix).filter((d) => !seen.has(d.fields.title) && seen.add(d.fields.title)).map((d, i) => {
    const id = `${prefix}_${String(i + 1).padStart(2, '0')}`; return { ...d, key: id, id };
  });
}
function draftAll(added, prefix) {
  return added.filter((s) => (s.path || []).length || s.name).map((s, i) => {
    const shows = s.nodes.filter((n) => n.visible && !isNoise(n) && !n.field && (n.text || n.acc) && SCR.labelOf(n).length <= 40 && !/\b(image|icon|img|logo|avatar|arrow)\b/i.test(SCR.labelOf(n))).map(SCR.labelOf);
    const uniq = [...new Set(shows)].slice(0, 3);
    const steps = [...(s.path || []).map((l) => `Tap "${l}"`), ...uniq.map((t) => `Check that "${t}" is shown`)];
    const id = `${prefix}_${String(i + 1).padStart(2, '0')}`;
    // the explorer names a screen after what was tapped ("swap image"): a title the screen shows reads better
    const technical = /\b(image|icon|img|label|button|btn|view|text|\d+)\b/i.test(s.name);
    const top = technical ? s.nodes.filter((n) => n.visible && n.text && !isNoise(n) && n.text.length <= 40 && n.bounds && !n.field).sort((a, b) => a.bounds[1] - b.bounds[1])[0] : null;
    const title = top ? top.text : s.name;
    return { key: id, id, idGenerated: true, fields: { title: `New screen: ${title}`, description: `Found in the new build at ${where(s)}. Drafted by Build compare: check the steps before automating.`, steps: steps.map((x, k) => `${k + 1}. ${x}`).join('\n'), expected: `The ${s.name} screen opens and shows ${uniq.map((x) => `"${x}"`).join(', ') || 'its content'}.`, type: 'Regression', module: s.name, preconditions: 'Logged in' }, extra: {}, steps, hash: `new-screen-${SCR.norm(where(s))}` };
  });
}

/** Everything, ready for the report and the panel. */
function compare(oldDir, newDir, { db = null } = {}) {
  const A = loadRecording(oldDir); const B = loadRecording(newDir);
  if (!A.length || !B.length) throw new Error(`${!A.length ? 'The old' : 'The new'} recording has no screens.`);
  const { pairs, gone, added } = pairScreens(A, B);
  const screens = pairs.map(([o, n]) => ({ old: where(o), now: where(n), oldPng: o.png, newPng: n.png, ...diffScreen(o, n) }))
    .map((s) => ({ ...s, same: !s.added.length && !s.removed.length && !s.changed.length }));
  return {
    oldDir, newDir, oldCount: A.length, newCount: B.length,
    added: added.map((s) => ({ name: where(s), png: s.png })), gone: gone.map((s) => ({ name: where(s), png: s.png })),
    screens, heal: db ? preHeal(db, pairs) : [], drafts: draftCases(added),
    summary: { newScreens: added.length, goneScreens: gone.length, changedScreens: screens.filter((s) => !s.same).length, sameScreens: screens.filter((s) => s.same).length },
  };
}

module.exports = { loadRecording, pairScreens, diffScreen, preHeal, draftCases, compare, strSim };
