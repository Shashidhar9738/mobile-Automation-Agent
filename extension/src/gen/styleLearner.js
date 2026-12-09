'use strict';
/**
 * Learns the "house style" of an existing automation framework (chunk C26, second half) from its own code,
 * so new scripts look like a team member wrote them. Nothing is hard-coded for one client: every template
 * below is the most frequent shape found in the project's page objects, features and tests.
 *
 * Learned (all editable by a person, stored as style.json per client):
 *  - where classes go, base classes, naming (prefix/suffix, method-name case)
 *  - page-object shape: constructor body, @Getter placement, field modifiers, locator annotation and XPath shape
 *  - helper calls for tap / type / read text / is-visible (from the utility class the tests use)
 *  - test shape: @Test attributes, session guard, "start test case" statement, else-branch, assertion forms
 *  - where test-case ids, expected messages and test data live (properties files) and how they are read
 *  - the login call the tests already use
 */
const fs = require('fs');
const path = require('path');
const { parseJava, stripComments, matchBracket, skipString, splitTopLevel } = require('../core/javaParse');

const STYLE_VERSION = 1;

// ---------------------------------------------------------------- small helpers

const count = (map, k, n = 1) => { if (k !== undefined && k !== null && k !== '') map.set(k, (map.get(k) || 0) + n); };
const best = (map) => { let k = null; let v = -1; for (const [a, b] of map) if (b > v) { k = a; v = b; } return k; };
const ranked = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]);
const ws = (s) => String(s).replace(/\s+/g, ' ').trim();
const literalsIn = (s) => { const out = []; const re = /"((?:[^"\\]|\\.)*)"/g; let m; while ((m = re.exec(s))) out.push(m[1]); return out; };
const shapeOf = (s) => ws(s.replace(/"(?:[^"\\]|\\.)*"/g, '§'));

/** Prefer an attribute set that covers Android AND iOS (content-desc + name/label) when it is common enough. */
function crossPlatform(map, fallback) {
  const top = ranked(map); if (!top.length) return fallback;
  const both = top.find(([k]) => /content-desc|text|resource-id/.test(k) && /(^|\|)(name|label|value)(\||$)/.test(k));
  return both && both[1] >= top[0][1] * 0.5 ? both[0] : top[0][0];
}

function readProps(file) {
  const keys = new Set();
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([^#!\s][^=:]*?)\s*[=:]/.exec(line);
      if (m) keys.add(m[1].replace(/\\(.)/g, '$1').trim());
    }
  } catch { /* unreadable */ }
  return keys;
}

/** Split a block body into simple statements (recursing into nested blocks). */
function statements(body) {
  const out = []; let cur = ''; let i = 0; let depth = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === '"' || c === '\'') { const j = skipString(body, i); cur += body.slice(i, j); i = j; continue; }
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (c === '{' && depth === 0) {
      const e = matchBracket(body, i);
      out.push(...statements(body.slice(i + 1, e)));
      cur = ''; i = e + 1; continue;
    }
    if (c === ';' && depth === 0) { if (cur.trim()) out.push(ws(cur)); cur = ''; i++; continue; }
    cur += c; i++;
  }
  return out;
}

/** `if (!flag) { ... } else { ... }` at the top of a test body. */
function guardOf(body) {
  const b = body.trim();
  const m = /^if\s*\(\s*!\s*([A-Za-z_$][\w$]*)\s*\)\s*\{/.exec(b);
  if (!m) return null;
  const open = b.indexOf('{', m.index + m[0].length - 1);
  const close = matchBracket(b, open);
  const rest = b.slice(close + 1).trim();
  const em = /^else\s*\{/.exec(rest);
  let elseBody = null;
  if (em) { const o = rest.indexOf('{'); elseBody = rest.slice(o + 1, matchBracket(rest, o)); }
  return { flag: m[1], ifBody: b.slice(open + 1, close), elseBody };
}

/** Find `name(` in s; returns {start, end, args} of the call (end = index after ')'). */
function findCall(s, name) {
  const re = new RegExp(`(?:\\b[A-Za-z_$][\\w$]*\\.)?\\b${name}\\s*\\(`, 'g'); let m;
  while ((m = re.exec(s))) {
    const open = m.index + m[0].length - 1;
    const close = matchBracket(s, open);
    return { start: m.index, end: close + 1, text: s.slice(m.index, close + 1), args: splitTopLevel(s.slice(open + 1, close)).map((x) => x.trim()) };
  }
  return null;
}

// ---------------------------------------------------------------- learner

/**
 * @param root  framework folder
 * @param scan  result of scanFramework(root)
 * @returns style object (see module comment) with `evidence` explaining where each choice came from
 */
function learnStyle(root, scan) {
  const conv = scan.conventions || {};
  const evidence = {};
  const files = new Map();
  const load = (rel) => {
    if (!files.has(rel)) {
      let src = null; try { src = fs.readFileSync(path.join(root, rel), 'utf8'); } catch { /* gone */ }
      files.set(rel, src ? { rel, src, j: parseJava(src) } : null);
    }
    return files.get(rel);
  };
  const classes = (scan.classes || []).filter((c) => c.type);
  const byName = new Map(classes.map((c) => [c.type.name, c]));
  const has = (c, r) => (c.roles || []).includes(r);
  const tests = classes.filter((c) => has(c, 'test')).map((c) => ({ c, f: load(c.file) })).filter((x) => x.f);
  const pageCls = classes.filter((c) => has(c, 'pageObject') && !has(c, 'test'));
  const featureCls = classes.filter((c) => has(c, 'feature'));

  // ----- packages / naming
  const pkgCount = new Map(); tests.forEach(({ c }) => count(pkgCount, c.package));
  const prefix = (conv.naming && conv.naming.classPrefix ? String(conv.naming.classPrefix).split(/[ /(]/)[0] : '') || '';
  const firstWord = (s) => String(s || '').split(/[ (]/)[0];
  const pageSuffix = firstWord(conv.naming && conv.naming.pageObjectSuffix) || 'Page';
  const featureSuffix = firstWord(conv.naming && conv.naming.featureSuffix) || 'Feature';
  const testSuffix = firstWord(conv.naming && conv.naming.testSuffix) || 'Test';
  const packages = { tests: best(pkgCount) || conv.testPackage, pageObjects: conv.pageObjectPackage, features: conv.featurePackage };
  evidence.packages = `New tests go to ${packages.tests} (where most of your tests are: ${pkgCount.get(packages.tests) || 0}).`;

  // ----- page objects (learned only from the package new pages go to)
  const pages = pageCls.filter((c) => c.package === packages.pageObjects && !/^(Common|Base|Shared)/.test(c.type.name)).map((c) => ({ c, f: load(c.file) })).filter((x) => x.f);
  const ctorBodies = new Map(); const classGetter = { yes: 0, no: 0 }; const fieldGetter = { yes: 0, no: 0 };
  const fieldMods = new Map(); const fieldTypes = new Map(); const annForms = new Map();
  const xpathAttrs = { access: new Map(), text: new Map(), id: new Map() };
  const imports = new Map();                      // simple name -> Map(fqn -> n) over the whole project
  for (const { f } of [...tests, ...pages, ...classes.filter((c) => !has(c, 'test')).map((c) => ({ f: load(c.file) })).filter((x) => x.f)]) {
    for (const imp of f.j.imports) { const sn = imp.split('.').pop(); if (sn === '*') continue; if (!imports.has(sn)) imports.set(sn, new Map()); count(imports.get(sn), imp); }
  }
  for (const { c, f } of pages) {
    const ctor = f.j.methods.find((m) => m.constructor);
    if (ctor) count(ctorBodies, ws(ctor.body));
    const src = stripComments(f.src);
    const classDecl = src.slice(0, src.indexOf(`class ${c.type.name}`));
    const classLevelGetter = /@Getter\b/.test(classDecl.slice(classDecl.lastIndexOf(';')));
    classLevelGetter ? classGetter.yes++ : classGetter.no++;
    for (const fd of f.j.fields) {
      const loc = fd.annotations.filter((a) => /FindBy|FindAll|FindBys/.test(a.name));
      if (!loc.length) continue;
      fd.annotations.some((a) => a.name === 'Getter') ? fieldGetter.yes++ : fieldGetter.no++;
      count(fieldMods, [fd.visibility, fd.static ? 'static' : ''].filter((x) => x && x !== 'package').join(' '));
      count(fieldTypes, fd.type);
      count(annForms, loc.map((a) => `${a.name}:${Object.keys(a.args).sort().join(',')}`).sort().join(' + '));
      for (const a of loc) {
        if (!a.args.xpath || a.name !== 'FindBy') continue;       // platform-neutral XPaths only
        // which attributes are tried together for one value, e.g. content-desc + name (Android + iOS)
        const alts = a.args.xpath.split(/\s*\|\s*/);
        const byVal = new Map();
        for (const alt of alts) {
          const m = /^\/\/\*\[@([\w-]+)=(['"])(.*)\2\]$/.exec(alt.trim());
          if (m) { if (!byVal.has(m[3])) byVal.set(m[3], []); byVal.get(m[3]).push(m[1]); }
        }
        // one vote per field: the attribute set tried for its first value
        for (const attrs of [...byVal.values()].slice(0, 1)) {
          const key = [...new Set(attrs)].join('|');
          if (attrs.includes('content-desc') || (attrs.includes('name') && !attrs.includes('text'))) count(xpathAttrs.access, key);
          if (attrs.includes('text')) count(xpathAttrs.text, key);
          if (attrs.includes('resource-id')) count(xpathAttrs.id, key);
        }
      }
    }
  }
  const annForm = best(annForms) || 'FindBy:xpath';
  evidence.xpathVotes = { accessibility: ranked(xpathAttrs.access).slice(0, 4), text: ranked(xpathAttrs.text).slice(0, 3) };
  const page = {
    baseClass: conv.pageBaseClass,
    constructorBody: best(ctorBodies),
    getter: classGetter.yes >= classGetter.no ? 'class' : (fieldGetter.yes > fieldGetter.no ? 'field' : 'none'),
    fieldModifiers: best(fieldMods) || 'private',
    fieldType: best(fieldTypes) || 'WebElement',
    annotation: annForm,
    xpath: {
      accessibility: crossPlatform(xpathAttrs.access, 'content-desc|name').split('|'),
      text: (best(xpathAttrs.text) || 'text').split('|'),
      id: (best(xpathAttrs.id) || 'resource-id').split('|'),
    },
  };
  evidence.page = `${pages.length} page objects in ${packages.pageObjects}: constructor "${page.constructorBody || '(none)'}", locators as ${annForm} (${annForms.get(annForm) || 0} fields), @Getter on the ${page.getter}, fields "${page.fieldModifiers} ${page.fieldType}".`;

  // ----- feature layer
  const feats = featureCls.filter((c) => c.package === packages.features);
  const featExtendsPage = feats.filter((f) => byName.has(f.type.extends) && has(byName.get(f.type.extends), 'pageObject')).length;
  const feature = { extendsPage: feats.length ? featExtendsPage >= feats.length / 2 : false };

  // ----- statements of all test methods
  const testMethods = [];
  for (const { f } of tests) for (const m of f.j.methods) if (m.annotations.some((a) => a.name === 'Test')) testMethods.push({ m, f });
  const allCalls = new Map();
  const callRe = /(?:\b([A-Za-z_$][\w$]*)\s*\.\s*)?\b([A-Za-z_$][\w$]*)\s*\(/g;
  const allStatements = [];
  for (const { m } of testMethods) for (const st of statements(m.body)) { allStatements.push(st); let k; const clean = st.replace(/"(?:[^"\\]|\\.)*"/g, '""'); while ((k = callRe.exec(clean))) count(allCalls, k[2]); }
  for (const c of feats) { const f = load(c.file); if (f) for (const m of f.j.methods) { let k; const clean = m.body.replace(/"(?:[^"\\]|\\.)*"/g, '""'); while ((k = callRe.exec(clean))) count(allCalls, k[2]); } }

  // ----- helper calls (tap/type/read/visible) from the utility class the tests use most
  const staticStar = new Map(); tests.forEach(({ f }) => f.j.staticImports.filter((s) => s.endsWith('.*')).forEach((s) => count(staticStar, s.slice(0, -2))));
  const helperRoles = { tap: null, type: null, read: null, visible: null };
  const helperCandidates = [];
  for (const [fqn] of ranked(staticStar)) {
    const sn = fqn.split('.').pop(); const c = byName.get(sn); if (!c) continue;
    const f = load(c.file); if (!f) continue;
    for (const m of f.j.methods.filter((x) => x.static && x.visibility === 'public')) helperCandidates.push({ cls: sn, fqn, m, uses: allCalls.get(m.name) || 0, star: true });
  }
  const paramTypes = (m) => splitTopLevel(m.params).map((p) => p.trim().split(/\s+/).slice(-2, -1)[0] || '');
  const pick = (role, test) => {
    const c = helperCandidates.filter((h) => test(h.m, paramTypes(h.m))).sort((a, b) => b.uses - a.uses)[0];
    if (c) helperRoles[role] = { cls: c.cls, fqn: c.fqn, name: c.m.name, params: paramTypes(c.m), uses: c.uses };
  };
  const elType = page.fieldType;
  pick('tap', (m, p) => /click|tap/i.test(m.name) && p[0] === elType && p.length <= 2 && (p.length === 1 || p[1] === 'String'));
  pick('type', (m, p) => /settext|sendkeys|entertext|typetext|^type$|^enter$/i.test(m.name) && p[0] === elType && p[1] === 'String' && p.length <= 3);
  pick('read', (m, p) => /^get_?text$/i.test(m.name) && p.length === 1 && p[0] === elType && m.returnType === 'String');
  pick('visible', (m, p) => /displayed|visible|shown/i.test(m.name) && m.returnType === 'boolean' && p[0] === elType && p.length <= 2 && (p.length === 1 || /^(long|int|Long|Integer)$/.test(p[1])));
  // overloads share a name: use the one with the number of arguments the tests pass most often
  for (const role of Object.keys(helperRoles)) {
    const h = helperRoles[role]; if (!h) continue;
    const arity = new Map();
    for (const st of allStatements) { let from = 0; let c; while ((c = findCall(st.slice(from), h.name))) { count(arity, c.args.filter(Boolean).length); from += c.end; } }
    const want = best(arity);
    const alt = helperCandidates.find((x) => x.cls === h.cls && x.m.name === h.name && paramTypes(x.m).length === want && paramTypes(x.m)[0] === elType);
    if (alt) h.params = paramTypes(alt.m);
  }
  // typical timeout passed to the visible helper
  if (helperRoles.visible && helperRoles.visible.params.length === 2) {
    const t = new Map();
    for (const st of allStatements) { const re = new RegExp(`\\b${helperRoles.visible.name}\\s*\\([^;]*?,\\s*(\\d+)\\s*\\)`, 'g'); let k; while ((k = re.exec(st))) count(t, k[1]); }
    helperRoles.visible.timeout = best(t) || '10';
  }
  // scrolling: a framework class with a public static no-argument scroll() (e.g. W3CActions.scroll()). When the
  // class sets its screen coordinates in a no-argument constructor, an instance is created first.
  for (const c of classes) {
    const m = (Array.isArray(c.publicMethods) ? c.publicMethods : []).find((x) => x.static && /^scroll$/i.test(x.name) && !String(x.params || '').trim());
    if (!m) continue;
    const f = load(c.file);
    const ctor = f && new RegExp(`public\\s+${c.type.name}\\s*\\(\\s*\\)`).test(f.src || '');
    helperRoles.scroll = { cls: c.type.name, fqn: `${c.package}.${c.type.name}`, name: m.name, params: [], uses: allCalls.get(m.name) || 0, init: ctor ? `new ${c.type.name}();` : null };
    break;
  }
  evidence.helpers = Object.entries(helperRoles).map(([r, h]) => (h ? `${r}: ${h.cls}.${h.name}(${h.params.join(', ')}) — used ${h.uses}×` : `${r}: not found`)).join('; ');

  // ----- properties files (id registry / expected messages / test data)
  const props = (scan.properties || []).map((p) => ({ file: p.file, keys: readProps(path.join(root, p.file)) }));
  const propsWith = (lits) => props.map((p) => ({ ...p, hits: lits.filter((l) => p.keys.has(l)).length })).filter((p) => p.hits > 0).sort((a, b) => b.hits - a.hits || b.keys.size - a.keys.size);

  // ----- test shape: guard, first statement (start test case), else branch
  const guardFlags = new Map(); const firstShapes = new Map(); const firstLits = [];
  for (const { m } of testMethods) {
    const g = guardOf(m.body); if (!g) continue; count(guardFlags, g.flag);
    const st = statements(g.ifBody)[0]; if (!st) continue;
    if (literalsIn(st).length === 1) { count(firstShapes, shapeOf(st)); firstLits.push(literalsIn(st)[0]); }
  }
  const guardFlag = testMethods.length && (guardFlags.size ? [...guardFlags.values()].reduce((a, b) => a + b, 0) >= testMethods.length / 2 : false) ? best(guardFlags) : null;
  const startShape = best(firstShapes);
  const registry = startShape ? propsWith(firstLits)[0] : null;
  const caseStart = startShape && registry && firstShapes.get(startShape) >= Math.min(3, Math.max(2, Math.ceil(testMethods.length / 2))) ? startShape.replace('§', '"{ID}"') : null;
  // else branch: normalise ids to {ID} and keep other literals
  const elseShapes = new Map();
  if (guardFlag && registry) {
    for (const { m } of testMethods) {
      const g = guardOf(m.body); if (!g || !g.elseBody) continue;
      const sts = statements(g.elseBody).map((st) => {
        let s = ws(st.replace(/"((?:[^"\\]|\\.)*)"/g, (all, v) => (registry.keys.has(v) ? '"{ID}"' : all)));
        s = s.replace(/"\{ID\}"(\s*,\s*"\{ID\}")+/g, '"{ID}"');
        return s;
      });
      count(elseShapes, sts.join(';\n'));
    }
  }
  const elseBranch = best(elseShapes);
  evidence.testShape = guardFlag
    ? `Tests run their steps only when "${guardFlag}" is false (${guardFlags.get(guardFlag)} of ${testMethods.length}); first statement "${caseStart}" with ids from ${registry ? registry.file : '?'}; otherwise: "${(elseBranch || '').replace(/\n/g, ' ')}".`
    : `${testMethods.length} test methods, no common guard.`;

  // ----- calls with one literal argument: expected-message reader and test-data reader
  const oneLit = new Map();                                 // callee -> {inAssert, other, lits[]}
  const assertCall = new Map();
  for (const st of allStatements) {
    const head = /^([A-Za-z_$][\w$.]*)\s*\(/.exec(st);
    const isAssert = head && /assert|verify/i.test(head[1]);
    if (isAssert) count(assertCall, head[1]);
    const re = /\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g; let k;
    while ((k = re.exec(st))) {
      if (!oneLit.has(k[1])) oneLit.set(k[1], { inAssert: 0, other: 0, lits: [] });
      const o = oneLit.get(k[1]); isAssert ? o.inAssert++ : o.other++; o.lits.push(k[2]);
    }
  }
  const readerFor = (filterFn) => {
    const cands = [...oneLit.entries()].filter(([callee, o]) => filterFn(callee, o)).map(([callee, o]) => {
      const pf = propsWith([...new Set(o.lits)]).filter((p) => !registry || p.file !== registry.file);
      return { callee, o, files: pf };
    }).filter((x) => x.files.length).sort((a, b) => (b.o.inAssert + b.o.other) - (a.o.inAssert + a.o.other));
    return cands[0] || null;
  };
  const msg = readerFor((c, o) => o.inAssert > o.other && !/getTestCase/.test(c));
  // language files (messages_en_QA / messages_ar_QA): new expected texts go to the default (English if present) file only
  let messages = null;
  if (msg) {
    const fam = msg.files.filter((p) => p.hits >= msg.files[0].hits * 0.5);
    const main = fam.find((p) => /_en([_.]|$)/i.test(path.basename(p.file))) || fam[0];
    messages = { reader: msg.callee, file: main.file, otherLanguages: fam.filter((p) => p !== main).map((p) => p.file), trueKey: main.keys.has('True') ? 'True' : null, falseKey: main.keys.has('False') ? 'False' : null };
  }
  const data = readerFor((c, o) => o.other >= o.inAssert && (!msg || c !== msg.callee) && !/getTestCase/.test(c));
  const testData = data ? { reader: data.callee, file: data.files[0].file } : null;
  evidence.properties = [registry && `test-case ids: ${registry.file}`, messages && `expected texts: ${messages.reader}(...) from ${messages.file}`, testData && `test data: ${testData.reader}(...) from ${testData.file}`].filter(Boolean).join('; ');

  // ----- assertion forms
  const mainAssert = best(assertCall);
  const boolForms = new Map(); const textForms = new Map();
  for (const st of allStatements) {
    const head = /^([A-Za-z_$][\w$.]*)\s*\(/.exec(st); if (!head || !/assert|verify/i.test(head[1])) continue;
    if (helperRoles.visible) {
      const c = findCall(st, helperRoles.visible.name);
      if (c) count(boolForms, ws(st.slice(0, c.start) + '{BOOL}' + st.slice(c.end)));
    }
    if (helperRoles.read && messages) {
      const c = findCall(st, helperRoles.read.name);
      if (c) {
        const rest = st.slice(0, c.start) + '{TEXT}' + st.slice(c.end);
        const re = new RegExp(`${messages.reader.replace('.', '\\.')}\\(\\s*"(?:[^"\\\\]|\\\\.)*"\\s*\\)`);
        if (re.test(rest)) count(textForms, ws(rest.replace(re, `${messages.reader}("{KEY}")`)));
      }
    }
  }
  // no visibility check in the tests yet: build one from the main assertion (it compares two texts)
  let bool = best(boolForms);
  if (!bool && mainAssert && /verifyEqual|assertEquals/i.test(mainAssert)) bool = `${mainAssert}(String.valueOf({BOOL}), "true")`;
  const assertions = { main: mainAssert, bool, textEquals: best(textForms) };
  evidence.assertions = `Visible checks: "${assertions.bool || 'n/a'}"; text checks: "${assertions.textEquals || 'n/a'}".`;

  // ----- @Test attributes and method names
  const groups = new Map(); let withPriority = 0; let upper = 0;
  for (const { m } of testMethods) {
    const a = m.annotations.find((x) => x.name === 'Test');
    if (/priority\s*=/.test(a.raw)) withPriority++;
    const g = /groups\s*=\s*\{?\s*"([^"]+)"/.exec(a.raw); if (g) count(groups, g[1]);
    if (/^[A-Z]/.test(m.name)) upper++;
  }
  const test = {
    baseClass: conv.testBaseClass,
    priority: withPriority >= testMethods.length / 2,
    groups: ranked(groups).map(([g]) => g),
    defaultGroup: best(groups),
    methodCase: upper >= testMethods.length / 2 ? 'pascal' : 'camel',
    guardFlag, caseStart, elseBranch,
  };

  // ----- login call already used by the tests (kept verbatim; a person can change it)
  const logins = new Map();
  for (const st of allStatements) {
    const h = /^([A-Za-z_$][\w$]*)\s*\(/.exec(st);
    // a re-login (PIN only, e.g. ReloginWithPin) is not a fresh login
    if (h && /log_?in/i.test(h[1]) && !/logout|another|first|without|after|relog/i.test(h[1]) && st.includes('(') && /\w\(.+\)/.test(st)
      && !/random|invalid|wrong|incorrect|unregistered|blocked/i.test(st)) count(logins, `${st};`);   // a negative test's login is not "the login"
  }
  // the login as a block: "if (!afterLogin) { login(...); } else { ReloginWithPin(Pin); }" — a fresh login the first
  // time, only the PIN afterwards. When the tests use such a block, generated tests use the same block.
  const blocks = new Map();
  for (const { f } of tests) {
    for (const m of stripComments(f.src).matchAll(/if\s*\(\s*!\s*(\w+)\s*\)\s*\{\s*([^;{}]*;)\s*\}\s*else\s*\{\s*([^;{}]*;)\s*\}/g)) {
      const first = m[2].trim(); const h = /^([A-Za-z_$][\w$]*)\s*\(/.exec(first);
      // a negative test's block (wrong / random PIN or number) is never "the login" the generated tests copy
      if (/random|invalid|wrong|incorrect|unregistered|blocked/i.test(first)) continue;
      if (h && /log_?in/i.test(h[1]) && !/logout|relog/i.test(h[1])) count(blocks, `if (!${m[1]}) {\n    ${first.replace(/\s+/g, ' ')}\n} else {\n    ${m[3].trim().replace(/\s+/g, ' ')}\n}`);
    }
  }
  const loginBlock = best(blocks);
  const loginStmt = loginBlock && blocks.get(loginBlock) >= 2 ? loginBlock : best(logins);
  const loginCallee = loginStmt ? /([A-Za-z_$][\w$]*)\s*\(/.exec(loginStmt.replace(/^if\s*\([^)]*\)\s*\{\s*/, ''))[1] : null;
  let loginStatic = null;
  if (loginCallee) {
    const im = new Map(); tests.forEach(({ f }) => f.j.staticImports.forEach((s) => { if (s.endsWith(`.${loginCallee}`) || s.endsWith('.*')) { const cls = s.replace(/\.[^.]+$/, ''); const c = byName.get(cls.split('.').pop()); if (c && load(c.file) && load(c.file).j.methods.some((x) => x.name === loginCallee && x.static)) count(im, `${cls}.*`); } }));
    loginStatic = best(im);
  }
  const login = loginStmt ? { statement: loginStmt, uses: logins.get(loginStmt) || blocks.get(loginStmt), staticImport: loginStatic, callee: loginCallee, block: loginStmt.startsWith('if') } : null;
  evidence.login = login ? `Login: ${login.statement} (used ${login.uses}× in your tests).` : 'No common login call found — login steps stay DRAFT.';

  // ----- driver field of the page base class (for "go back" and "text on screen")
  let driver = null;
  const pb = byName.get(page.baseClass);
  if (pb) { const f = load(pb.file); const d = f && f.j.fields.find((x) => /Driver$/.test(x.type) && x.static); if (d) driver = { owner: pb.type.name, field: d.name, ownerFqn: `${pb.package}.${pb.type.name}` }; }

  // ----- suites
  const suiteDir = (scan.suites && scan.suites[0] && scan.suites[0].file) ? path.posix.dirname(scan.suites[0].file.replace(/\\/g, '/')) : 'src/test/resources';

  const fqnOf = (simple) => { const m = imports.get(simple); if (m) return best(m); const c = byName.get(simple); return c ? `${c.package}.${simple}` : null; };
  const importMap = {};
  for (const sn of imports.keys()) importMap[sn] = fqnOf(sn);
  for (const c of classes) if (!importMap[c.type.name] && c.package) importMap[c.type.name] = `${c.package}.${c.type.name}`;

  return {
    styleVersion: STYLE_VERSION, learnedAt: new Date().toISOString(), source: 'learned',
    naming: { prefix, pageSuffix, featureSuffix, testSuffix },
    packages, page, feature, helpers: helperRoles, test, assertions, messages, testData,
    registry: registry ? { file: registry.file } : null,
    login, driver, suiteDir,
    sourceRoot: (pages[0] && pages[0].c.file.replace(/\\/g, '/').split(`/${packages.pageObjects.replace(/\./g, '/')}/`)[0]) || 'src/test/java',
    imports: importMap,
    evidence,
    gaps: [
      !helperRoles.tap && 'no tap/click helper found',
      !helperRoles.type && 'no type/setText helper found',
      !helperRoles.visible && 'no is-visible helper found',
      !caseStart && 'no common "start test case" statement found',
      !messages && 'no expected-message file found (expected texts will be written into the tests\' test data)',
    ].filter(Boolean),
  };
}

module.exports = { learnStyle, statements, guardOf, findCall, STYLE_VERSION };
