'use strict';
/**
 * "Then and now" for a self-healing record (D66): the element as it was recorded (its fingerprint) next to the screen
 * at the moment it was not found (the page source dump the runtime saves with the record). Tells a person in one
 * look what changed: the id was renamed, the text changed, the element is gone, or a different screen was open.
 */

const ATTR = /([\w:-]+)="([^"]*)"/g;
const unxml = (s) => String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&');

/** Every element of an Android/iOS page source as a plain attribute map. */
function nodesOf(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<([\w.]+)\s([^>]*?)\/?>/g)) {
    if (/^(\?xml|hierarchy|AppiumAUT)$/.test(m[1])) continue;
    const a = { tag: m[1] }; for (const x of m[2].matchAll(ATTR)) a[x[1]] = unxml(x[2]);
    out.push({
      cls: a.class || a.type || a.tag, id: a['resource-id'] || '', acc: a['content-desc'] || (a.tag.startsWith('XCUI') ? a.name || '' : ''),
      text: a.text || a.label || a.value || '', hint: a.hint || a['placeholder-value'] || '', bounds: a.bounds || '',
    });
  }
  return out;
}



/**
 * @param fp  recorded fingerprint { resourceId, accessibilityId, text, hint, className, label, screenFingerprint }
 * @param xml page source at the failure
 * @returns { rows: [{ what, recorded, now, state: same|changed|gone }], summary, sameScreen }
 */
function compare(fp, xml) {
  const nodes = nodesOf(xml); const rows = [];
  if (!fp) return { rows, summary: 'No recording of this element was found, so there is nothing to compare with.', sameScreen: null };
  if (!nodes.length) return { rows, summary: 'The screen at the failure could not be read (the app may have crashed or the session ended).', sameScreen: null };
  // the element now: same id, else same accessibility id, else same text / hint
  const now = (fp.resourceId && nodes.find((n) => n.id === fp.resourceId))
    || (fp.accessibilityId && nodes.find((n) => n.acc === fp.accessibilityId))
    || (fp.text && nodes.find((n) => n.text === fp.text)) || (fp.hint && nodes.find((n) => n.hint === fp.hint))
    || (fp.label && nodes.find((n) => n.text === fp.label || n.acc === fp.label)) || null;
  const row = (what, rec, cur, has) => { if (!rec) return; rows.push({ what, recorded: rec, now: cur || '', state: cur === rec ? 'same' : has ? 'changed' : 'gone' }); };
  row('id', fp.resourceId, now ? now.id : '', !!now);
  row('accessibility id', fp.accessibilityId, now ? now.acc : '', !!now);
  row('text', fp.text, now ? now.text : '', !!now);
  row('hint', fp.hint, now ? now.hint : '', !!now);
  row('kind', fp.className, now ? now.cls : '', !!now);
  // is it the same screen? share of the recorded screen's landmarks still present
  const marks = fp.screenFingerprint ? [...fp.screenFingerprint] : [];
  // tokens as the runtime writes them (Screen.fingerprint): id:<resource-id>, a11y:<content-desc>, text:<lower-case text>
  const tokens = new Set(); for (const n of nodes) { if (n.id) tokens.add(`id:${n.id}`); if (n.acc) tokens.add(`a11y:${n.acc}`); if (n.text) tokens.add(`text:${n.text.trim().toLowerCase()}`); }
  const present = marks.filter((m) => tokens.has(String(m))).length;
  const sameScreen = marks.length ? present / marks.length : null;
  let summary;
  if (!now) summary = sameScreen !== null && sameScreen < 0.4 ? `A different screen was open (${Math.round(sameScreen * 100)}% of the recorded screen's landmarks are there): a navigation or timing problem, not a changed locator.` : 'The element is not on the screen any more (removed or renamed in every way). Check the app version and the test case.';
  else if (rows.some((r) => r.state === 'changed')) summary = `The element is still there but ${rows.filter((r) => r.state === 'changed').map((r) => `its ${r.what} changed ("${r.recorded}" → "${r.now}")`).join(', ')}.`;
  else summary = 'The element looks the same as recorded: it was probably not loaded yet, or hidden behind a pop-up when the test looked for it.';
  return { rows, summary, sameScreen };
}

module.exports = { compare, nodesOf };
