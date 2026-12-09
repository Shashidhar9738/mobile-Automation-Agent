'use strict';
/**
 * Locator Finder (C57) — the agent's own LocatorForge, running on this computer (an app build never leaves it).
 *
 * Reads an Android build (APK) without a device:
 *  - SDUI mode (server-driven (SDUI) apps): the bundled screens in assets/screens/*.json and the label
 *    tables in assets/init (content_description.json, en.json, ar.json…). Each UI component's accessibility name and
 *    text are resolved the way the app does it ("{{$global.content_descriptions.login_page.next_button}}" → "Next"),
 *    and the screens a component opens ($href <app>:screen:…) are recorded as navigation.
 *  - Native mode: compiled layouts (res/layout*.xml, binary XML) with resources.arsc for ids and strings → see
 *    ./nativeLayouts.js.
 *
 * Output: { appType, screens: [{ id, title, file, elements: [...], opens: [...] }], languages, stats }
 * and toLocators() → the rows the locator repository imports ({ screen, name, strategy, value, platform, note }).
 */
const fs = require('fs');
const path = require('path');
const { readZip } = require('../core/zipReader');

const UI_TYPES = new Set(['label', 'button', 'textfield', 'textarea', 'image', 'checkbox', 'radio', 'radio_group', 'switch', 'toggle',
  'slider', 'dropdown', 'spinner', 'html', 'web-container', 'video', 'map', 'otp', 'pin', 'search', 'chip']);
const ACTION_KEYS = ['action', 'href', 'actions'];

const humanize = (s) => String(s || '').replace(/\.json$/i, '').replace(/[_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
  .replace(/\s+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());
const xq = (s) => (String(s).includes("'") ? `concat('${String(s).split("'").join("', \"'\", '")}')` : `'${s}'`);

/** Read the build into a ZIP view (path or Buffer). */
function openBuild(input) {
  const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
  let z; try { z = readZip(buf); } catch { throw new Error('This file is not an app build (APK/IPA are ZIP archives).'); }
  return z;
}

/** Which kind of app this is: 'sdui' when bundled screen JSON exists, else 'native'. */
function detectType(z) {
  const names = z.names();
  if (names.some((n) => /^assets\/screens\/[^/]+\.json$/i.test(n)) && names.some((n) => /^assets\/init\/[^/]+\.json$/i.test(n))) return 'sdui';
  if (names.some((n) => /^Payload\/[^/]+\.app\//.test(n))) return 'ios';
  return 'native';
}

function jsonOf(z, name) { try { return JSON.parse(z.text(name)); } catch { return null; } }

/** Value at "a.b.c" in obj (or undefined). */
function at(obj, dotted) { let o = obj; for (const k of dotted.split('.')) { if (o === null || o === undefined || typeof o !== 'object') return undefined; o = o[k]; } return o; }

/**
 * Resolve a SDUI template against the label tables: "{{$global.strings.next}}" → "Next".
 * Returns { value, dynamic } — dynamic when part of it is only known at run time (server data, $get, $cache…).
 */
function resolveTemplate(raw, tables) {
  if (typeof raw !== 'string') return { value: '', dynamic: false };
  // text computed by code ({{ function() { … } }}, conditions, $get/$cache/$jason values) is only known at run time
  if (/\{\{[\s\S]*(function\s*\(|=>|\?|\$get\b|\$cache\b|\$jason\b|\$params\b|#if|#each)/.test(raw)) return { value: '', dynamic: true };
  let dynamic = false;
  const value = raw.replace(/\{\{([\s\S]*?)\}\}/g, (_m, inner) => {
    const expr = inner.trim();
    const g = /^\$global\.(content_descriptions|strings)\.([\w.]+)$/.exec(expr);
    if (g) {
      const v = at(g[1] === 'strings' ? tables.strings : tables.contentDescriptions, g[2]);
      if (typeof v === 'string') return v;
    }
    dynamic = true; return '';
  }).replace(/\s+/g, ' ').trim();
  if (/\{\{|\}\}/.test(value)) return { value: '', dynamic: true };
  return { value, dynamic: dynamic || (/\{\{/.test(raw) && !value) };
}

/** Screens a component (or a named head action) opens: "<app>:screen:login_pin_screen" → "login_pin_screen". */
function opensFrom(node, headActions, depth = 0, seen = new Set()) {
  const out = new Set();
  const walk = (n, d) => {
    if (!n || d > 6) return;
    if (typeof n === 'string') {
      const m = /:screen:([\w-]+)/.exec(n); if (m) out.add(m[1]);
      return;
    }
    if (Array.isArray(n)) { n.forEach((x) => walk(x, d + 1)); return; }
    if (typeof n === 'object') {
      if (typeof n.trigger === 'string' && headActions && headActions[n.trigger] && !seen.has(n.trigger) && depth < 3) {
        seen.add(n.trigger); for (const s of opensFrom(headActions[n.trigger], headActions, depth + 1, seen)) out.add(s);
      }
      for (const [k, v] of Object.entries(n)) { if (k === 'components' || k === 'style') continue; walk(v, d + 1); }
    }
  };
  walk(node, 0);
  return [...out];
}

/** All UI components of one SDUI screen (walks body, templates, popups, bottom sheets). */
function sduiScreen(doc, id, file, tables) {
  const headActions = (doc && doc.$jason && doc.$jason.head && doc.$jason.head.actions) || {};
  const elements = []; const opens = new Set(); const seen = new Set();
  const walk = (n, ctx) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach((x) => walk(x, ctx)); return; }
    if (typeof n.type === 'string' && UI_TYPES.has(n.type)) {
      const cdRaw = n.contentDescription || n.content_description || n.accessibility_label || n.accessibilityLabel || '';
      const cd = resolveTemplate(cdRaw, tables);
      const txt = resolveTemplate(n.text || n.title || '', tables);
      const hint = resolveTemplate(n.placeholder || n.hint || '', tables);
      const cdKey = (/content_descriptions\.([\w.]+)/.exec(cdRaw) || [])[1] || '';
      const textKey = (/strings\.([\w.]+)/.exec(n.text || n.title || '') || [])[1] || '';
      const action = ACTION_KEYS.map((k) => n[k]).filter(Boolean);
      const go = action.length ? opensFrom(action, headActions) : [];
      go.forEach((s) => opens.add(s));
      // the same pop-up or row is often written several times on a screen: keep one
      const sig = `${n.type}|${cd.value}|${txt.value}|${hint.value}|${n.id || ''}|${go.join(',')}|${ctx.popup ? 'popup' : ''}`;
      if ((cd.value || txt.value || hint.value || n.id) && !seen.has(sig)) {
        seen.add(sig);
        elements.push({ type: n.type, id: n.id || '', contentDesc: cd.value, contentDescKey: cdKey, text: txt.value, textKey,
          hint: hint.value, dynamicText: txt.dynamic, inPopup: !!ctx.popup, opens: go });
      }
    }
    const popup = ctx.popup || /popup|bottom\.sheet|alert/.test(String(n.type || ''));
    for (const [k, v] of Object.entries(n)) { if (k === 'style') continue; walk(v, { popup }); }
  };
  walk(doc && doc.$jason, { popup: false });
  // anything else in the head (named actions not tied to a component) still tells which screens are reachable
  for (const s of opensFrom(headActions, null)) opens.add(s);
  opens.delete(id);
  const title = resolveTemplate(at(doc, '$jason.head.title') || '', tables).value || humanize(id);
  return { id, title: humanize(id), appTitle: title, file, elements, opens: [...opens].sort() };
}

/**
 * Analyse an SDUI build. language: which strings table names elements ('en' by default); all languages present are
 * read so a locator can match the app in another language too.
 */
function analyseSdui(z, { language = 'en' } = {}) {
  const names = z.names();
  const cdDoc = jsonOf(z, 'assets/init/content_description.json') || {};
  const contentDescriptions = cdDoc.content_descriptions || cdDoc;
  const langs = names.map((n) => /^assets\/init\/([a-z]{2}(?:[-_][A-Za-z]{2})?)\.json$/.exec(n)).filter(Boolean).map((m) => m[1]);
  const stringsOf = (l) => { const d = jsonOf(z, `assets/init/${l}.json`) || {}; return d.strings || d; };
  const main = langs.includes(language) ? language : (langs.includes('en') ? 'en' : langs[0]);
  const tables = { contentDescriptions, strings: main ? stringsOf(main) : {} };
  const others = langs.filter((l) => l !== main).map((l) => ({ lang: l, tables: { contentDescriptions, strings: stringsOf(l) } }));
  const files = names.filter((n) => /^assets\/(screens|init)\/[^/]+\.json$/i.test(n))
    .filter((n) => { const d = jsonOf(z, n); return d && d.doc_type === 'screen' || (d && d.$jason && /assets\/screens\//.test(n)); });
  const screens = [];
  for (const f of files) {
    const doc = jsonOf(z, f); if (!doc) continue;
    const id = (/:screen:([\w-]+)/.exec(doc.url || '') || [])[1] || path.basename(f, '.json');
    const s = sduiScreen(doc, id, f, tables);
    // the same components in the other languages (texts only: accessibility names usually stay the same)
    if (others.length) {
      const alt = others.map((o) => ({ lang: o.lang, s: sduiScreen(doc, id, f, o.tables) }));
      s.elements.forEach((e, i) => { e.texts = {}; for (const a of alt) { const ae = a.s.elements[i]; if (ae && ae.text && ae.text !== e.text) e.texts[a.lang] = ae.text; } });
    }
    screens.push(s);
  }
  screens.sort((a, b) => a.id.localeCompare(b.id));
  const elements = screens.reduce((n, s) => n + s.elements.length, 0);
  return { appType: 'sdui', language: main, languages: langs, screens,
    stats: { screens: screens.length, elements, withAccessibilityName: screens.reduce((n, s) => n + s.elements.filter((e) => e.contentDesc).length, 0),
      links: screens.reduce((n, s) => n + s.opens.length, 0), contentDescriptions: Object.keys(contentDescriptions || {}).length } };
}

/** Analyse a build file or buffer: { appType, screens, stats, … }. mode: 'auto' | 'sdui' | 'native'. */
function analyseBuild(input, { mode = 'auto', language = 'en' } = {}) {
  const z = openBuild(input);
  const type = detectType(z);
  if (type === 'ios') throw new Error('iPhone builds (IPA) are not read yet — use the Android build of the same app.');
  const native = () => require('./nativeLayouts').analyseNative(z);
  if (mode === 'native') return native();
  if (mode === 'sdui') { if (type !== 'sdui') throw new Error('This build has no server-driven screens (assets/screens). Use "native" or "auto".'); return analyseSdui(z, { language }); }
  // auto: many apps mix both — server-driven screens plus a few native ones (camera, document scan, error pages)
  if (type !== 'sdui') return native();
  const a = analyseSdui(z, { language }); const b = native();
  const screens = [...a.screens, ...b.screens];
  return { appType: b.screens.length ? 'sdui+native' : 'sdui', package: b.package, language: a.language, languages: a.languages, screens,
    stats: { screens: screens.length, elements: a.stats.elements + b.stats.elements, withAccessibilityName: a.stats.withAccessibilityName + b.stats.withAccessibilityName,
      withId: b.stats.withId, links: a.stats.links, sduiScreens: a.screens.length, nativeScreens: b.screens.length } };
}

/**
 * Locator rows for the repository. Per element, best first:
 *  - accessibility id = the resolved content description (Android content-desc / iOS accessibility identifier), when it
 *    is unique on its screen;
 *  - xpath on the text (Android @text, iOS @label/@name) — Compose apps put the text on an inner node, so the tappable
 *    parent is matched by what it contains;
 *  - when an accessibility name is shared on the screen (e.g. Cancel and Next both "login button"), name + text together.
 */
function toLocators(result) {
  const rows = [];
  for (const s of result.screens) {
    const cdCount = {}; s.elements.forEach((e) => { if (e.contentDesc) cdCount[e.contentDesc] = (cdCount[e.contentDesc] || 0) + 1; });
    const used = new Set();
    for (const e of s.elements) {
      if (e.type === 'space') continue;
      const label = e.text && !e.dynamicText ? e.text : e.contentDesc || e.hint || humanize((e.contentDescKey || '').split('.').pop() || e.id);
      if (!label) continue;
      let name = label.length > 60 ? `${label.slice(0, 57)}…` : label;
      if (used.has(`${name}|${e.type}`)) { let k = 2; while (used.has(`${name} ${k}|${e.type}`)) k++; name = `${name} ${k}`; }
      used.add(`${name}|${e.type}`);
      const base = { screen: s.title, name, platform: 'both', note: [e.type, e.inPopup ? 'in a pop-up' : '', e.opens.length ? `opens ${e.opens.join(', ')}` : ''].filter(Boolean).join(' · ') };
      const unique = e.contentDesc && cdCount[e.contentDesc] === 1;
      if (e.resourceId) rows.push({ ...base, platform: 'android', strategy: 'id', value: e.resourceId });   // native layouts: the id is the most stable
      if (unique) rows.push({ ...base, strategy: 'accessibilityId', value: e.contentDesc });
      if (e.text && !e.dynamicText) {
        const t = xq(e.text);
        if (e.contentDesc && !unique) rows.push({ ...base, strategy: 'xpath', value: `//*[@content-desc=${xq(e.contentDesc)}][@text=${t} or .//*[@text=${t}]] | //*[@name=${xq(e.contentDesc)}][@label=${t}]` });
        rows.push({ ...base, strategy: 'xpath', value: /button|checkbox|radio|image/.test(e.type) ? `//*[@clickable='true'][@text=${t} or .//*[@text=${t}]] | //*[@label=${t}]` : `//*[@text=${t}] | //*[@label=${t}]` });
      } else if (e.contentDesc && !unique) {
        rows.push({ ...base, strategy: 'xpath', value: `(//*[@content-desc=${xq(e.contentDesc)}] | //*[@name=${xq(e.contentDesc)}])[1]`, note: `${base.note} · name shared on this screen — first one` });
      }
      if (e.type === 'textfield' && e.hint) rows.push({ ...base, strategy: 'xpath', value: `//*[@hint=${xq(e.hint)}] | //*[@placeholderValue=${xq(e.hint)}]` });
    }
  }
  return rows;
}

/** Search like LocatorForge's: words in screen, name, text, accessibility name or keys; best matches first. */
function search(result, query, limit = 50) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits = [];
  for (const s of result.screens) {
    for (const e of s.elements) {
      const hay = `${s.id} ${s.title} ${e.contentDesc} ${e.text} ${e.hint} ${e.contentDescKey} ${e.textKey} ${Object.values(e.texts || {}).join(' ')}`.toLowerCase();
      const score = words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0);
      if (score) hits.push({ score: score / words.length + ((e.contentDesc || e.text).toLowerCase() === query.toLowerCase() ? 1 : 0), screen: s.title, screenId: s.id, ...e });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** CSV in LocatorForge's column layout (screen,name,strategy,value,platform,note), so existing importers read it. */
function toCsv(rows) {
  const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return ['screen,name,strategy,value,platform,note', ...rows.map((r) => [r.screen, r.name, r.strategy, r.value, r.platform, r.note || ''].map(q).join(','))].join('\n');
}

/** Screen-to-screen links ("how each screen is reached") for the locator repository's screen paths. */
function navigation(result) {
  const byId = new Map(result.screens.map((s) => [s.id, s]));
  const edges = [];
  for (const s of result.screens) {
    for (const e of s.elements) for (const t of e.opens) if (byId.has(t)) edges.push({ from: s.title, to: byId.get(t).title, via: e.contentDesc || e.text || e.type });
  }
  return edges;
}

module.exports = { analyseBuild, analyseSdui, detectType, openBuild, resolveTemplate, opensFrom, toLocators, search, toCsv, navigation, humanize };
