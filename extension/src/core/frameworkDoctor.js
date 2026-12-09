'use strict';
/**
 * Framework Doctor: finds problems in a Java + Appium + TestNG project that give false confidence, and explains each with
 * its exact line. Reads only; nothing is changed, no phone, network or AI is used.
 * Every rule is written for precision: a finding must be something a reviewer can confirm by looking at the line shown.
 */
const fs = require('fs');
const path = require('path');

const SKIP = new Set(['target', 'build', 'node_modules', '.git', '.idea', 'out']);
function walk(dir, re, out = []) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(f, re, out); } else if (re.test(e.name)) out.push(f);
  }
  return out;
}
/** Comments become blanks of the same length, so offsets and line numbers stay right. */
const strip = (s) => s.replace(/("(?:\\.|[^"\\\n])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, q) => (q || m.replace(/[^\n]/g, ' ')));
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const FIELD = /((?:@(?:AndroidFindBy|iOSXCUITFindBy|FindBy)\s*\((?:"(?:\\.|[^"\\])*"|[^()"])*\)\s*|@Getter\s*|@Setter\s*)+)((?:(?:public|private|protected|static|final)\s+)*)(WebElement|MobileElement|List<\s*WebElement\s*>)\s+(\w+)\s*;/g;
const ANNO = /@(AndroidFindBy|iOSXCUITFindBy|FindBy)\s*\(\s*(\w+)\s*=\s*"((?:\\.|[^"\\])*)"\s*\)/g;

/** Braces-matched end of a block that starts right after its "{" (strings are skipped). */
function blockEnd(s, from) {
  let depth = 1; let str = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; } else if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return i;
  }
  return s.length;
}

function readProject(root) {
  const src = path.join(root, 'src');
  const base = fs.existsSync(src) ? src : root;
  return walk(base, /\.java$/).map((file) => {
    const raw = fs.readFileSync(file, 'utf8');
    const s = strip(raw); const starts = [0]; for (let i = 0; i < s.length; i++) if (s[i] === '\n') starts.push(i + 1);
    const line = (idx) => { let a = 0; let b = starts.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (starts[m] <= idx) a = m; else b = m - 1; } return a + 1; };
    const rows = raw.split(/\r?\n/);
    return { file, rel: path.relative(root, file).split(path.sep).join('/'), cls: path.basename(file, '.java'), s, raw, line, code: (n) => (rows[n - 1] || '').trim().slice(0, 240) };
  });
}
function locators(files) {
  const out = [];
  for (const f of files) {
    for (const m of f.s.matchAll(FIELD)) {
      const annos = [...m[1].matchAll(ANNO)].map((a) => `${a[1]} ${a[2]}="${a[3]}"`).sort();
      const total = (m[1].match(/@(?:AndroidFindBy|iOSXCUITFindBy|FindBy)\b/g) || []).length;
      if (!annos.length || annos.length !== total) continue;   // an annotation this rule cannot read exactly is not compared
      const at = f.line(m.index + m[0].length - 1);
      out.push({ f, cls: f.cls, name: m[4], line: at, sig: annos.join(' ; '), list: /^List/.test(m[3]), isStatic: /static/.test(m[2]) });
    }
  }
  return out;
}
const frameworkRoot = (rel) => (/^(.*\/framework\/[^/]+)\//.exec(rel) || [])[1] || '';

function scanDoctor(root) {
  const t0 = Date.now();
  const files = readProject(root);
  if (!files.length) throw new Error('No Java files found in this folder.');
  const findings = []; const add = (rule, f, line, extra = {}) => findings.push({ rule, file: f.rel, line, code: f.code(line), ...extra });
  const decl = locators(files);

  // ---- repeated locators
  const bySig = new Map(); for (const d of decl) { if (!bySig.has(d.sig)) bySig.set(d.sig, []); bySig.get(d.sig).push(d); }
  const words = new Map(); for (const f of files) for (const w of f.s.match(/\w+/g) || []) words.set(w, (words.get(w) || 0) + 1);
  const ownWords = new Map();
  const used = (d) => {
    if (words.get(`get${cap(d.name)}`)) return true;
    if (!ownWords.has(d.f)) ownWords.set(d.f, d.f.s.match(/\w+/g) || []);
    return ownWords.get(d.f).filter((w) => w === d.name).length > 1;
  };
  const commons = files.filter((f) => /^Common\w*Page(Obj|Object)?$/.test(f.cls));
  const groups = [];
  for (const [sig, ds] of bySig) {
    if (ds.length < 3) continue;
    const perFile = new Map(); for (const d of ds) if (used(d)) perFile.set(d.f, (perFile.get(d.f) || 0) + 1);
    const conflict = [...perFile].filter(([, n]) => n > 1).map(([f]) => f);
    const roots = new Set(ds.map((d) => frameworkRoot(d.f.rel)));
    const common = commons.find((c) => ds.every((d) => frameworkRoot(d.f.rel) === frameworkRoot(c.rel)));
    const inCommon = common ? ds.filter((d) => d.f === common && d.isStatic) : [];
    const reason = ds.some((d) => d.list) ? 'one of them is a list of elements'
      : conflict.length ? `${conflict[0].cls} uses it for ${perFile.get(conflict[0])} different elements: one may be the wrong locator, so a person must check the screen`
        : roots.size > 1 ? 'they belong to different frameworks in this project'
          : !common ? 'this project has no CommonPageObj for them'
            : !ds.some(used) ? 'no code uses any of them: they can simply be removed'
            : inCommon.length > 1 ? 'CommonPageObj itself declares it more than once' : '';
    const id = `L${groups.length + 1}`;
    groups.push({ id, sig, count: ds.length, fixable: !reason, reason, common: common ? common.rel : null, target: inCommon[0] ? inCommon[0].name : null,
      fields: ds.map((d) => ({ cls: d.cls, name: d.name, file: d.f.rel, line: d.line })) });
    findings.push({ rule: conflict.length ? 'conflict' : 'repeated', file: (conflict[0] || ds[0].f).rel, line: (ds.find((d) => d.f === conflict[0]) || ds[0]).line,
      code: sig.slice(0, 240), group: id, detail: ds.map((d) => `${d.cls}.${d.name}:${d.line}`) });
  }

  // ---- tests
  const fieldsByGetter = new Set(decl.filter((d) => !d.list).map((d) => `get${cap(d.name)}`));
  const CHECK = /\bAssertion\.\w+|\bassert\w*\s*\(|\bverify\w*\s*\(|\bAssert\.\w+/i;
  let tests = 0; let markers = 0; const where = new Map();
  for (const f of files) {
    const T = /@Test\b(?:\s*\((?:"(?:\\.|[^"\\])*"|[^()"])*\))?(?:\s*@\w+(?:\((?:"(?:\\.|[^"\\])*"|[^()"])*\))?)*\s*public\s+void\s+(\w+)\s*\([^)]*\)[^{;]*\{/g;
    let m;
    while ((m = T.exec(f.s))) {
      if (/enabled\s*=\s*false/.test(m[0])) continue;
      tests++;
      const start = T.lastIndex; const end = blockEnd(f.s, start); const body = f.s.slice(start, end);
      // case markers: each needs a check before the next marker
      // a marker in an else branch only records that the test was skipped or failed
      const elses = [...body.matchAll(/\belse\s*\{/g)].map((e) => [e.index, blockEnd(body, e.index + e[0].length)]);
      const marks = [...body.matchAll(/startTestFromProperty\s*\([^;]*?getTestCase\(\s*"([^"]+)"\s*\)[^;]*;/g)].filter((k) => !elses.some(([a, b]) => k.index > a && k.index < b));
      const helpers = (txt) => [...txt.matchAll(/(?<![.\w])(\w+)\s*\(|\.(\w+)\s*\(/g)].map((x) => x[1] || x[2]).filter(Boolean);
      marks.forEach((k, i) => {
        markers++;
        const key = k[1]; if (!where.has(key)) where.set(key, []); where.get(key).push({ f, line: f.line(start + k.index), test: `${f.cls}.${m[1]}` });
        let to = i + 1 < marks.length ? marks[i + 1].index : body.length;
        const from = k.index + k[0].length;
        const els = /\}\s*else\s*\{\s*failTestCases/.exec(body.slice(from, to)); if (els) to = from + els.index;
        const part = body.slice(from, to);
        if (CHECK.test(part)) return;
        if (helpers(part).some((h) => checking(files).has(h))) return;   // a helper that itself checks something
        add('noCheck', f, f.line(start + k.index), { id: key, detail: [`in ${f.cls}.${m[1]}`, ...(/\/\/[^\n]*\b(?:Assertion\.|Assert\.|assert\w+\()/.test(f.raw.slice(start + from, start + to)) ? ['its check is commented out'] : [])] });
      });
    }
    // a check that compares the element object itself with a text: never equal
    for (const c of f.s.matchAll(/\bAssertion\.verifyEqual\s*\(\s*String\.valueOf\s*\(\s*(?:\w+\s*\.\s*)?(get\w+)\s*\(\s*\)\s*\)\s*,/g)) {
      if (fieldsByGetter.has(c[1]) && !new RegExp(`\\b(?:String|boolean|Boolean|int)\\s+${c[1]}\\s*\\(`).test(files.map((x) => x.s).join('\n'))) add('neverPasses', f, f.line(c.index), { detail: [`${c[1]}() returns the element, not true/false`] });
    }
    for (const c of f.s.matchAll(/catch\s*\(([^)]*)\)\s*\{\s*\}/g)) add('emptyCatch', f, f.line(c.index));
    for (const c of f.s.matchAll(/\b(?:Thread\.sleep|putThreadSleep)\s*\(/g)) if (/\/(framework|tests?|features|pageObjects)\//i.test(f.rel) && !/\/(utils|common\/utils)\//.test(f.rel)) add('sleep', f, f.line(c.index));
  }
  for (const [id, ws] of where) { const t = new Set(ws.map((w) => w.test)); if (t.size > 1) add('sameId', ws[0].f, ws[0].line, { id, detail: ws.map((w) => `${w.test}:${w.line}`) }); }

  // ---- texts and test data used but not defined
  const props = walk(path.join(root, 'src'), /\.properties$/); const keysOf = (f) => new Set(fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => (/^\s*([^#!=:\s][^=:\s]*)\s*[=:]/.exec(l) || [])[1]).filter(Boolean));
  const dataFiles = props.filter((f) => /^TestData\w*\.properties$/i.test(path.basename(f))); const msgFiles = props.filter((f) => /^messages.*\.properties$/i.test(path.basename(f)));
  const union = (fsx) => { const s = new Set(); fsx.forEach((f) => keysOf(f).forEach((k) => s.add(k))); return s; };
  const missing = (fsx, re, what) => {
    if (!fsx.length) return; const have = union(fsx); const seen = new Set();
    for (const f of files) for (const c of f.s.matchAll(re)) if (!have.has(c[1]) && !seen.has(c[1])) { seen.add(c[1]); add('missingKey', f, f.line(c.index), { id: c[1], detail: [`not in any ${what} file`] }); }
  };
  missing(dataFiles, /TestData\.getProperty\(\s*"([^"]+)"\s*\)/g, 'TestData');
  missing(msgFiles, /MessageReader\.getMessage\(\s*"([^"]+)"\s*\)/g, 'messages');

  // ---- score: every point lost is shown
  const n = (r) => findings.filter((x) => x.rule === r).length;
  const score = []; const lose = (rule, max, share) => { if (n(rule)) score.push({ rule, count: n(rule), lost: Math.max(1, Math.min(max, Math.round(max * share))), max }); };
  lose('neverPasses', 15, n('neverPasses') / 3); lose('noCheck', 20, n('noCheck') / Math.max(1, markers) * 5); lose('conflict', 10, n('conflict') / 5);
  lose('missingKey', 15, n('missingKey') / 20); lose('repeated', 15, n('repeated') / 20); lose('sameId', 10, n('sameId') / 20);
  lose('emptyCatch', 5, n('emptyCatch') / 20); lose('sleep', 10, n('sleep') / Math.max(1, tests));
  const ORDER = Object.keys(RULES);
  findings.sort((a, b) => ORDER.indexOf(a.rule) - ORDER.indexOf(b.rule) || a.file.localeCompare(b.file) || a.line - b.line);
  findings.forEach((x, i) => { x.key = `F${i + 1}`; });
  CHECKING.delete(files);
  return { root, at: new Date().toISOString(), ms: Date.now() - t0, files: files.length, tests, markers, locators: decl.length, score: Math.max(0, 100 - score.reduce((a, b) => a + b.lost, 0)), scoreParts: score, groups, findings, rules: RULES };
}
/** Names of helper methods whose own body contains a check (so a marker that only calls them is not reported). */
const CHECKING = new WeakMap();
function checking(files) {
  if (CHECKING.has(files)) return CHECKING.get(files);
  const out = new Set(); const bodies = new Map();
  for (const f of files) {
    for (const m of f.s.matchAll(/(?:public|private|protected)\s+(?:static\s+)?[\w<>[\], ]+?\s+(\w+)\s*\([^)]*\)\s*(?:throws [\w, .]+)?\{/g)) {
      if (['main', 'failTestCases', 'startTestFromProperty'].includes(m[1])) continue;
      const b = f.s.slice(m.index + m[0].length, blockEnd(f.s, m.index + m[0].length)); bodies.set(m[1], `${bodies.get(m[1]) || ''}\n${b}`);
    }
  }
  for (const [k, b] of bodies) if (/\bAssertion\.\w+|\bAssert\.\w+|\bassert\w+\s*\(/.test(b)) out.add(k);
  let grew = true; while (grew) { grew = false; for (const [k, b] of bodies) if (!out.has(k) && [...b.matchAll(/(\w+)\s*\(/g)].some((x) => out.has(x[1]))) { out.add(k); grew = true; } }
  CHECKING.set(files, out); return out;
}

const RULES = {
  neverPasses: { risk: 'high', title: 'Check that can never pass', why: 'It compares the screen element itself with a text such as "True". They are never equal, so this check fails on every run, whatever the app does.', todo: 'Compare whether the element is displayed, for example String.valueOf(isDisplayed(element, 10)).' },
  noCheck: { risk: 'high', title: 'Test case with no check', why: 'The report starts this test case, but nothing is checked before the next one starts. Its result says nothing about the app.', todo: 'Add the check the test case expects, or remove the marker.' },
  conflict: { risk: 'high', title: 'One locator, several different elements', why: 'One class uses exactly the same locator for elements with different names. If they really are different elements, some checks read the wrong one and can still pass.', todo: 'Check the screen on a device and correct the wrong ones. The Doctor does not merge these.' },
  missingKey: { risk: 'high', title: 'Text or test data that does not exist', why: 'The test asks for a key that is in none of the project\'s files, so it compares with nothing or stops.', todo: 'Add the key with its confirmed value, or correct its name.' },
  repeated: { risk: 'medium', title: 'Locator declared 3 times or more', why: 'When the app changes, every copy has to be found and changed. One missed copy breaks tests.', todo: 'Declare it once in CommonPageObj and use it from there. The Doctor can do this and prove it.' },
  sameId: { risk: 'medium', title: 'Test case ID in more than one test', why: 'Two tests report the same ID, so one result can hide the other.', todo: 'Keep the ID in one test.' },
  emptyCatch: { risk: 'medium', title: 'Error thrown away', why: 'The error is caught and ignored, so a failure leaves no trace.', todo: 'Report it or let it fail.' },
  sleep: { risk: 'low', title: 'Fixed wait', why: 'It always waits the full time, yet is still too short on a slow phone.', todo: 'Wait for the element instead.' },
};

module.exports = { scanDoctor, locators, readProject, RULES, strip, walk };
