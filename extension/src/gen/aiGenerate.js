'use strict';
/**
 * AI-first script generation with GitHub Copilot (C64, D46).
 *
 * Copilot writes the Java. The agent gives it everything it knows (generation_context: cases, understood steps,
 * verified locators, team style, target classes, a real team test, rules), then checks what comes back before
 * anything is written:
 *   - only .java files under src/test/java; new files must not exist yet (or be the agent's own);
 *     existing team classes are never rewritten — Copilot's methods go into the agent's marked block
 *   - no secret literals (PIN / password / OTP digits), no TLS switches
 *   - every case keeps its "<id> - <title>" Javadoc, so the Test cases screen links it to its script
 * Then the project is compiled; compile errors go back to Copilot for up to two repair rounds.
 * Undo: new files are in .mobile-agent/generated.json and inserted blocks in merged.json, so "Start over" removes them.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { aiTools, RULES } = require('../mcp/aiTools');
const { BEGIN, END } = require('./mergeTeam');

const MAX_REPAIRS = 2;

function buildPrompt(ctx, group, current) {
  const cases = group.cases.map((c) => ({
    id: c.id, title: c.title, module: c.module, preconditions: c.preconditions, steps: c.steps, testData: c.testData, expected: c.expected,
    understood: c.understood, checks: c.checks, openQuestions: c.questions, elements: c.elements,
  }));
  const target = group.target;
  const exists = !!current;
  return [
    'You are writing automated mobile tests (Java + Appium + TestNG) for a team framework. Follow the RULES exactly.',
    '',
    'RULES:', ...ctx.rules.map((r, i) => `${i + 1}. ${r}`),
    `${ctx.rules.length + 1}. Answer ONLY with file blocks in this exact format (no other text before or after):`,
    '=== FILE: <path relative to the project, e.g. src/test/java/...> | MODE: <new|methods> ===',
    '<content>',
    '=== END FILE ===',
    '   MODE new = a complete new .java file (only for files that do not exist yet).',
    '   MODE methods = ONLY the new test methods (with their Javadoc and @Test) to add to an EXISTING class; put needed imports as plain "import ...;" lines at the top of that block.',
    '',
    'TEAM STYLE (learned from the project):', JSON.stringify(ctx.teamStyle, null, 1),
    '',
    'EXISTING CLASSES you can reuse (page objects / features / tests):', JSON.stringify(ctx.projectClasses, null, 1),
    '',
    group.example ? `EXAMPLE TEST WRITTEN BY THE TEAM (copy its structure: guard flag, reporting, login, assertions):\n${group.example}\n` : '',
    exists ? `TARGET CLASS ${target} ALREADY EXISTS. Use MODE methods for it. Its current content:\n${current.slice(0, 12000)}\n`
      : `TARGET CLASS ${target} does not exist yet: write it with MODE new (package from its path, extend the team test base class). If you need locators, add a new page object file with MODE new in the team's page-object package and style, or reuse an existing page object.`,
    '',
    'TEST CASES:', JSON.stringify(cases, null, 1),
  ].join('\n');
}

function parseBlocks(text) {
  const out = [];
  const re = /===\s*FILE:\s*(.+?)\s*\|\s*MODE:\s*(new|methods)\s*===\s*\n([\s\S]*?)\n?===\s*END FILE\s*===/g;
  let m;
  while ((m = re.exec(String(text)))) {
    let content = m[3].replace(/^```[a-z]*\n/, '').replace(/\n```\s*$/, '');
    out.push({ path: m[1].trim().replace(/\\/g, '/').replace(/^\.\//, ''), mode: m[2], content });
  }
  return out;
}

const SECRET = /(pin|password|passwd|otp|passcode)\w*\s*(=|,|\()\s*"\d{4,8}"/i;

/** Problems that make a block unusable (never written). */
function check(root, block, owned) {
  const p = block.path;
  if (!/^src\/test\/java\/.+\.java$/.test(p) || p.includes('..')) return `${p}: only Java files under src/test/java may be written.`;
  if (SECRET.test(block.content)) return `${p}: contains a PIN/password/OTP literal — secrets must come from test data.`;
  if (/setDefaultHostnameVerifier|TrustAllCerts|X509TrustManager|acceptInsecureCerts/i.test(block.content)) return `${p}: switches off certificate checks — not allowed.`;
  const abs = path.join(root, ...p.split('/'));
  if (block.mode === 'new' && fs.existsSync(abs) && !owned.has(p)) return `${p}: already exists and belongs to the team — only new methods may be added to it.`;
  if (block.mode === 'methods' && !fs.existsSync(abs)) return `${p}: does not exist, so methods cannot be added to it.`;
  return null;
}

/** Insert Copilot's methods into the agent's marked block of an existing class (whole lines, exact undo). */
function insertMethods(text, methods) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  let t = text.replace(/\r\n/g, '\n');
  const imports = []; const body = [];
  for (const l of methods.replace(/\r\n/g, '\n').split('\n')) (/^\s*import\s+[\w.*]+\s*;\s*$/.test(l) ? imports : body).push(l);
  const added = [];
  for (const imp of imports.map((s) => s.trim())) {
    if (t.includes(imp)) continue;
    const at = t.search(/^import\s/m);
    const pos = at >= 0 ? at : t.indexOf('\n', t.search(/^package\s/m)) + 1;
    t = `${t.slice(0, pos)}${imp}\n${t.slice(pos)}`; added.push(imp);
  }
  const code = body.join('\n').replace(/^\n+|\n+$/g, '').split('\n').map((l) => (l.trim() ? (/^ {4}/.test(l) ? l : `    ${l}`) : '')).join('\n');
  const b = t.indexOf(BEGIN); const e = b >= 0 ? t.indexOf(END, b) : -1;
  if (b >= 0 && e > b) {
    const lineStart = t.lastIndexOf('\n', e) + 1;
    t = `${t.slice(0, lineStart)}${code}\n\n${t.slice(lineStart)}`;
  } else {
    const close = t.lastIndexOf('}');
    const lineStart = t.lastIndexOf('\n', close) + 1;
    t = `${t.slice(0, lineStart)}${BEGIN}\n${code}\n${END}\n${t.slice(lineStart)}`;      // whole lines: "Start over" gives the file back exactly
  }
  return { text: t.replace(/\n/g, nl), addedImports: added };
}

/**
 * @param o.store   ClientStore   @param o.clientId   @param o.ids
 * @param o.complete (prompt, opts) => Promise<{text, model}>   — Copilot
 * @param o.compile  (root) => Promise<{ok, output}>
 * @param o.report   (message) => void
 */
async function aiGenerate(o) {
  const client = (id) => { const c = o.store.get(id); if (!c) throw new Error(`No client "${id}".`); return c; };
  const [contextTool] = aiTools({ store: o.store, client });
  const ctx = contextTool.run({ client: o.clientId, ids: o.ids });
  const root = ctx.project;
  const manifestPath = path.join(root, '.mobile-agent', 'generated.json');
  const mergedPath = path.join(root, '.mobile-agent', 'merged.json');
  const readJ = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };

  // one Copilot conversation per target class
  const groups = new Map();
  for (const c of ctx.cases) {
    const target = c.targets.testClass.replace(/ \(new\)$/, '');
    if (!groups.has(target)) groups.set(target, { target, cases: [], example: c.exampleTeamTest });
    groups.get(target).cases.push(c);
  }
  // fall back to an example from any team test when the target class is new
  const anyExample = ctx.cases.map((c) => c.exampleTeamTest).find(Boolean);

  const result = { at: new Date().toISOString(), client: o.clientId, ids: o.ids, model: null, written: [], rejected: [], missingIds: [], compile: null, rounds: 0 };
  const written = new Map();       // path -> { mode, original (for methods) }

  const apply = (blocks) => {
    const owned = new Set(Object.keys(readJ(manifestPath)));
    for (const b of blocks) {
      const problem = check(root, b, owned);
      if (problem) { result.rejected.push(problem); continue; }
      const abs = path.join(root, ...b.path.split('/'));
      if (b.mode === 'new') {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, b.content.endsWith('\n') ? b.content : `${b.content}\n`);
        const man = readJ(manifestPath); man[b.path] = crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex');
        fs.mkdirSync(path.dirname(manifestPath), { recursive: true }); fs.writeFileSync(manifestPath, JSON.stringify(man, null, 1));
        written.set(b.path, { mode: 'new' });
      } else {
        const prev = written.get(b.path);
        const before = prev && prev.original !== undefined ? prev.original : fs.readFileSync(abs, 'utf8');
        if (!fs.existsSync(`${abs}.agent-merge-backup`)) fs.writeFileSync(`${abs}.agent-merge-backup`, before);
        const r = insertMethods(before, b.content);
        fs.writeFileSync(abs, r.text);
        const merged = readJ(mergedPath); merged[b.path] = { addedImports: r.addedImports, from: 'copilot', kind: 'test', at: new Date().toISOString() };
        fs.writeFileSync(mergedPath, JSON.stringify(merged, null, 1));
        written.set(b.path, { mode: 'methods', original: before });
      }
    }
  };

  for (const g of groups.values()) {
    const abs = path.join(root, ...g.target.split('/'));
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (!g.example) g.example = anyExample;
    o.report(`Copilot is writing ${g.cases.map((c) => c.id).join(', ')} (${path.basename(g.target)})…`);
    const r = await o.complete(buildPrompt(ctx, g, current), { cache: false, justification: 'Mobile Automation Agent asks Copilot to write the automated test scripts for the test cases you chose.' });
    result.model = r.model;
    const blocks = parseBlocks(r.text);
    if (!blocks.length) { result.rejected.push(`Copilot's answer for ${path.basename(g.target)} had no file blocks.`); result.lastAnswer = String(r.text).slice(0, 2000); continue; }
    apply(blocks);
  }

  // compile; send errors back to Copilot to fix
  for (let round = 0; written.size && round <= MAX_REPAIRS; round++) {
    o.report(round ? `Compiling again after Copilot's fix (${round}/${MAX_REPAIRS})…` : 'Compiling the project…');
    result.compile = await o.compile(root);
    result.rounds = round;
    if (result.compile.ok || round === MAX_REPAIRS) break;
    const files = [...written.keys()].map((p) => `--- ${p} ---\n${fs.readFileSync(path.join(root, ...p.split('/')), 'utf8').slice(0, 15000)}`).join('\n\n');
    const fix = await o.complete([
      'The Java you wrote does not compile. Fix ONLY your code. Same RULES and answer format as before:',
      ...RULES.map((x, i) => `${i + 1}. ${x}`),
      'Answer with file blocks: "=== FILE: <path> | MODE: new ===" with the COMPLETE corrected content for files you created, or "MODE: methods" with ALL your corrected methods for an existing class (they replace your earlier methods).',
      '=== END FILE === closes each block.',
      '', 'COMPILER OUTPUT:', String(result.compile.output || '').slice(0, 6000), '', 'YOUR FILES NOW:', files,
    ].join('\n'), { cache: false, justification: 'Copilot fixes the compile errors in the test scripts it wrote.' });
    const blocks = parseBlocks(fix.text);
    if (!blocks.length) break;
    apply(blocks);
  }

  // which cases now have a script (Javadoc "<id> - ")
  const all = [...written.keys()].map((p) => fs.readFileSync(path.join(root, ...p.split('/')), 'utf8')).join('\n');
  result.missingIds = o.ids.filter((id) => !new RegExp(`\\*\\s+${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+-\\s`).test(all));
  result.written = [...written.entries()].map(([p, v]) => ({ path: p, mode: v.mode }));
  return result;
}

module.exports = { aiGenerate, parseBlocks, insertMethods, check, buildPrompt };
