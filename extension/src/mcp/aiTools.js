'use strict';
/**
 * MCP tools for AI-first script generation with GitHub Copilot Chat (agent mode), in IntelliJ and VS Code (C63, D45).
 *
 * Copilot writes the Java; these tools give it everything the agent knows so the result fits the team's framework:
 *   generation_context  the cases, how each step was understood, the best locators per element, the team's style,
 *                       where the code must go, an example team test, and the rules (never invent values, PIN via data…)
 *   case_script         where a case's script is now (file, line, method, its code) and whether it is a draft
 * Still read-only: Copilot edits files in the editor, where the person sees every change.
 */
const fs = require('fs');
const path = require('path');
const { CaseStore } = require('../import/caseStore');
const { LocatorRepo } = require('../gen/locatorRepo');
const U = require('../gen/understand');
const SCRIPTS = require('../gen/scriptIndex');
const REVIEWER = require('../review/reviewer');
const { ReviewStore } = require('../review/workSession');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/** A value with an unfilled server template ("label{{ index + 1 }}") never matches on the phone: offer a "starts with" XPath on its fixed part. */
function usable(loc) {
  if (!/\{\{/.test(String(loc.value))) return loc;
  const prefix = String(loc.value).split('{{')[0].trim();
  if (!prefix) return null;
  const attr = loc.strategy === 'accessibilityId' ? '@content-desc' : (/text/i.test(loc.strategy) ? '@text' : '@content-desc');
  return { strategy: 'xpath', value: `//*[starts-with(${attr}, '${prefix.replace(/'/g, '')}')]`, verified: false,
    note: `The app numbers this element (${loc.value}); use the first match or index it in the test.` };
}

const RULES = [
  'Write Java + Appium + TestNG code that follows the TEAM STYLE below exactly: same packages, base classes, helper calls, assertion calls, test data reader, login statement, naming and @Test attributes.',
  'Put each test method in the team test class for the module ("targets.testClass"); add page-object elements to "targets.pageObject" and reusable steps to "targets.feature" when those files exist. Never create a second class for a module that already has one.',
  'Start every test method with the Javadoc "/**\\n * <case id> - <case title>\\n */" so the agent can link the case to its script.',
  'Use ONLY values written in the test case (steps, test data, expected result). Never invent numbers, texts, amounts, accounts or messages.',
  'Reuse locators: before declaring an element, look in CommonPageObj and the existing page objects. When "elements" gives "declaredAs" (Class.field), use that field through its getter (e.g. CommonPageObj.getX()) and do not declare it again. A locator needed in more than 2 places belongs in CommonPageObj, and every use goes through CommonPageObj.getX(). If CommonPageObj cannot be changed here, say so in the Javadoc instead of copying the locator.',
  'PINs, passwords and OTPs: never as literals. Read them through the team test data reader (e.g. TestData.getProperty("...")) or an env: reference; the OTP comes from the OTP flow, never hard-coded.',
  'Locators: prefer the ones listed under "elements" (verified first: id > accessibility id > xpath). If an element has no locator, do not guess: leave the test switched off with @Test(enabled = false) and list what is missing in the Javadoc under "DRAFT (will not run until resolved):".',
  'Never tap Pay/Confirm/Send for real money movements unless the test case says so and uses test data; never disable TLS or certificate checks.',
  'If any step is unclear, keep the method as a DRAFT (enabled = false) with the open question in the Javadoc instead of guessing.',
  'Reuse before writing: "reusableMethods" lists the methods the project already has (per class). Call them instead of writing the same steps again; never copy a method. The agent’s Reviewer flags copied code, duplicate locators and invented locators before your change is kept.',
  'When done, compile with: mvn -q test-compile (in the project folder) and fix compile errors. Do not run tests on devices from the chat; use the agent\'s Run tests screen.',
];

function moduleClassName(module) {
  return String(module || 'General').replace(/[^A-Za-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('') || 'General';
}

function findFile(files, names) {
  const want = names.map((n) => n.toLowerCase());
  return files.find((f) => want.includes(path.basename(f, '.java').toLowerCase())) || null;
}

/** first @Test method of a team class (team-written, outside the agent's block), max 60 lines */
function exampleTest(file) {
  let ls; try { ls = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch { return null; }
  let inBlock = false;
  for (let i = 0; i < ls.length; i++) {
    if (/>>> Mobile Automation Agent: generated tests/.test(ls[i])) inBlock = true;
    if (/<<< Mobile Automation Agent: end of generated tests/.test(ls[i])) { inBlock = false; continue; }
    if (inBlock || !/@Test\b/.test(ls[i])) continue;
    let depth = 0; let started = false; let body = false; const out = [];
    for (let j = i; j < Math.min(ls.length, i + 60); j++) {
      out.push(ls[j]);
      if (!body && /\bvoid\s+\w+\s*\(/.test(ls[j])) body = true;      // braces in @Test(groups = {...}) do not count
      if (body) for (const ch of ls[j]) { if (ch === '{') { depth += 1; started = true; } if (ch === '}') depth -= 1; }
      if (started && depth <= 0) return out.join('\n');
    }
    return out.join('\n');
  }
  return null;
}

function methodCode(file, line) {
  let ls; try { ls = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch { return null; }
  let start = line - 1;
  while (start > 0 && !/^\s*\/\*\*/.test(ls[start]) && line - start < 40) start -= 1;
  let depth = 0; let started = false; const out = [];
  for (let j = start; j < Math.min(ls.length, line + 120); j++) {
    out.push(ls[j]);
    if (j >= line - 1) for (const ch of ls[j]) { if (ch === '{') { depth += 1; started = true; } if (ch === '}') depth -= 1; }
    if (started && depth <= 0) break;
  }
  return out.join('\n');
}

function aiTools({ store, client }) {
  const caseOf = (id, caseId) => {
    const tc = Object.values(new CaseStore(store.dir(id)).load().cases).find((c) => c.id === caseId || c.key === caseId);
    if (!tc) throw new Error(`No test case ${caseId} for ${id}.`);
    return tc;
  };
  const scriptOf = (c, root, tc, index) => {
    const map = readJson(path.join(store.dir(c.id || ''), 'automation.json'), {});
    const s = SCRIPTS.scriptFor(index, map[tc.key], tc.id);
    if (s.state === 'ready' || s.state === 'draft') {
      return { state: s.state, file: s.rel, line: s.line, class: s.cls, method: s.method, code: methodCode(path.join(root, s.rel), s.line) };
    }
    return { state: s.state };
  };

  return [
    { name: 'generation_context',
      description: 'EVERYTHING needed to write (or fix) the automated test scripts for some test cases in the client\'s team framework: the team style, where each test must go, an example team test, each case with its steps understood and the best known locators per element, open questions, the current script if one exists, and the rules to follow. Call this first, then edit the Java files it names.',
      inputSchema: { type: 'object', properties: { client: { type: 'string' }, ids: { type: 'array', items: { type: 'string' }, description: 'test case ids, e.g. ["TC_02","TC_12"] (max 15)' } }, required: ['client', 'ids'] },
      run({ client: id, ids }) {
        const c = client(id);
        const root = c.framework && c.framework.path;
        if (!root || !fs.existsSync(root)) throw new Error(`${c.name} has no automation project on this computer. Upload it on the agent's Automation framework screen.`);
        const dir = store.dir(id);
        const style = readJson(path.join(dir, 'style.json'), null);
        const answers = readJson(path.join(dir, 'answers.json'), { client: {}, cases: {} });
        const repo = new LocatorRepo(dir); const db = repo.load();
        const index = SCRIPTS.createIndex(root);
        const files = index.files;
        const rel = (f) => (f ? path.relative(root, f).split(path.sep).join('/') : null);
        const list = (ids || []).slice(0, 15);
        const cases = list.map((cid) => {
          const tc = caseOf(id, cid);
          const a = U.analyzeCase(tc, { client: answers.client, case: answers.cases[tc.key] || {} }, {});
          const targets = [...new Set([...a.preconditions, ...a.steps, ...a.checks].map((s) => s.target).filter(Boolean))].slice(0, 25);
          const elements = targets.map((t) => {
            const best = repo.match(t, { db }).slice(0, 2).map((m) => { const e = db.elements[m.key]; return { name: e.name, screen: e.screen, score: Math.round(m.score * 100) / 100, ...(e.field ? { declaredAs: e.field } : {}),
              locators: (e.strategies || []).filter((s) => !s.broken).map((s) => usable({ strategy: s.strategy, value: s.value, verified: !!s.verified })).filter(Boolean).slice(0, 3) }; });
            return { target: t, matches: best };
          });
          const mod = moduleClassName(tc.fields.module);
          const sfx = (style && style.naming) || { pageSuffix: 'PageObj', featureSuffix: 'Feature', testSuffix: 'Test' };
          const testFile = findFile(files, [`${mod}${sfx.testSuffix || 'Test'}`, `${mod}Test`, `${mod}sTest`]);
          return {
            id: tc.id, title: tc.fields.title || tc.fields.description || '', module: tc.fields.module || '', subModule: tc.fields.subModule || '',
            preconditions: tc.fields.preconditions || '', steps: tc.steps, testData: tc.fields.testData || '', expected: tc.fields.expected || '',
            understood: [...a.preconditions, ...a.steps].map((s) => ({ text: s.text, action: s.action, target: s.target, value: s.value === undefined ? undefined : (/pin|password|otp/i.test(s.target || '') ? '(secret: use the test data reader)' : s.value) })),
            checks: a.checks.map((k) => ({ text: k.text, action: k.action, target: k.target, value: k.value })),
            questions: a.questions.map((q) => q.text),
            elements,
            targets: {
              testClass: rel(testFile) || `${(style && style.sourceRoot) || 'src/test/java'}/${String((style && style.packages && style.packages.tests) || 'tests').split('.').join('/')}/${mod}${sfx.testSuffix || 'Test'}.java (new)`,
              pageObject: rel(findFile(files, [`${mod}${sfx.pageSuffix || 'PageObj'}`, `${mod}PageObject`, `${mod}PageObj`])),
              feature: rel(findFile(files, [`${mod}${sfx.featureSuffix || 'Feature'}`])),
            },
            currentScript: scriptOf({ id }, root, tc, index),
            exampleTeamTest: testFile ? exampleTest(testFile) : null,
          };
        });
        // D64 compact context (it is read by Copilot on every request): class NAMES, not paths; no import table
        const kind = (re) => files.filter((f) => re.test(path.basename(f))).map((f) => path.basename(f, '.java'));
        // methods the project already has, so Copilot reuses them (names only), for the classes these cases touch + shared ones
        const words = [...new Set(cases.flatMap((x) => [moduleClassName(x.module), x.targets.pageObject, x.targets.feature].filter(Boolean).map((v) => path.basename(String(v), '.java').replace(/(PageObj|PageObject|Feature|Page)$/, '').toLowerCase())))].filter((w) => w.length > 2);
        const related = (b) => /^Common|Utils?$|Helper$/.test(b) || words.some((w) => b.toLowerCase().includes(w));
        const reusableMethods = {}; let n = 0;
        for (const f of files.filter((x) => /(Page(Obj|Object)?|Feature|Common\w*|Utils?|Helper)\.java$/.test(path.basename(x)) && related(path.basename(x, '.java')))) {
          if (n >= 250) break;
          let names = []; try { names = [...new Set(REVIEWER.methodsIn(fs.readFileSync(f, 'utf8')).map((m) => m.name))]; } catch { /* unreadable */ }
          if (names.length) { reusableMethods[path.basename(f, '.java')] = names.slice(0, 50); n += names.length; }
        }
        let teamStyle = style || 'not learned yet — read 2-3 existing test classes in the project and copy their style';
        if (style) { const { imports, evidence, ...rest } = style; teamStyle = { ...rest, imports: 'copy the imports of exampleTeamTest / the class you edit (full import table left out to save tokens)' }; }
        return { client: c.name, project: root, rules: RULES, reusableMethods,
          projectClasses: { pageObjects: kind(/Page(Obj|Object)?\.java$/), features: kind(/Feature\.java$/), tests: kind(/Test\.java$/), note: 'class names; use case_script / search to open one' },
          teamStyle, cases };
      } },
    { name: 'review_changes',
      description: 'The agent’s Reviewer on the work that is waiting for review (what changed in the client’s project since the agent copied it, e.g. before you started writing): per file the problems — framework rules, secrets, invented locators, duplicate locators, copied methods, negative login tests that log in with the right PIN, removed team code, tests without a case id — each with a suggested fix. Read-only. Call it after writing code and correct what it reports (ask the person first).',
      inputSchema: { type: 'object', properties: { client: { type: 'string' } }, required: ['client'] },
      run({ client: id }) {
        const c = client(id); const root = c.framework && c.framework.path;
        if (!root || !fs.existsSync(root)) throw new Error(`${c.name} has no automation project on this computer.`);
        const rs = new ReviewStore(store.dir(id)); const s = rs.open(root)[0];
        if (!s) return { note: 'No work is waiting for review. In the agent, "Generate with AI (Copilot)" copies the project first; or use review_project to check the whole project.' };
        const changes = rs.changes(s.id);
        const db = new LocatorRepo(store.dir(id)).load(); const known = new Set(); for (const e of Object.values(db.elements || {})) for (const st of e.strategies || []) known.add(st.value);
        const r = REVIEWER.review({ changes, existing: rs.unchanged(s.id, changes), known, origin: s.origin });
        return { review: s.label, since: s.createdAt, verdict: r.verdict, files: changes.map((x) => ({ path: x.path, status: x.status })), findings: r.findings,
          next: 'Correct the "block" findings (or undo those files), check the "warn" ones with the person, then the person keeps the changes on the agent’s Reviewer page.' };
      } },
    { name: 'review_project',
      description: 'The Reviewer on the WHOLE existing project (not only new work): framework rules, secrets in files, locators declared in several classes, copied methods, negative login tests that log in with the right PIN, tests without a case id. Read-only; correct findings only when the person asks, one at a time.',
      inputSchema: { type: 'object', properties: { client: { type: 'string' }, max: { type: 'number', description: 'most findings to return (default 150)' } }, required: ['client'] },
      run({ client: id, max }) {
        const c = client(id); const root = c.framework && c.framework.path;
        if (!root || !fs.existsSync(root)) throw new Error(`${c.name} has no automation project on this computer.`);
        const files = Object.entries(require('../review/workSession').projectFiles(root)).filter(([r]) => /^src\//.test(r) || /\.(xml|properties)$/i.test(r))
          .map(([r, abs]) => ({ path: r, content: fs.readFileSync(abs, 'utf8') }));
        return REVIEWER.audit(files, { max: Math.min(Number(max) || 150, 500) });
      } },
    { name: 'case_script',
      description: 'Where the automated test script of one test case is: file, line, class, method, whether it is a DRAFT (@Test(enabled = false)), and its current code.',
      inputSchema: { type: 'object', properties: { client: { type: 'string' }, id: { type: 'string' } }, required: ['client', 'id'] },
      run({ client: id, id: cid }) {
        const c = client(id);
        const root = c.framework && c.framework.path;
        if (!root || !fs.existsSync(root)) throw new Error(`${c.name} has no automation project on this computer.`);
        const tc = caseOf(id, cid);
        return { id: tc.id, ...scriptOf({ id }, root, tc, SCRIPTS.createIndex(root)) };
      } },
  ];
}

module.exports = { aiTools, RULES };
