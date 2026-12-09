'use strict';
/**
 * The Reviewer (D65): checks every change made to a client's project — by the rule-based generator, by Copilot,
 * by Framework Doctor or by adding self-healing — BEFORE it is accepted ("merged"). Rule-based and repeatable:
 * the same change always gets the same findings, so it can be trusted to gate AI output.
 *
 * Levels: block = must be corrected or undone before merging; warn = a person should look; info = for the record.
 */
const path = require('path');
const { lint } = require('../gen/lint');
const { stripComments } = require('../core/javaParse');
const SECRETS = require('../core/secretScan');
const { BEGIN, END } = require('../gen/mergeTeam');

// locator literals in Java: AppiumBy/By/MobileBy calls and @AndroidFindBy/@iOSXCUITFindBy/@FindBy annotations
const CALL_RE = /\b(?:AppiumBy|MobileBy|By)\.(id|xpath|accessibilityId|name|className|androidUIAutomator|iOSClassChain|iOSNsPredicateString|cssSelector)\(\s*"((?:[^"\\]|\\.)*)"/g;
const ANN_RE = /@(?:AndroidFindBy|iOSXCUITFindBy|FindBy)\s*\(([^)]*)\)/g;
const ANN_ARG_RE = /\b(id|xpath|accessibility|uiAutomator|iOSClassChain|iOSNsPredicate|className|name)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
const unq = (v) => v.replace(/\\(.)/g, '$1');

/** [{ value, strategy, line }] in a Java source. */
function locatorsIn(src) {
  const out = [];
  const lineAt = (i) => src.slice(0, i).split('\n').length;
  for (const m of src.matchAll(CALL_RE)) out.push({ strategy: m[1], value: unq(m[2]), line: lineAt(m.index) });
  for (const m of src.matchAll(ANN_RE)) for (const a of m[1].matchAll(ANN_ARG_RE)) out.push({ strategy: a[1], value: unq(a[2]), line: lineAt(m.index) });
  return out.filter((l) => l.value.trim());
}

/** Methods of a Java source: [{ name, line, body (normalised) , statements }]. Simple brace matching on comment-free code. */
function methodsIn(src) {
  // linear scan (no nested quantifiers: real projects made a backtracking pattern hang): "name(params) [throws X] {"
  // counts as a method when the text before the name (back to the previous ; { or }) is a declaration (a type, no "=", no "new")
  const code = stripComments(src).replace(/"(?:[^"\\\n]|\\.)*"/g, (s) => s.replace(/[{}();]/g, ' '));
  const out = []; const re = /\b(\w+)\s*\(([^()]*)\)\s*(?:throws\s[\w.,\s]*?)?\{/g;
  const SKIP = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'new', 'else', 'try', 'do']);
  let m; let lastEnd = 0;
  while ((m = re.exec(code))) {
    const name = m[1];
    if (SKIP.has(name) || m.index < lastEnd) continue;
    let k = m.index - 1; while (k >= 0 && !';{}'.includes(code[k])) k--;
    const head = code.slice(k + 1, m.index).trim();
    if (!head || /[=.(]|\bnew\b|\breturn\b/.test(head) || !/[\w>\]]$/.test(head)) continue;
    let depth = 0; let i = m.index + m[0].length - 1; const start = i;
    for (; i < code.length; i++) { if (code[i] === '{') depth++; else if (code[i] === '}' && --depth === 0) break; }
    const body = code.slice(start + 1, i).replace(/\s+/g, ' ').trim();
    out.push({ name, line: code.slice(0, m.index).split('\n').length, body, statements: (body.match(/;/g) || []).length });
    re.lastIndex = m.index + m[0].length;   // methods inside a method body are not looked for (lambdas/anonymous classes)
    lastEnd = i;
  }
  return out;
}

/** Line numbers of `after` that are new compared with `before` (multiset of trimmed lines). */
function addedLines(before, after) {
  const seen = new Map();
  for (const l of String(before || '').split(/\r?\n/)) { const k = l.trim(); seen.set(k, (seen.get(k) || 0) + 1); }
  const out = [];
  String(after || '').split(/\r?\n/).forEach((l, i) => { const k = l.trim(); const n = seen.get(k) || 0; if (n) seen.set(k, n - 1); else if (k) out.push({ line: i + 1, text: l }); });
  return out;
}
const removedLines = (before, after) => addedLines(after, before);
const LOGIN = require('./loginRules');

// where a framework-rule finding is in the file (lint reports per file): the first line that shows it
const LINT_AT = [[/Thread\.sleep/, /\bThread\.sleep\s*\(/], [/putThreadSleep/, /\bputThreadSleep\s*\(/], [/printStackTrace/, /\.printStackTrace\s*\(\s*\)/],
  [/finds elements directly/, /\bdriver\.findElements?\s*\(/], [/More than one assertion/, /Assert\.assert.*Assert\.assert/], [/combines several checks/, /Assert\.assert\w+\([^;]*(&&|\|\|)/],
  [/Test data written in code/, /\.enter\w+\(\s*"/], [/test-case marker/, /if\s*\(\s*!\s*sessionErrors/]];
/** Framework-rule findings of one file, each with the line it is on (when it can be found). Secrets are left to the secret check. */
function lintLines(file, content) {
  const lines = String(content).split(/\r?\n/);
  return lint([{ path: file, content }]).filter((x) => !/secret/i.test(x.text)).map((i) => {
    const hit = LINT_AT.find(([t]) => t.test(i.text));
    const n = hit ? lines.findIndex((l) => !/^\s*(\/\/|\*)/.test(l) && hit[1].test(l)) : -1;
    return { ...i, line: n >= 0 ? n + 1 : null };
  });
}

/** Lines inside the agent's own generated block (D40) are the agent's, not the team's. */
function insideAgentBlock(src) {
  const lines = String(src || '').split(/\r?\n/); const inside = new Set(); let on = false;
  lines.forEach((l, i) => { if (l.trim() === BEGIN.trim()) on = true; if (on) inside.add(l.trim()); if (l.trim() === END.trim()) on = false; });
  return inside;
}

/**
 * @param o.changes  [{ path, before, after }]  path relative to the project; before null = new file; after null = deleted
 * @param o.existing [{ path, content }]         the rest of the project (unchanged files), for duplicates and known locators
 * @param o.known    Set of locator values the agent knows (repository, recorded screens)
 * @param o.origin   'rules' | 'ai' | 'doctor' | 'healing' | 'manual'
 * @returns { verdict: 'pass'|'warn'|'block', findings: [{ file, line, level, rule, text, fix }], stats }
 */
function review(o) {
  const findings = []; const origin = o.origin || 'manual';
  const add = (file, line, level, rule, text, fix) => findings.push({ file, line: line || null, level, rule, text, fix: fix || '' });
  const changes = (o.changes || []).filter((c) => c && c.path && c.before !== c.after);
  const existing = (o.existing || []).filter((e) => !changes.some((c) => c.path === e.path));
  const java = (p) => /\.java$/i.test(p);

  // what the project already knew before this change: locator values and methods
  const teamLocators = new Map();   // value -> first { file, line }
  const teamMethods = new Map();    // normalised body -> { file, name, line }
  const noteFile = (file, src) => {
    for (const l of locatorsIn(src)) if (!teamLocators.has(l.value)) teamLocators.set(l.value, { file, line: l.line });
    for (const m of methodsIn(src)) if (m.statements >= 3 && !teamMethods.has(m.body)) teamMethods.set(m.body, { file, name: m.name, line: m.line });
  };
  for (const e of existing) if (java(e.path)) noteFile(e.path, e.content);
  for (const c of changes) if (java(c.path) && c.before) noteFile(c.path, c.before);
  const known = o.known || new Set();
  const names = new Map(existing.map((e) => [path.basename(e.path).toLowerCase(), e.path]));

  let added = 0; let removed = 0;
  for (const c of changes) {
    const after = c.after; const before = c.before;
    if (after == null) { add(c.path, null, origin === 'rules' ? 'info' : 'warn', 'deleted', 'The file was deleted.', 'Undo this file if it was not meant to go.'); continue; }
    const plus = addedLines(before, after); added += plus.length;
    const minus = before ? removedLines(before, after) : []; removed += minus.length;

    // R1 framework rules (the same checks the generator runs: no sleeps, no data in code, drafts disabled, …)
    // (the secret check below reports secrets with their line, so lint's general secret message is not repeated)
    // only what this change brought in: a rule the file already broke before belongs to the project review (audit)
    if (java(c.path)) {
      const was = new Set(before ? lintLines(c.path, before).map((x) => x.text) : []);
      for (const i of lintLines(c.path, after)) if (!was.has(i.text)) add(c.path, i.line, i.level === 'error' ? 'block' : 'warn', 'framework rule', i.text);
    }

    // R2 secrets on added lines
    const conf = /\.(properties|ya?ml|env|ini|cfg|conf|json)$/i.test(c.path); const xml = /\.xml$/i.test(c.path);
    for (const l of plus) {
      if (/secret-scan:\s*ignore/.test(l.text)) continue;
      for (const r of [...SECRETS.RULES, conf ? SECRETS.CONFIG_RULE : xml ? SECRETS.XML_RULE : SECRETS.CODE_RULE]) {
        const m = r.re.exec(l.text);
        if (m && !(r.ok && r.ok(m, l.text))) { add(c.path, l.line, 'block', 'secret', `Looks like a real ${r.name}. Secrets must come from env:NAME or the framework's test data, never from code.`, 'Replace the value with an env: reference.'); break; }
      }
    }
    if (!java(c.path)) continue;

    // R6 a new class whose name another file already has (ignoring case) = a parallel class
    if (!before && names.has(path.basename(c.path).toLowerCase())) add(c.path, 1, 'block', 'duplicate class', `A class with this name already exists: ${names.get(path.basename(c.path).toLowerCase())}.`, 'Add the code to the existing class instead of a second one.');

    // R3 + R4 locators: unknown ones, and ones another file already declares
    const newLines = new Set(plus.map((l) => l.line));
    const seenHere = new Set();
    for (const l of locatorsIn(after)) {
      if (!newLines.has(l.line) || seenHere.has(l.value)) continue; seenHere.add(l.value);
      const prev = teamLocators.get(l.value);
      if (prev && prev.file !== c.path) add(c.path, l.line, 'warn', 'duplicate locator', `This locator is already declared in ${prev.file}:${prev.line}.`, 'Reuse that element (its getter) instead of declaring it again; if 3 or more classes need it, move it to the common page object.');
      else if (!prev && !known.has(l.value)) add(c.path, l.line, 'warn', 'unknown locator', `"${l.value.slice(0, 90)}" (${l.strategy}) was never recorded on a screen and is not in the team's code — it may be invented.`, 'Capture the screen in the Screen analyzer, or link a known element.');
    }

    // R5 copied code: a new method with the same body as an existing one
    const newMethods = methodsIn(after).filter((m) => m.statements >= 3 && !(before && methodsIn(before).some((b) => b.body === m.body)));
    for (const m of newMethods) {
      const same = teamMethods.get(m.body);
      if (same) add(c.path, m.line, 'warn', 'copied code', `${m.name}() repeats ${path.basename(same.file, '.java')}.${same.name}() (${same.file}:${same.line}).`, `Call ${same.name}() instead of copying it.`);
    }
    // the same body twice inside this change
    const bodies = new Map();
    for (const m of newMethods) { if (bodies.has(m.body)) add(c.path, m.line, 'warn', 'copied code', `${m.name}() repeats ${bodies.get(m.body)}() in the same change.`, 'Keep one method and call it.'); else bodies.set(m.body, m.name); }

    // R7 existing (team) code removed — outside the agent's own block
    if (before) {
      const agent = insideAgentBlock(before);
      const gone = minus.filter((l) => !agent.has(l.text.trim()) && !/^(\/\/|\*|\/\*|import\b|[{}();]*$)/.test(l.text.trim()));
      if (gone.length) add(c.path, null, origin === 'rules' || origin === 'doctor' ? 'info' : 'warn', 'existing code removed', origin === 'doctor' ? `${gone.length} repeated declaration(s) replaced by the shared one — the Doctor proved every call stays the same, e.g. "${gone[0].text.trim().slice(0, 90)}".` : `${gone.length} line(s) of existing code were removed or changed, e.g. "${gone[0].text.trim().slice(0, 90)}".`, 'Open the comparison and check it was meant; undo the file otherwise.');
    }

    // R9 a negative login test that logs in with the RIGHT PIN when the app is already logged in
    const project = [...existing, ...changes.filter((x) => x.after != null).map((x) => ({ path: x.path, content: x.after }))];
    const had = new Set(before ? LOGIN.negativeLogins(before).map((x) => `${x.method}|${x.kind}`) : []);
    for (const n of LOGIN.negativeLogins(after, { projectFiles: project })) {
      if (had.has(`${n.method}|${n.kind}`)) continue;
      add(c.path, n.line, 'block', 'negative login', n.text, n.fix); if (n.correction) findings[findings.length - 1].autofix = true;
    }

    // R8 every new test names its test case (Javadoc "<id> - <title>" or a test-case marker)
    const raw = String(after).split(/\r?\n/);
    raw.forEach((l, i) => {
      if (!newLines.has(i + 1) || !/@Test\b/.test(l)) return;
      const ctx = raw.slice(Math.max(0, i - 8), i + 12).join('\n');
      if (!/[A-Z]{1,6}[_-]?\d{1,4}\b/.test(ctx)) add(c.path, i + 1, 'warn', 'no test case id', 'This test does not say which test case it automates.', 'Add the Javadoc "<id> - <title>" above it.');
    });
    const drafts = raw.filter((l, i) => newLines.has(i + 1) && /@Test\([^)]*enabled\s*=\s*false/.test(l)).length;
    if (drafts) add(c.path, null, 'info', 'draft', `${drafts} test(s) are DRAFT (switched off) until their open points are answered.`);
  }
  const verdict = findings.some((f) => f.level === 'block') ? 'block' : findings.some((f) => f.level === 'warn') ? 'warn' : 'pass';
  return { verdict, findings, stats: { files: changes.length, added, removed } };
}

/**
 * Audit the EXISTING project (not a change): the same rules over every file, plus duplicates across the whole project.
 * Unknown locators are not reported here (the team's own locators are the reference). Nothing is changed.
 * @param files [{ path, content }]
 */
function audit(files, o = {}) {
  const findings = [];
  const add = (file, line, level, rule, text, fix) => findings.push({ file, line: line || null, level, rule, text, fix: fix || '' });
  const java = files.filter((f) => /\.java$/i.test(f.path));
  const byLoc = new Map(); const byBody = new Map();
  for (const f of files) {
    if (/\.java$/i.test(f.path)) for (const i of lintLines(f.path, f.content)) add(f.path, i.line, i.level === 'error' ? 'block' : 'warn', 'framework rule', i.text);
    const conf = /\.(properties|ya?ml|env|ini|cfg|conf|json)$/i.test(f.path); const xml = /\.xml$/i.test(f.path);
    String(f.content).split(/\r?\n/).forEach((l, i) => {
      if (/secret-scan:\s*ignore/.test(l)) return;
      for (const r of [...SECRETS.RULES, conf ? SECRETS.CONFIG_RULE : xml ? SECRETS.XML_RULE : SECRETS.CODE_RULE]) {
        const m = r.re.exec(l);
        if (m && !(r.ok && r.ok(m, l))) { add(f.path, i + 1, 'block', 'secret', `Looks like a real ${r.name} written in the project.`, 'Move it to an environment variable (env:NAME) and remove it from the file.'); break; }
      }
    });
  }
  for (const f of java) {
    for (const l of locatorsIn(f.content)) { const a = byLoc.get(l.value) || []; if (!a.some((x) => x.file === f.path)) a.push({ file: f.path, line: l.line }); byLoc.set(l.value, a); }
    for (const m of methodsIn(f.content)) if (m.statements >= 3) { const a = byBody.get(m.body) || []; a.push({ file: f.path, name: m.name, line: m.line }); byBody.set(m.body, a); }
    for (const n of LOGIN.negativeLogins(f.content, { projectFiles: files })) { add(f.path, n.line, 'block', 'negative login', n.text, n.fix); if (n.correction) findings[findings.length - 1].autofix = true; }
    const raw = String(f.content).split(/\r?\n/);
    raw.forEach((l, i) => { if (/@Test\b/.test(l) && !/[A-Z]{1,6}[_-]?\d{1,4}\b/.test(raw.slice(Math.max(0, i - 8), i + 12).join('\n'))) add(f.path, i + 1, 'info', 'no test case id', 'This test does not say which test case it automates.', 'Add the Javadoc "<id> - <title>" above it.'); });
  }
  for (const [v, where] of byLoc) {
    if (where.length < 2) continue;
    add(where[0].file, where[0].line, where.length >= 3 ? 'warn' : 'info', 'duplicate locator', `"${v.slice(0, 80)}" is declared in ${where.length} classes: ${where.map((w) => `${path.basename(w.file)}:${w.line}`).join(', ')}.`, where.length >= 3 ? 'Move it to the common page object and reuse it (Framework Doctor can do this).' : 'Reuse one declaration.');
  }
  for (const [, where] of byBody) {
    if (where.length < 2) continue;
    add(where[1].file, where[1].line, 'warn', 'copied code', `${where.length} methods have the same code: ${where.map((w) => `${path.basename(w.file, '.java')}.${w.name}()`).join(', ')}.`, 'Keep one method (in a shared feature/page class) and call it from the others.');
  }
  const order = { block: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level] || a.file.localeCompare(b.file));
  const verdict = findings.some((f) => f.level === 'block') ? 'block' : findings.some((f) => f.level === 'warn') ? 'warn' : 'pass';
  // overview for a person: how many of each kind, worst first
  const byRule = {};
  for (const f of findings) { const k = f.rule === 'framework rule' ? `framework rule: ${f.text}` : f.rule; byRule[k] = byRule[k] || { level: f.level, count: 0 }; byRule[k].count++; }
  return { verdict, findings: findings.slice(0, o.max || 500), total: findings.length, byRule, stats: { files: files.length } };
}

module.exports = { review, audit, locatorsIn, methodsIn, addedLines };
