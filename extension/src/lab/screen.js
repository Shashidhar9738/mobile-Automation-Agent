'use strict';
/**
 * 0.10.29 App Lab: reading a phone screen (Android or iOS page source) without the Java runtime, so the lab features
 * (bug reproducer, build compare, bug hunter, network lab, language check) work on saved recordings and live sessions.
 */

const ATTR = /([\w:-]+)="([^"]*)"/g;
const unxml = (s) => String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&#x?[0-9a-f]+;/gi, ' ').replace(/&amp;/g, '&');
const CLICKABLE_IOS = /^XCUIElementType(Button|Cell|Link|TextField|SecureTextField|Switch|Tab|MenuItem|SegmentedControl|SearchField|TextView)$/;
const FIELD = /EditText|TextField|SecureTextField|TextView$|SearchField|AutoCompleteTextView/;

/** Every element of a page source: { cls, id, acc, text, hint, bounds:[x1,y1,x2,y2]|null, clickable, field, password, enabled, pkg, scrollable, focused } */
function nodes(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<([\w.]+)\s([^>]*?)\/?>/g)) {
    if (/^(\?xml|hierarchy|AppiumAUT)$/.test(m[1])) continue;
    const a = { tag: m[1] }; for (const x of m[2].matchAll(ATTR)) a[x[1]] = unxml(x[2]);
    const ios = a.tag.startsWith('XCUI');
    const cls = a.class || a.type || a.tag;
    let bounds = null;
    const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(a.bounds || '');
    if (b) bounds = b.slice(1).map(Number);
    else if (a.x !== undefined && a.width !== undefined) bounds = [+a.x, +a.y, +a.x + +a.width, +a.y + +a.height];
    out.push({
      cls, id: a['resource-id'] || '', acc: a['content-desc'] || (ios ? a.name || '' : ''),
      text: (ios ? a.label || a.value || '' : a.text || '').trim(), hint: a.hint || a['placeholder-value'] || '',
      bounds, clickable: ios ? CLICKABLE_IOS.test(cls) : a.clickable === 'true', field: FIELD.test(cls) && !/^android\.widget\.TextView$/.test(cls),
      password: a.password === 'true' || /SecureTextField/.test(cls), enabled: a.enabled !== 'false', pkg: a.package || '',
      scrollable: a.scrollable === 'true', focused: a.focused === 'true', visible: a.visible !== 'false' && a.displayed !== 'false',
    });
  }
  return out;
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const labelOf = (n) => n.acc || n.text || n.hint || '';

/** What a person reads on the screen (texts and accessibility names), in order, without repeats. */
function texts(xml) {
  const seen = new Set(); const out = [];
  for (const n of nodes(xml)) for (const t of [n.text, n.acc]) { const v = String(t || '').trim(); if (v && !seen.has(v)) { seen.add(v); out.push(v); } }
  return out;
}

/** Landmarks of a screen (as the runtime's Screen.fingerprint writes them): id:, a11y:, text: tokens. */
function tokens(xml) {
  const t = new Set();
  for (const n of nodes(xml)) { if (n.id) t.add(`id:${n.id}`); if (n.acc) t.add(`a11y:${n.acc}`); if (n.text && n.text.length < 60 && !/\d{3,}/.test(n.text)) t.add(`text:${n.text.toLowerCase()}`); }
  return t;
}
function similarity(a, b) { const A = a instanceof Set ? a : new Set(a || []); const B = b instanceof Set ? b : new Set(b || []); let i = 0; for (const x of A) if (B.has(x)) i++; return A.size + B.size ? i / (A.size + B.size - i) : 0; }

/** A loading indicator is on the screen (Android ProgressBar, iOS activity indicator). */
const busy = (xml) => /android\.widget\.ProgressBar|XCUIElementTypeActivityIndicator/.test(String(xml || ''));

/** The system says the app crashed or froze ("… has stopped", "… isn't responding"). */
const CRASH = /has stopped|keeps stopping|ha dejado de funcionar|se ha detenido|isn'?t responding|no responde|توقف/i;
function systemProblem(xml) {
  const t = texts(xml).join(' | ');
  if (/isn'?t responding|no responde/i.test(t)) return { kind: 'frozen', message: (t.match(/[^|]*(isn'?t responding|no responde)[^|]*/i) || [t])[0].trim() };
  if (CRASH.test(t)) return { kind: 'crash', message: (t.match(new RegExp(`[^|]*(${CRASH.source})[^|]*`, 'i')) || [t])[0].trim() };
  return null;
}

/** Centre of an element (for taps by position). */
const centre = (n) => (n.bounds ? [Math.round((n.bounds[0] + n.bounds[2]) / 2), Math.round((n.bounds[1] + n.bounds[3]) / 2)] : null);

/**
 * The element a step names, on this screen: exact label first, then a label that starts with / contains it.
 * kind 'field' prefers input boxes (matched by their hint, their own text, or the label just above them).
 */
function findByLabel(list, label, { kind = null } = {}) {
  const want = norm(label); if (!want) return null;
  const visible = list.filter((n) => n.visible && (!n.bounds || (n.bounds[2] > n.bounds[0] && n.bounds[3] > n.bounds[1])));
  if (kind === 'field') {
    const fields = visible.filter((n) => n.field);
    const own = fields.find((n) => [n.hint, n.text, n.acc, n.id.replace(/^.*[:/]/, '').replace(/[_-]+/g, ' ')].some((v) => norm(v) === want || (norm(v) && norm(v).includes(want))));
    if (own) return own;
    // a caption above the field ("Mobile number" written over the box)
    const cap = visible.find((n) => !n.field && norm(labelOf(n)).includes(want));
    if (cap && cap.bounds) {
      // Compose text fields hold their caption inside the box
      const [cx, cy] = centre(cap);
      const around = fields.find((f) => f.bounds && cx >= f.bounds[0] && cx <= f.bounds[2] && cy >= f.bounds[1] && cy <= f.bounds[3]);
      if (around) return around;
      const below = fields.filter((f) => f.bounds && f.bounds[1] >= cap.bounds[1] - 5).sort((x, y) => (x.bounds[1] - cap.bounds[3]) - (y.bounds[1] - cap.bounds[3]));
      if (below[0] && below[0].bounds[1] - cap.bounds[3] < 300) return below[0];
    }
    return null;
  }
  const ranked = [
    (n) => norm(n.acc) === want || norm(n.text) === want,
    (n) => norm(n.acc).startsWith(want) || norm(n.text).startsWith(want),
    (n) => want.length >= 3 && (norm(n.acc).includes(want) || norm(n.text).includes(want)),
    (n) => want.length >= 3 && norm(n.hint).includes(want),
  ];
  for (const test of ranked) {
    const hits = visible.filter(test);
    if (hits.length) return hits.find((n) => n.clickable) || hits[0];
  }
  return null;
}

/** Locators for one element, most reliable first (only those that are unique on this screen). */
function locatorsFor(n, list) {
  const out = []; const one = (f) => list.filter(f).length === 1;
  if (n.id && one((x) => x.id === n.id)) out.push({ strategy: 'id', value: n.id });
  if (n.acc && one((x) => x.acc === n.acc)) out.push({ strategy: 'accessibilityId', value: n.acc });
  const q = (s) => (String(s).includes("'") ? `"${s}"` : `'${s}'`);
  if (n.text && one((x) => x.text === n.text)) out.push({ strategy: 'xpath', value: /XCUI/.test(n.cls) ? `//${n.cls}[@label=${q(n.text)}]` : `//*[@text=${q(n.text)}]` });
  // a field known only by the caption inside it (Compose): the field that holds that caption
  if (n.field && !out.length && n.bounds && !/XCUI/.test(n.cls)) {
    const inner = list.find((x) => x !== n && x.text && !x.field && x.bounds && x.bounds[0] >= n.bounds[0] && x.bounds[2] <= n.bounds[2] && x.bounds[1] >= n.bounds[1] && x.bounds[3] <= n.bounds[3]
      && list.filter((y) => y.text === x.text).length === 1);
    if (inner) out.push({ strategy: 'xpath', value: `//${n.cls}[.//*[@text=${q(inner.text)}]]` });
  }
  return out;
}

/**
 * Does a saved locator still find exactly one element on this screen? true / false, or null when it cannot be checked
 * here (a locator form this reader does not evaluate, e.g. UiAutomator or a complex XPath).
 */
function locatorMatches(loc, list) {
  const s = loc.strategy; const v = String(loc.value || '');
  if (s === 'id') return list.filter((n) => n.id === v || n.id.endsWith(`:id/${v}`)).length >= 1;
  if (s === 'accessibilityId' || s === 'name') return list.filter((n) => n.acc === v).length >= 1;
  if (s === 'xpath') {
    // simple forms only: //*[@attr='v'], //cls[@attr='v'], contains(@attr,'v'), normalize-space(@attr)='v', with "or"
    const conds = [...v.matchAll(/(contains\(\s*)?(normalize-space\()?@([\w-]+)\)?\s*(?:,\s*|=\s*)(['"])(.*?)\4/g)];
    if (!conds.length || /\[\d+\]|\/\/[^/]*\/\/|following|preceding|ancestor|parent|\band\b/.test(v)) return null;
    const cls = (/^\/\/([\w.]+)\[/.exec(v) || [])[1];
    const attr = (n, a) => ({ text: n.text, 'content-desc': n.acc, 'resource-id': n.id, label: n.text, name: n.acc, hint: n.hint, value: n.text }[a]);
    return list.some((n) => (!cls || cls === '*' || n.cls === cls) && conds.some((c) => {
      const got = attr(n, c[3]); if (got === undefined) return false;
      return c[1] ? String(got).includes(c[5]) : (c[2] ? norm(got) === norm(c[5]) : got === c[5]);
    }));
  }
  return null;
}

/** An XPath that finds an element by what it says (text or accessibility name), spacing ignored. */
function labelXpath(label, { field = false } = {}) {
  const q = (s) => (String(s).includes("'") ? `"${s}"` : `'${s}'`);
  const v = q(String(label).replace(/\s+/g, ' ').trim());
  const eq = `normalize-space(@content-desc)=${v} or normalize-space(@text)=${v} or @label=${v} or @name=${v}`;
  return field ? `//*[self::android.widget.EditText or self::XCUIElementTypeTextField or self::XCUIElementTypeSecureTextField][${eq} or @hint=${v} or @placeholderValue=${v}]` : `//*[${eq}]`;
}

module.exports = { nodes, texts, tokens, similarity, busy, systemProblem, centre, findByLabel, locatorsFor, locatorMatches, labelXpath, labelOf, norm, CRASH };
