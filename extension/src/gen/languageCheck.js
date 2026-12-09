'use strict';
/**
 * Language check (D67): will a script written on the English app also run when the app shows another language?
 * A locator built on an id survives a language change; one built on the text a person reads does not.
 * Two captures of the same screen in two languages are paired element by element, which gives, for every element,
 * a locator that works in both languages (when one exists) and the translated texts.
 */

/** 'safe' (id), 'likely' (accessibility id: usually fixed, but some apps translate it), 'text' (depends on the language), 'position' (index/class only). */
function classify(strategy, value) {
  const s = String(strategy || '').toLowerCase(); const v = String(value || '');
  if (/^(id|resourceid|resource-id)$/.test(s)) return 'safe';
  if (/accessibility/.test(s)) return 'likely';
  if (/uiautomator/.test(s)) return /\.(text|textContains|textStartsWith|textMatches|description\w*)\(/.test(v) ? 'text' : /resourceId/.test(v) ? 'safe' : 'position';
  if (/predicate|classchain/.test(s)) return /\b(label|value|name)\b/.test(v) ? 'text' : 'position';
  if (/xpath/.test(s)) {
    if (/@(text|content-desc|label|value|name)\b|text\(\)/.test(v)) return 'text';
    if (/@resource-id/.test(v)) return 'safe';
    return 'position';
  }
  if (/^(text|name|linktext)$/.test(s)) return 'text';
  return 'position';
}

/** For a list of known elements [{ name, screen, strategies:[{strategy,value}] }]: how each one copes with another language. */
function readiness(elements) {
  const rows = (elements || []).map((e) => {
    const kinds = (e.strategies || []).filter((x) => !x.broken).map((x) => ({ ...x, lang: classify(x.strategy, x.value) }));
    const best = kinds.find((k) => k.lang === 'safe') || kinds.find((k) => k.lang === 'likely') || kinds[0] || null;
    const state = !best ? 'none' : best.lang === 'safe' ? 'safe' : best.lang === 'likely' ? 'likely' : best.lang === 'text' ? 'text' : 'position';
    return { name: e.name, screen: e.screen, state, locator: best ? { strategy: best.strategy, value: best.value } : null };
  });
  const count = (st) => rows.filter((r) => r.state === st).length;
  return { rows, totals: { safe: count('safe'), likely: count('likely'), text: count('text'), position: count('position'), none: count('none'), all: rows.length } };
}

const centre = (b) => (b && b.length >= 4 ? [b[0] + b[2] / 2, b[1] + b[3] / 2] : null);

/**
 * Pair the elements of the same screen captured in two languages (A = the one the scripts were written for).
 * Match by resource id, then accessibility id (when unchanged), then same kind at the same place on the screen.
 * @returns [{ a, b, by, sameLocator, translation: { from, to } | null, advice }]
 */
function pairCaptures(capA, capB) {
  const A = (capA && capA.elements) || []; const B = [...((capB && capB.elements) || [])];
  const W = Math.max(capA.width || 1, 1); const H = Math.max(capA.height || 1, 1);
  const take = (pred) => { const i = B.findIndex(pred); return i < 0 ? null : B.splice(i, 1)[0]; };
  const out = [];
  for (const a of A) {
    let by = ''; let b = null;
    if (a.resourceId) { b = take((x) => x.resourceId === a.resourceId && x.kind === a.kind); by = 'id'; }
    if (!b && a.accessibilityId) { b = take((x) => x.accessibilityId === a.accessibilityId); by = 'accessibility id'; }
    if (!b) {
      const ca = centre(a.bounds);
      let bestI = -1; let bestD = Infinity;
      B.forEach((x, i) => { const cb = centre(x.bounds); if (!ca || !cb || x.kind !== a.kind) return; const d = Math.hypot((ca[0] - cb[0]) / W, (ca[1] - cb[1]) / H); if (d < bestD) { bestD = d; bestI = i; } });
      if (bestI >= 0 && bestD < 0.04) { b = B.splice(bestI, 1)[0]; by = 'position'; }
    }
    const textA = a.text || a.label || ''; const textB = b ? (b.text || b.label || '') : '';
    const both = b ? (a.locators || []).filter((l) => l.unique && (b.locators || []).some((m) => m.unique && m.strategy === l.strategy && m.value === l.value)) : [];
    const safe = both.find((l) => classify(l.strategy, l.value) !== 'text') || null;
    out.push({
      a: { index: a.index, label: a.label, kind: a.kind }, b: b ? { index: b.index, label: b.label } : null, by: b ? by : '',
      sameLocator: safe ? { strategy: safe.strategy, value: safe.value } : null,
      translation: b && textA && textB && textA !== textB ? { from: textA, to: textB } : null,
      advice: !b ? 'Not found on the other capture: the screen may differ, or capture the same screen again.'
        : safe ? `Use ${safe.strategy} "${safe.value}" — it finds this element in both languages.`
          : textA !== textB ? 'Only the text identifies it and the text changes: ask the developers for an id / accessibility id, or use the translation table.' : 'Same text in both languages.',
    });
  }
  const n = (f) => out.filter(f).length;
  return { pairs: out, totals: { elements: out.length, paired: n((p) => p.b), bothLanguages: n((p) => p.sameLocator), translated: n((p) => p.translation), unpaired: n((p) => !p.b) } };
}

/** Translation table as a .properties text (key = the element's label in language A). */
function translationsProperties(pairs, langA, langB) {
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[=:#!]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const lines = [`# Texts of the app in ${langB}, keyed by the ${langA} text (made by the Mobile Automation Agent's language check)`];
  const seen = new Set();
  for (const p of pairs) if (p.translation && !seen.has(p.translation.from)) { seen.add(p.translation.from); lines.push(`${esc(p.translation.from)}=${esc(p.translation.to)}`); }
  return `${lines.join('\n')}\n`;
}

module.exports = { classify, readiness, pairCaptures, translationsProperties };
