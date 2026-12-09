'use strict';
/**
 * Native mode of the Locator Finder (C57): Android compiled layouts.
 * An APK stores res/layout*.xml as binary XML (AXML) and the resource table as resources.arsc. This module reads both
 * (no tools, no device): every view's id (→ "package:id/name"), text, hint and content description, with @string
 * references resolved to the default-language value.
 */

// ---------------------------------------------------------------- string pool (shared by AXML and ARSC)
function readStringPool(buf, off) {
  const headerSize = buf.readUInt16LE(off + 2);
  const count = buf.readUInt32LE(off + 8);
  const flags = buf.readUInt32LE(off + 16);
  const stringsStart = buf.readUInt32LE(off + 20);
  const utf8 = (flags & 0x100) !== 0;
  const out = new Array(count);
  const base = off + stringsStart;
  for (let i = 0; i < count; i++) {
    let p = base + buf.readUInt32LE(off + headerSize + i * 4);
    try {
      if (utf8) {
        let n = buf[p++]; if (n & 0x80) p++;                 // UTF-16 length (skipped)
        let len = buf[p++]; if (len & 0x80) len = ((len & 0x7f) << 8) | buf[p++];
        out[i] = buf.toString('utf8', p, p + len);
      } else {
        let len = buf.readUInt16LE(p); p += 2;
        if (len & 0x8000) { len = ((len & 0x7fff) << 16) | buf.readUInt16LE(p); p += 2; }
        out[i] = buf.toString('utf16le', p, p + len * 2);
      }
    } catch { out[i] = ''; }
  }
  return out;
}

// ---------------------------------------------------------------- resources.arsc
/** { ids: Map(resId → name), strings: Map(resId → default value), names: Map(resId → "type/name"), pkg } */
function readResources(buf) {
  const res = { ids: new Map(), strings: new Map(), names: new Map(), pkg: '' };
  if (!buf || buf.readUInt16LE(0) !== 0x0002) return res;
  const tableHeader = buf.readUInt16LE(2);
  let p = tableHeader; let values = [];
  while (p < buf.length - 8) {
    const type = buf.readUInt16LE(p); const size = buf.readUInt32LE(p + 4);
    if (size <= 0) break;
    if (type === 0x0001) values = readStringPool(buf, p);
    else if (type === 0x0200) readPackage(buf, p, values, res);
    p += size;
  }
  return res;
}

function readPackage(buf, off, values, res) {
  const headerSize = buf.readUInt16LE(off + 2); const size = buf.readUInt32LE(off + 4);
  const pkgId = buf.readUInt32LE(off + 8);
  const name = buf.toString('utf16le', off + 12, off + 12 + 256).replace(/\0[\s\S]*$/, '');
  if (!res.pkg && pkgId === 0x7f) res.pkg = name;
  const typeStrings = readStringPool(buf, off + buf.readUInt32LE(off + 268));
  const keyStrings = readStringPool(buf, off + buf.readUInt32LE(off + 276));
  let p = off + headerSize; const end = off + size;
  while (p < end - 8) {
    const type = buf.readUInt16LE(p); const csize = buf.readUInt32LE(p + 4);
    if (csize <= 0) break;
    if (type === 0x0201) readType(buf, p, pkgId, typeStrings, keyStrings, values, res);
    p += csize;
  }
}

function readType(buf, off, pkgId, typeStrings, keyStrings, values, res) {
  const headerSize = buf.readUInt16LE(off + 2);
  const id = buf[off + 8]; const flags = buf[off + 9];
  const entryCount = buf.readUInt32LE(off + 12); const entriesStart = buf.readUInt32LE(off + 16);
  const typeName = typeStrings[id - 1] || '';
  if (typeName !== 'id' && typeName !== 'string') return;
  // default configuration only (no language/region): the first value seen for a string wins otherwise
  const lang = buf.toString('latin1', off + 20 + 8, off + 20 + 10).replace(/\0/g, '');
  const sparse = (flags & 0x01) !== 0; const offset16 = (flags & 0x02) !== 0;
  const idxBase = off + headerSize;
  const entry = (k) => {
    if (sparse) return { index: buf.readUInt16LE(idxBase + k * 4), at: buf.readUInt16LE(idxBase + k * 4 + 2) * 4 };
    if (offset16) { const o = buf.readUInt16LE(idxBase + k * 2); return { index: k, at: o === 0xffff ? -1 : o * 4 }; }
    const o = buf.readUInt32LE(idxBase + k * 4); return { index: k, at: o === 0xffffffff ? -1 : o };
  };
  for (let k = 0; k < entryCount; k++) {
    const { index, at } = entry(k); if (at < 0) continue;
    const e = off + entriesStart + at; if (e + 8 > buf.length) continue;
    const eflags = buf.readUInt16LE(e + 2); const key = keyStrings[buf.readUInt32LE(e + 4)] || '';
    const resId = ((pkgId & 0xff) << 24) | (id << 16) | index;
    res.names.set(resId >>> 0, `${typeName}/${key}`);
    if (typeName === 'id') { res.ids.set(resId >>> 0, key); continue; }
    if (eflags & 0x0001) continue;                          // a map entry (plurals etc.)
    const v = e + buf.readUInt16LE(e); const dataType = buf[v + 3]; const data = buf.readUInt32LE(v + 4);
    if (dataType === 0x03 && (!lang || !res.strings.has(resId >>> 0))) {
      if (!lang || !res.strings.has(resId >>> 0)) res.strings.set(resId >>> 0, values[data] || '');
    }
  }
}

// ---------------------------------------------------------------- binary XML
const ATTR = { 0x010100d0: 'id', 0x0101014f: 'text', 0x01010150: 'hint', 0x01010273: 'contentDescription', 0x010100e5: 'clickable',
  0x0101021b: 'versionCode', 0x0101021c: 'versionName' };   // the last two: manifest only (app version)

/** Elements of one binary XML file: [{ tag, attrs: { id, text, hint, contentDescription, … }, depth }] */
function readAxml(buf, resources) {
  if (!buf || buf.length < 8 || buf.readUInt16LE(0) !== 0x0003) return [];
  let p = buf.readUInt16LE(2); let strings = []; let resMap = [];
  const out = []; let depth = 0;
  const value = (raw, dataType, data) => {
    if (raw !== 0xffffffff && strings[raw] !== undefined) return { kind: 'string', v: strings[raw] };
    if (dataType === 0x01) return { kind: 'ref', v: data >>> 0 };
    if (dataType === 0x03) return { kind: 'string', v: strings[data] || '' };
    if (dataType === 0x12) return { kind: 'bool', v: data !== 0 };
    return { kind: 'other', v: data };
  };
  while (p < buf.length - 8) {
    const type = buf.readUInt16LE(p); const headerSize = buf.readUInt16LE(p + 2); const size = buf.readUInt32LE(p + 4);
    if (size <= 0) break;
    if (type === 0x0001) strings = readStringPool(buf, p);
    else if (type === 0x0180) { resMap = []; for (let i = p + headerSize; i < p + size; i += 4) resMap.push(buf.readUInt32LE(i)); }
    else if (type === 0x0102) {
      const ext = p + headerSize;
      const tag = strings[buf.readUInt32LE(ext + 4)] || '';
      const attrStart = buf.readUInt16LE(ext + 8); const attrSize = buf.readUInt16LE(ext + 10); const attrCount = buf.readUInt16LE(ext + 12);
      const attrs = {};
      for (let i = 0; i < attrCount; i++) {
        const a = ext + attrStart + i * attrSize;
        const nameIdx = buf.readUInt32LE(a + 4);
        const name = ATTR[resMap[nameIdx]] || (resMap[nameIdx] ? null : strings[nameIdx]);
        if (!name) continue;
        const raw = buf.readUInt32LE(a + 8); const dataType = buf[a + 15]; const data = buf.readUInt32LE(a + 16);
        const val = value(raw, dataType, data);
        if (name === 'id' && val.kind === 'ref') attrs.id = resources.ids.get(val.v) || (resources.names.get(val.v) || '').replace(/^id\//, '');
        else if (val.kind === 'ref') attrs[name] = resources.strings.get(val.v) ?? '';
        else if (val.kind === 'string' || val.kind === 'bool') attrs[name] = val.v;
        else if (name === 'versionCode') attrs.versionCode = val.v;
      }
      out.push({ tag, attrs, depth }); depth++;
    } else if (type === 0x0103) depth--;
    p += size;
  }
  return out;
}

// library layouts (AppCompat, Material, ExoPlayer, notifications…) are not the app's own screens
const LIBRARY = /^(abc_|design_|mtrl_|material_|m3_|notification_|select_dialog|support_simple|exo_|browser_actions|preference|custom_dialog$|ime_|tooltip|test_|fragment_bottom_sheet_mtrl|common_google|com_facebook|zxing|activity_capture|bottom_sheet_mtrl|alert_dialog|text_view_with|mr_|cast_|androidx|lb_|leanback|image_frame|item_mtrl|sdk_)/;

function analyseNative(z) {
  const resources = readResources(z.has('resources.arsc') ? z.read('resources.arsc') : null);
  const manifest = z.has('AndroidManifest.xml') ? readAxml(z.read('AndroidManifest.xml'), resources) : [];
  const pkg = (manifest[0] && manifest[0].attrs.package) || resources.pkg || '';
  const files = z.names().filter((n) => /^res\/layout[^/]*\/[^/]+\.xml$/.test(n) && !LIBRARY.test(n.split('/').pop()));
  const byScreen = new Map();
  for (const f of files) {
    const id = f.split('/').pop().replace(/\.xml$/, '');
    let nodes; try { nodes = readAxml(z.read(f), resources); } catch { continue; }
    const s = byScreen.get(id) || { id, title: id.replace(/[_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), file: f, elements: [], opens: [], variants: [] };
    if (byScreen.has(id)) s.variants.push(f);
    const seen = new Set(s.elements.map((e) => `${e.resourceId}|${e.text}|${e.contentDesc}`));
    for (const n of nodes) {
      const a = n.attrs; if (!a.id && !a.text && !a.hint && !a.contentDescription) continue;
      if (/^(include|merge|requestFocus|fragment)$/.test(n.tag) && !a.id) continue;
      const e = { type: n.tag.split('.').pop(), className: n.tag, id: a.id || '', resourceId: a.id ? `${pkg}:id/${a.id}` : '', text: typeof a.text === 'string' ? a.text : '',
        hint: typeof a.hint === 'string' ? a.hint : '', contentDesc: typeof a.contentDescription === 'string' ? a.contentDescription : '', contentDescKey: '', textKey: '', dynamicText: false, inPopup: /dialog|sheet|popup/i.test(id), opens: [] };
      // "NPR%s", "%1$d items": filled in at run time — not usable as an exact text
      if (/%(\d+\$)?[sdf]/.test(e.text)) e.dynamicText = true;
      const sig = `${e.resourceId}|${e.text}|${e.contentDesc}`; if (seen.has(sig)) continue; seen.add(sig);
      s.elements.push(e);
    }
    if (s.elements.length) byScreen.set(id, s);
  }
  const screens = [...byScreen.values()].sort((a, b) => a.id.localeCompare(b.id));
  return { appType: 'native', package: pkg, language: 'default', languages: [], screens,
    stats: { screens: screens.length, elements: screens.reduce((n, s) => n + s.elements.length, 0), withId: screens.reduce((n, s) => n + s.elements.filter((e) => e.resourceId).length, 0),
      withAccessibilityName: screens.reduce((n, s) => n + s.elements.filter((e) => e.contentDesc).length, 0), layoutsRead: files.length, librarySkipped: z.names().filter((n) => /^res\/layout/.test(n)).length - files.length } };
}

module.exports = { analyseNative, readAxml, readResources, readStringPool };
