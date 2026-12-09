'use strict';
/**
 * Lightweight Java source reader (chunk C05/C07).
 *
 * Not a full Java parser: it extracts what framework detection needs — package, imports, the
 * top-level type, its fields (with annotations), its methods (with annotations and bodies) and the
 * method calls inside them. It is string-literal aware, so xpaths such as
 * "//*[contains(@text,'a;b{c}')]" don't confuse it.
 */

const IDENT_START = /[A-Za-z_$]/;
const IDENT_CHAR = /[\w$]/;
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'synchronized', 'super', 'this', 'throw', 'try', 'else', 'do', 'assert']);

/** Replace // and /* *\/ comments with spaces (newlines kept), leaving string literals untouched. */
function stripComments(src) {
  let out = ''; let i = 0; const n = src.length;
  while (i < n) {
    const c = src[i]; const d = src[i + 1];
    if (c === '"' || c === '\'') { const j = skipString(src, i); out += src.slice(i, j); i = j; continue; }
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') {
      out += '  '; i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; }
      out += '  '; i += 2; continue;
    }
    out += c; i++;
  }
  return out;
}

/** Index just after the string/char/text-block literal starting at i. */
function skipString(src, i) {
  const q = src[i];
  if (q === '"' && src.startsWith('"""', i)) { const e = src.indexOf('"""', i + 3); return e < 0 ? src.length : e + 3; }
  let j = i + 1;
  while (j < src.length) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === q || src[j] === '\n') return j + 1;
    j++;
  }
  return j;
}

/** Given src[i] is an opening bracket, return index of its matching close bracket (string aware). */
function matchBracket(src, i) {
  const open = src[i]; const close = { '(': ')', '{': '}', '[': ']' }[open];
  let depth = 0; let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === '\'') { j = skipString(src, j); continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return j; }
    j++;
  }
  return src.length - 1;
}

/** Join Java string literals in an expression: "a" + "b" -> ab. Returns null if no literal. */
function stringValue(expr) {
  const parts = []; const re = /"((?:[^"\\]|\\.)*)"/g; let m;
  while ((m = re.exec(expr))) parts.push(m[1].replace(/\\(["'\\])/g, '$1').replace(/\\n/g, '\n'));
  return parts.length ? parts.join('') : null;
}

/** Split on top-level commas (ignores commas inside strings/brackets). */
function splitTopLevel(s, sep = ',') {
  const out = []; let depth = 0; let cur = ''; let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === '\'') { const j = skipString(s, i); cur += s.slice(i, j); i = j; continue; }
    if ('({['.includes(c)) depth++;
    if (')}]'.includes(c)) depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ''; i++; continue; }
    cur += c; i++;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** Parse "@Name(args)" at index i (src[i] === '@'). Returns { ann, end } or null. */
function readAnnotation(src, i) {
  let j = i + 1;
  if (!IDENT_START.test(src[j] || '')) return null;
  while (j < src.length && (IDENT_CHAR.test(src[j]) || src[j] === '.')) j++;
  const full = src.slice(i + 1, j);
  if (full === 'interface') return null;
  let k = j; while (k < src.length && /\s/.test(src[k])) k++;
  let raw = '';
  if (src[k] === '(') { const e = matchBracket(src, k); raw = src.slice(k + 1, e); j = e + 1; }
  return { ann: { name: full.split('.').pop(), raw, args: parseAnnotationArgs(raw) }, end: j };
}

function parseAnnotationArgs(raw) {
  const args = {};
  if (!raw.trim()) return args;
  for (const part of splitTopLevel(raw)) {
    const m = /^\s*(\w+)\s*=([\s\S]*)$/.exec(part);
    const key = m ? m[1] : 'value'; const expr = m ? m[2] : part;
    const sv = stringValue(expr);
    const nestedAnnotation = /@\w/.test(expr.replace(/"(?:[^"\\]|\\.)*"/g, '""'));   // '@' outside string literals
    args[key] = sv !== null && !nestedAnnotation ? sv : expr.trim();
  }
  return args;
}

/** All annotations found anywhere inside a text (used for nested @FindAll({@FindBy(..), ..})). */
function annotationsIn(text) {
  const out = []; let i = 0;
  while (i < text.length) {
    if (text[i] === '"' || text[i] === '\'') { i = skipString(text, i); continue; }
    if (text[i] === '@') { const r = readAnnotation(text, i); if (r) { out.push(r.ann); i = r.end; continue; } }
    i++;
  }
  return out;
}

function callsIn(body) {
  const counts = {}; const re = /(?:\b([A-Za-z_$][\w$]*)\s*\.\s*)?\b([A-Za-z_$][\w$]*)\s*\(/g; let m;
  const clean = body.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  while ((m = re.exec(clean))) {
    if (NOT_CALLS.has(m[2])) continue;
    const prevChar = clean[m.index - 1];
    if (!m[1] && prevChar === '.') continue;                 // chained call: handled by its own match
    const key = m[1] && /^[A-Z]/.test(m[1]) ? `${m[1]}.${m[2]}` : m[2];
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/**
 * Parse one Java source file.
 * @returns {{package, imports, staticImports, type, fields, methods, byLocators}}
 */
function parseJava(source) {
  const src = stripComments(source);
  const pkg = (/^\s*package\s+([\w.]+)\s*;/m.exec(src) || [])[1] || '';
  const imports = []; const staticImports = []; let m;
  const impRe = /^\s*import\s+(static\s+)?([\w.*]+)\s*;/gm;
  while ((m = impRe.exec(src))) (m[1] ? staticImports : imports).push(m[2]);

  const typeRe = /\b((?:public|abstract|final|sealed|static)\s+)*(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)\s*(<[^{]*?>)?\s*(?:\([^)]*\)\s*)?(?:extends\s+([\w.$<>,?\s]+?))?\s*(?:implements\s+([\w.$<>,?\s]+?))?\s*\{/;
  const t = typeRe.exec(src);
  const type = t ? {
    kind: t[2], name: t[3], abstract: /\babstract\b/.test(t[0]),
    extends: t[5] ? t[5].replace(/<[\s\S]*>/, '').trim().split('.').pop() : null,
    implements: t[6] ? splitTopLevel(t[6].replace(/<[^>]*>/g, '')).map((s) => s.trim().split('.').pop()) : [],
  } : null;

  const fields = []; const methods = [];
  if (t) walkMembers(src, t.index + t[0].length, type.name, fields, methods);

  const byLocators = [];
  const byRe = /\bBy\s+([A-Za-z_$][\w$]*)\s*=\s*(?:Appium|Mobile)?By\.(\w+)\s*\(\s*("(?:[^"\\]|\\.)*"(?:\s*\+\s*"(?:[^"\\]|\\.)*")*)/g;
  while ((m = byRe.exec(src))) byLocators.push({ field: m[1], strategy: normaliseStrategy(m[2]), value: stringValue(m[3]) });

  return { package: pkg, imports, staticImports, type, fields, methods, byLocators };
}

/** Walk the members of the top-level type body starting at index `start` (just after its '{'). */
function walkMembers(src, start, typeName, fields, methods) {
  let i = start; let pending = []; let atStart = true;
  while (i < src.length) {
    const c = src[i];
    if (c === '}') return;                                         // end of the top-level type
    if (c === '"' || c === '\'') { i = skipString(src, i); atStart = false; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === ';') { i++; atStart = true; continue; }
    if (c === '{') { i = matchBracket(src, i) + 1; atStart = true; pending = []; continue; }   // initializer block
    if (c === '@' && atStart) {
      const r = readAnnotation(src, i);
      if (r) { pending.push(r.ann); i = r.end; continue; }
    }
    if (IDENT_START.test(c) && atStart) {
      let k = i;
      while (k < src.length && !';{(='.includes(src[k])) {
        if (src[k] === '"' || src[k] === '\'') { k = skipString(src, k); continue; }
        k++;
      }
      const decl = src.slice(i, k).replace(/\s*([<>,\[\]?])\s*/g, '$1').trim();
      const tokens = decl.split(/\s+/);
      const kwAt = tokens.findIndex((x) => /^(class|interface|enum|record|@interface)$/.test(x));
      if (kwAt >= 0 && kwAt < tokens.length - 1) {                     // nested type: skip whole body
        const b = src.indexOf('{', k); i = b < 0 ? src.length : matchBracket(src, b) + 1; pending = []; atStart = true; continue;
      }
      const mods = tokens.filter((x) => /^(public|protected|private|static|final|abstract|synchronized|default|transient|volatile|native)$/.test(x));
      const rest = tokens.filter((x) => !mods.includes(x));
      if (src[k] === '(') {
        const close = matchBracket(src, k);
        let j = close + 1; while (j < src.length && src[j] !== '{' && src[j] !== ';') j++;
        let body = ''; let end = j + 1;
        if (src[j] === '{') { const e = matchBracket(src, j); body = src.slice(j + 1, e); end = e + 1; }
        const name = rest[rest.length - 1];
        methods.push({
          name, returnType: rest.length > 1 ? rest[rest.length - 2] : null, constructor: name === typeName,
          static: mods.includes('static'), visibility: mods.find((x) => /public|protected|private/.test(x)) || 'package',
          params: src.slice(k + 1, close).trim(), annotations: pending, body, lines: body ? body.split('\n').length : 0,
        });
        i = end; pending = []; atStart = true; continue;
      }
      if (src[k] === '{') { i = k; atStart = true; continue; }              // e.g. `static {` initializer
      // field: `Type name;` or `Type name = ...;`
      if (rest.length >= 2) {
        fields.push({ name: rest[rest.length - 1], type: rest[rest.length - 2], static: mods.includes('static'),
          visibility: mods.find((x) => /public|protected|private/.test(x)) || 'package', annotations: pending });
      }
      let j = k;                                                            // skip initializer up to ';'
      while (j < src.length && src[j] !== ';') {
        if (src[j] === '"' || src[j] === '\'') { j = skipString(src, j); continue; }
        if ('({['.includes(src[j])) { j = matchBracket(src, j) + 1; continue; }
        j++;
      }
      i = j + 1; pending = []; atStart = true; continue;
    }
    i++; atStart = false;
  }
}

// ---------------------------------------------------------------- locator helpers

const LOCATOR_ANNOTATIONS = /^(FindBy|FindBys|FindAll|AndroidFindBy|AndroidFindBys|AndroidFindAll|AndroidBy|iOSXCUITFindBy|iOSXCUITFindBys|iOSXCUITFindAll|iOSXCUITBy|iOSFindBy|WindowsFindBy)$/;
const STRATEGY_KEYS = ['accessibility', 'id', 'xpath', 'uiAutomator', 'androidUIAutomator', 'className', 'tagName',
  'iOSClassChain', 'iOSNsPredicate', 'name', 'css', 'linkText', 'partialLinkText', 'androidDataMatcher', 'androidViewTag', 'image'];

function normaliseStrategy(s) {
  const k = String(s).toLowerCase();
  if (/^accessibility(id)?$/.test(k)) return 'accessibilityId';
  if (k === 'id') return 'id';
  if (k === 'xpath') return 'xpath';
  if (/uiautomator/.test(k)) return 'androidUiAutomator';
  if (k === 'classname' || k === 'class_name') return 'className';
  if (/classchain/.test(k)) return 'iosClassChain';
  if (/predicate/.test(k)) return 'iosPredicate';
  if (k === 'name') return 'name';
  if (k === 'css' || k === 'cssselector') return 'css';
  return k;
}

function platformOf(annName) {
  if (/^Android/.test(annName)) return 'android';
  if (/^iOS/.test(annName)) return 'ios';
  if (/^Windows/.test(annName)) return 'windows';
  return 'any';
}

/** Turn one annotation into locator entries [{platform, strategy, value}] (recursing into FindAll/FindBys). */
function locatorsFromAnnotation(ann) {
  if (!LOCATOR_ANNOTATIONS.test(ann.name)) return [];
  if (/(FindAll|FindBys)$/.test(ann.name)) {
    return annotationsIn(ann.raw).flatMap(locatorsFromAnnotation).map((l) => ({ ...l, combinator: /FindAll$/.test(ann.name) ? 'any' : 'chain' }));
  }
  const out = []; const platform = platformOf(ann.name);
  if (ann.args.how && ann.args.using) {
    out.push({ platform, strategy: normaliseStrategy(String(ann.args.how).replace(/^How\./, '').replace(/_/g, '')), value: ann.args.using });
  }
  for (const key of STRATEGY_KEYS) {
    if (ann.args[key] !== undefined && ann.args[key] !== '') out.push({ platform, strategy: normaliseStrategy(key), value: ann.args[key] });
  }
  return out;
}

module.exports = { parseJava, stripComments, callsIn, locatorsFromAnnotation, annotationsIn, parseAnnotationArgs, LOCATOR_ANNOTATIONS, matchBracket, skipString, splitTopLevel };
