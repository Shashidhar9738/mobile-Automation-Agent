'use strict';
/**
 * Test case categories (D63): Smoke, Sanity, Regression, … come from the case's own "Test type" column (several
 * values may be written in one cell: "Smoke, Regression") and from the suites a person made in the agent.
 * One list, used by the Test cases, Generate scripts and Run tests pages, so a category is picked in one click.
 */

// well-known spellings → one name (a sheet may say "smoke test", "SMOKE", "Sanity check", "regression suite")
const KNOWN = [
  [/^smoke/i, 'Smoke'], [/^sanity/i, 'Sanity'], [/^regress/i, 'Regression'], [/^(e2e|end[\s-]*to[\s-]*end)/i, 'End to end'],
  [/^function/i, 'Functional'], [/^negative/i, 'Negative'], [/^positive/i, 'Positive'], [/^ui\b/i, 'UI'], [/^integration/i, 'Integration'],
];

function normalise(v) {
  const s = String(v || '').trim().replace(/\s+/g, ' ').replace(/\s+(test|tests|suite|cases?|check)$/i, '');
  if (!s || s.length > 40) return '';
  for (const [re, name] of KNOWN) if (re.test(s)) return name;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Categories of one case: { type: 'Smoke, Regression', suites: ['Login pack'] } → ['Smoke', 'Regression', 'Login pack'] */
function categoriesOf(c) {
  const out = [];
  for (const part of String((c && c.type) || '').split(/[,;/|+&\n]| and /i)) { const n = normalise(part); if (n && !out.includes(n)) out.push(n); }
  for (const s of (c && c.suites) || []) if (s && !out.includes(s)) out.push(s);
  return out;
}

/** [{ name, count, ready }] sorted: the well-known ones first (Smoke, Sanity, Regression…), then by size. */
function categoryList(cases) {
  const m = new Map();
  for (const c of cases || []) {
    for (const n of c.categories || categoriesOf(c)) {
      const e = m.get(n) || { name: n, count: 0, ready: 0 };
      e.count += 1; if (c.script && c.script.state === 'ready') e.ready += 1;
      m.set(n, e);
    }
  }
  const rank = (n) => { const i = KNOWN.findIndex(([, name]) => name === n); return i < 0 ? 99 : i; };
  return [...m.values()].sort((a, b) => rank(a.name) - rank(b.name) || b.count - a.count || a.name.localeCompare(b.name));
}

const inCategory = (c, name) => !name || (c.categories || categoriesOf(c)).includes(name);

module.exports = { categoriesOf, categoryList, inCategory, normalise };
