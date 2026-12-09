'use strict';
/**
 * Generated tests INSIDE the team's own test classes, and registered in the team's suite (C54, D40) — only when a
 * person chose it for the client. Everything the agent puts into a team file is marked, so it can be refreshed on every
 * generation and removed by "start over":
 *  - Java: one block between BEGIN/END marker comments before the class's closing brace (holder fields + test
 *    methods); imports the block needs are added and remembered.
 *  - TestNG suite: <include> lines inside an existing <class> of the team, or new <class> entries, between XML marker
 *    comments.
 * The team's own code outside the markers is never changed.
 */
const fs = require('fs');
const path = require('path');

const BEGIN = '    // >>> Mobile Automation Agent: generated tests (rewritten on every generation; edit outside this block) >>>';
const END = '    // <<< Mobile Automation Agent: end of generated tests <<<';
const XB = '<!-- >>> Mobile Automation Agent: generated tests >>> -->';
const XE = '<!-- <<< Mobile Automation Agent <<< -->';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EB = '    // >>> Mobile Automation Agent: generated elements (rewritten on every generation; edit outside this block) >>>';
const EE = '    // <<< Mobile Automation Agent: end of generated elements <<<';

/** Remove the agent blocks (tests and elements) from a Java source (and nothing else). */
function stripBlock(text) {
  let t = text;
  for (const [b, e] of [[BEGIN, END], [EB, EE]]) {
    const i = t.indexOf(b); if (i < 0) continue;
    const j = t.indexOf(e, i); if (j < 0) continue;
    const start = t.lastIndexOf('\n', i); const end = t.indexOf('\n', j + e.length);
    t = t.slice(0, start < 0 ? 0 : start) + t.slice(end < 0 ? t.length : end);
  }
  return t;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** WebElement fields of a page-object class body: [{ name, text (doc + annotations + declaration), key (locator) }] */
function pageFields(body) {
  const out = [];
  const re = /((?:[ \t]*\/\*\*[\s\S]*?\*\/[ \t]*\n)?(?:[ \t]*@[^\n]*\n)+)[ \t]*(?:private|protected|public)?\s*(?:static\s+)?(?:final\s+)?(?:WebElement|List<WebElement>)\s+(\w+)\s*;/g;
  for (const m of body.matchAll(re)) {
    const key = m[1].split('\n').map((l) => l.trim()).filter((l) => l.startsWith('@') && !/^@Getter\b/.test(l)).join(' ').replace(/\s+/g, ' ');
    out.push({ name: m[2], text: m[0], key });
  }
  return out;
}

/**
 * Merge a generated page object's elements into the team's page object, inside a marked block.
 * An element the team already declares with the same locator is reused (not added); a name whose Lombok getter the
 * team already has (case-insensitive, e.g. HistoryButton/historyButton) is renamed.
 * @returns {{ text, addedImports, getters: { oldGetter: newGetter }, added: number, reused: number }}
 */
function mergeElements(teamText, agentSrc, { pkg }) {
  const agentImports = (agentSrc.match(/^import\s+[^;]+;\s*$/gm) || []).map((l) => l.trim());
  const ab = classBody(agentSrc); if (!ab) throw new Error('The generated page object could not be read.');
  let text = stripBlock(String(teamText || ''));
  const tb = classBody(text); if (!tb) throw new Error('The team page object could not be read.');
  const teamPart = text.slice(tb.start, tb.end);
  const teamFields = pageFields(teamPart);
  const teamGetters = new Set([...teamFields.map((f) => `get${cap(f.name)}`), ...[...teamPart.matchAll(/\b(get\w+)\s*\(/g)].map((x) => x[1])].map((g) => g.toLowerCase()));
  const getters = {}; const blocks = []; let reused = 0;
  for (const f of pageFields(agentSrc.slice(ab.start, ab.end))) {
    const same = teamFields.find((t) => t.key && t.key === f.key);
    if (same) { getters[`get${cap(f.name)}`] = `get${cap(same.name)}`; reused++; continue; }
    let name = f.name; let k = 2;
    while (teamGetters.has(`get${cap(name)}`.toLowerCase())) name = `${f.name}Gen${k > 2 ? k - 1 : ''}`, k++;
    teamGetters.add(`get${cap(name)}`.toLowerCase());
    if (name !== f.name) getters[`get${cap(f.name)}`] = `get${cap(name)}`;
    blocks.push(f.text.replace(new RegExp(`\\b${f.name}\\s*;\\s*$`), `${name};`).replace(/\s+$/, ''));
  }
  if (!blocks.length) return { text: teamText, addedImports: [], getters, added: 0, reused };
  const block = `${EB}\n${blocks.join('\n\n')}\n${EE}\n`;
  const lineStart = text.lastIndexOf('\n', tb.end - 1) + 1;
  text = /^\s*$/.test(text.slice(lineStart, tb.end)) ? `${text.slice(0, lineStart)}${block}${text.slice(lineStart)}` : `${text.slice(0, tb.end)}\n${block}${text.slice(tb.end)}`;
  const have = new Set((text.match(/^import\s+[^;]+;\s*$/gm) || []).map((l) => l.trim()));
  const addedImports = agentImports.filter((l) => !have.has(l) && !new RegExp(`^import\\s+${esc(pkg)}\\.\\w+;$`).test(l));
  if (addedImports.length) {
    const lastImport = [...text.matchAll(/^import\s+[^;]+;\s*$/gm)].pop();
    const at = lastImport ? lastImport.index + lastImport[0].length : (() => { const pm = /^package[^;]+;\s*$/m.exec(text); return pm ? pm.index + pm[0].length : 0; })();
    text = `${text.slice(0, at)}\n${addedImports.join('\n')}${text.slice(at)}`;
  }
  return { text, addedImports, getters, added: blocks.length, reused };
}

/** True when a generated class has nothing but its declaration (no fields, no methods). */
function emptyClass(src) {
  const b = classBody(src); if (!b) return false;
  return !src.slice(b.start, b.end).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
}

/** The body of the (first) class in a Java source: text between its opening brace and the matching closing brace. */
/** Same length as src, with comments and string/char literals blanked (braces in them don't count). */
function codeOnly(src) {
  let out = ''; let i = 0;
  while (i < src.length) {
    const c = src[i]; const n = src[i + 1];
    if (c === '/' && n === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; out += ' '.repeat(end - i); i = end; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; out += src.slice(i, end).replace(/[^\n]/g, ' '); i = end; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1; while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += c + ' '.repeat(Math.max(0, Math.min(j, src.length) - i - 1)) + (j < src.length ? c : ''); i = j + 1; continue;
    }
    out += c; i++;
  }
  return out.slice(0, src.length);
}

function classBody(src) {
  const code = codeOnly(src);
  const m = /\bclass\s+\w+[^{]*\{/.exec(code); if (!m) return null;
  let depth = 0;
  for (let k = m.index + m[0].length - 1; k < code.length; k++) {
    if (code[k] === '{') depth++; else if (code[k] === '}') { depth--; if (!depth) return { start: m.index + m[0].length, end: k }; }
  }
  return null;
}

/**
 * Merge a generated test class into the team's test class file.
 * @returns {{ text, methods: string[] (enabled test methods), addedImports: string[] }}
 */
function mergeIntoTeamClass(teamText, agentSrc, { pkg, teamClass }) {
  const agentImports = (agentSrc.match(/^import\s+[^;]+;\s*$/gm) || []).map((l) => l.trim());
  const ab = classBody(agentSrc); if (!ab) throw new Error('The generated class could not be read.');
  let body = agentSrc.slice(ab.start, ab.end).replace(/^\n+|\s+$/g, '');
  const base = (/\bclass\s+\w+\s+extends\s+(\w+)/.exec(agentSrc) || [])[1] || 'TestInit';
  let text = String(teamText || '');
  if (!text.trim()) text = `package ${pkg};\n\npublic class ${teamClass} extends ${base} {\n}\n`;   // the team file was empty
  text = stripBlock(text);
  const tb = classBody(text); if (!tb) throw new Error(`${teamClass}: the team class could not be read.`);
  const teamPart = text.slice(tb.start, tb.end);
  // method names already used by the team get a suffix; priorities continue after the team's highest
  const teamNames = new Set([...teamPart.matchAll(/\bvoid\s+(\w+)\s*\(/g)].map((x) => x[1]));
  body = body.replace(/(\bpublic\s+void\s+)(\w+)(\s*\()/g, (all, a, n, c) => (teamNames.has(n) ? `${a}${n}Generated${c}` : all));
  // field names the team class already uses (e.g. "loginFeature"): the block's own field is renamed everywhere in it
  const teamFields = new Set([...teamPart.matchAll(/^\s*(?:private|protected|public)?\s*(?:static\s+)?(?:final\s+)?[\w<>[\],.]+\s+(\w+)\s*(?:=[^;]*)?;/gm)].map((x) => x[1]));
  for (const fm of [...body.matchAll(/^\s*(?:private\s+|protected\s+|public\s+)?[\w<>.]+\s+(\w+)\s*=\s*new\s+[\w<>.]+\(\);/gm)]) {
    if (!teamFields.has(fm[1])) continue;
    let n = `${fm[1]}Gen`; let k = 2; while (teamFields.has(n)) n = `${fm[1]}Gen${k++}`;
    body = body.replace(new RegExp(`\\b${fm[1]}\\b`, 'g'), n);
  }
  const maxP = Math.max(0, ...[...teamPart.matchAll(/priority\s*=\s*(\d+)/g)].map((x) => +x[1]));
  if (maxP) body = body.replace(/priority\s*=\s*(\d+)/g, (all, n) => `priority = ${+n + maxP}`);
  const methods = [];
  for (const m of body.matchAll(/@Test\(([^)]*)\)\s*\n\s*public\s+void\s+(\w+)\s*\(/g)) if (!/enabled\s*=\s*false/.test(m[1])) methods.push(m[2]);
  // insert the block before the class's closing brace
  // inserted at the start of the closing brace's line, so removing it gives back the file byte for byte
  const block = `${BEGIN}\n${body.split('\n').map((l) => (l.trim() ? l : '')).join('\n')}\n${END}\n`;
  const lineStart = text.lastIndexOf('\n', tb.end - 1) + 1;
  const prefix = text.slice(lineStart, tb.end);                   // indentation before "}" (kept after the block)
  text = /^\s*$/.test(prefix)
    ? `${text.slice(0, lineStart)}${block}${text.slice(lineStart)}`
    : `${text.slice(0, tb.end)}\n${block}${text.slice(tb.end)}`;
  // imports the block needs (the team's own imports stay as they are)
  const have = new Set((text.match(/^import\s+[^;]+;\s*$/gm) || []).map((l) => l.trim()));
  const addedImports = agentImports.filter((l) => !have.has(l) && !new RegExp(`^import\\s+${esc(pkg)}\\.\\w+;$`).test(l));
  if (addedImports.length) {
    const lastImport = [...text.matchAll(/^import\s+[^;]+;\s*$/gm)].pop();
    const at = lastImport ? lastImport.index + lastImport[0].length : (/^package[^;]+;\s*$/m.exec(text) || { index: 0, 0: '' }).index + ((/^package[^;]+;\s*$/m.exec(text) || [''])[0].length);
    text = `${text.slice(0, at)}\n${addedImports.join('\n')}${text.slice(at)}`;
  }
  return { text, methods, addedImports };
}

/** Undo a merge: remove the block and the imports the agent added (team code untouched). */
function unmerge(text, addedImports = []) {
  let t = stripBlock(text);
  for (const imp of addedImports) t = t.replace(new RegExp(`^${esc(imp)}\\r?\\n`, 'm'), '');
  return t;
}

/** Remove the agent's lines from a TestNG suite. */
function stripSuite(xml) {
  let t = String(xml);
  for (;;) {
    const i = t.indexOf(XB); if (i < 0) break;
    const j = t.indexOf(XE, i); if (j < 0) break;
    const s = t.lastIndexOf('\n', i); const e = t.indexOf('\n', j + XE.length);
    t = t.slice(0, s < 0 ? 0 : s) + t.slice(e < 0 ? t.length : e);
  }
  return t;
}

/**
 * Register generated tests in a team suite (first <test> element). A class the team already lists (not commented out)
 * with an explicit <methods> list gets <include> lines for the generated methods; a listed class without <methods>
 * already runs everything; other classes get a new <class> entry (with <include>s when only some methods are new).
 * @param entries [{ cls, methods: string[] | null (null = the whole class is generated) }]
 */
function registerInSuite(xml, entries) {
  let t = stripSuite(xml);
  const live = t.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));   // commented-out classes don't count
  const added = [];
  const newClasses = [];
  for (const e of entries) {
    const open = new RegExp(`<class\\s+name="${esc(e.cls)}"\\s*(/?)>`).exec(live);
    if (open && open[1] === '/') continue;                                     // already runs the whole class
    if (open) {
      const close = live.indexOf('</class>', open.index);
      const mEnd = live.lastIndexOf('</methods>', close);
      if (mEnd > open.index && e.methods && e.methods.length) {
        // whole lines, inserted at the start of the </methods> line (removing them gives the file back unchanged)
        const ls = t.lastIndexOf('\n', mEnd - 1) + 1;
        const lines = `                    ${XB}\n${e.methods.map((m) => `                    <include name="${m}"/>`).join('\n')}\n                    ${XE}\n`;
        t = `${t.slice(0, ls)}${lines}${t.slice(ls)}`;
        added.push(`${e.cls}: ${e.methods.length} method(s)`);
      }
      continue;
    }
    newClasses.push(e.methods && e.methods.length
      ? `            <class name="${e.cls}">\n                <methods>\n${e.methods.map((m) => `                    <include name="${m}"/>`).join('\n')}\n                </methods>\n            </class>`
      : `            <class name="${e.cls}"/>`);
    added.push(e.methods ? `${e.cls}: ${e.methods.length} method(s)` : `${e.cls} (whole class)`);
  }
  if (newClasses.length) {
    const live2 = t.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
    const at = live2.indexOf('</classes>');
    if (at < 0) throw new Error('The suite has no <classes> section to add the tests to.');
    const ls = t.lastIndexOf('\n', at - 1) + 1;   // start of the </classes> line
    t = `${t.slice(0, ls)}            ${XB}\n${newClasses.join('\n')}\n            ${XE}\n${t.slice(ls)}`;
  }
  return { text: t, added };
}

module.exports = { mergeElements, pageFields, emptyClass, mergeIntoTeamClass, unmerge, stripBlock, registerInSuite, stripSuite, BEGIN, END, XB, XE };
