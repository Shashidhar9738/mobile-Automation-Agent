'use strict';
/**
 * Locator repository per client (chunks C14, C24).
 *   <clientDir>/locators.json
 * Elements have a human name, the screen they belong to, several ways to find them (strategies) with their source
 * (framework scan, LocatorForge, live screen, person) and a history. Nothing is overwritten: new strategies are
 * added, changes are recorded.
 */
const fs = require('fs');
const path = require('path');

const SOURCES = { framework: 'Found in your existing framework', locatorforge: 'From LocatorForge', apk: 'Read from the app build on this computer (Locator Finder)', screen: 'Captured from a live screen', user: 'Added by a person', healing: 'Approved self-healing change', recording: 'Recorded in the Screen analyzer', buildcompare: 'Fixed before a new build broke it (Build compare)', tryit: 'Picked from the failure screen (Try it now)' };
const STRATEGY_ORDER = ['accessibilityId', 'id', 'androidUiAutomator', 'iosPredicate', 'iosClassChain', 'name', 'className', 'xpath'];

/**
 * A locator that cannot work is refused when it is saved, not on the phone later (MAA-010): unknown strategies (css is
 * for web pages, not native apps), and XPath / UiAutomator / predicate text whose brackets or quotes do not close.
 * @returns a plain-language problem, or null when it looks valid
 */
function checkLocator(strategy, value) {
  if (!STRATEGY_ORDER.includes(strategy)) {
    return /^(css|cssSelector|linkText|partialLinkText|tagName)$/i.test(String(strategy))
      ? `"${strategy}" works only for web pages, not for native mobile apps. Use accessibilityId, id or xpath.`
      : `"${strategy}" is not a locator type the agent knows. Use one of: ${STRATEGY_ORDER.join(', ')}.`;
  }
  const v = String(value);
  if (['xpath', 'androidUiAutomator', 'iosPredicate', 'iosClassChain'].includes(strategy)) {
    const stack = []; let quote = null;
    for (const ch of v) {
      if (quote) { if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === '\'') { quote = ch; continue; }
      if (ch === '[' || ch === '(') stack.push(ch);
      else if (ch === ']' || ch === ')') { const open = stack.pop(); if (open !== (ch === ']' ? '[' : '(')) return `This ${strategy} is not valid: "${ch}" has no matching opening bracket.`; }
    }
    if (quote) return `This ${strategy} is not valid: a ${quote === '"' ? 'double' : 'single'} quote is not closed.`;
    if (stack.length) return `This ${strategy} is not valid: "${stack[stack.length - 1]}" is not closed.`;
    if (strategy === 'xpath' && !/^\(*\s*(\/|\.)/.test(v)) return 'This XPath is not valid: it must start with / or // (for example //*[@content-desc=\'Login\']).';
    if (strategy === 'xpath' && /(\/|\[|@|=|and|or)\s*$/.test(v)) return 'This XPath is not valid: it ends in the middle of an expression.';
  }
  return null;
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'element';
/** "topUpSuccessful" / "btn_login" -> "Top up successful" / "Login" */
/** Best first: always worked on a device > sometimes worked > not tried yet (by strategy type) > never matched. */
function deviceRank(st) {
  const d = st.device; if (!d) return 2;
  if (d.worked > 0) return d.didNotMatch > 0 ? 1 : 0;
  return d.didNotMatch > 0 ? 3 : 2;
}
/** Read from a build but not tried on a device yet: comes after every locator people, the team or a device provided. */
const untriedBuild = (st) => (st.source === 'apk' && deviceRank(st) === 2 ? 1 : 0);
function compareStrategies(a, b) {
  return (deviceRank(a) - deviceRank(b)) || (untriedBuild(a) - untriedBuild(b)) || (STRATEGY_ORDER.indexOf(a.strategy) - STRATEGY_ORDER.indexOf(b.strategy));
}

function humanize(field) {
  const s = String(field || '').replace(/^(btn|button|txt|tv|et|iv|lbl|img|cb|sw)[_]?(?=[A-Za-z])/i, '').replace(/(?<=[a-z0-9])_?(Btn|Button|Txt|Lbl|Img)$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-]+/g, ' ').trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Element';
}
/** "AcmeTopupPageObject" -> "Topup" when the scan detected the class prefix "Acme" (never a hard-coded client name). */
const screenOf = (cls, classPrefix) => {
  let s = String(cls || '').replace(/(PageObject|PageObj|Page|Screen|Feature)$/i, '');
  if (classPrefix && s.startsWith(classPrefix) && s.length > classPrefix.length) s = s.slice(classPrefix.length);
  return s || 'App';
};

// ---------------------------------------------------------------- similarity (shared with matching)
const STOP = new Set(['the', 'a', 'an', 'button', 'btn', 'field', 'link', 'tab', 'icon', 'screen', 'page', 'text', 'label', 'option', 'menu', 'on', 'to', 'of']);
const tokens = (s) => new Set(String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t && !STOP.has(t)));
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function similarity(a, b) {
  if (!a || !b) return 0;
  if (norm(a) === norm(b)) return 1;
  const A = tokens(a); const B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; A.forEach((t) => { if (B.has(t)) inter++; });
  const jac = inter / (A.size + B.size - inter);
  const contain = inter === Math.min(A.size, B.size) ? 0.85 * (Math.min(A.size, B.size) / Math.max(A.size, B.size)) + 0.1 : 0;
  return Math.max(jac, contain);
}

class LocatorRepo {
  constructor(clientDir) { this.file = path.join(clientDir, 'locators.json'); }

  load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return { schemaVersion: 1, elements: {} }; } }

  /**
   * How a screen is reached: the labels tapped from the Home screen (or the Login screen for screens before login),
   * as recorded by the explorer or the path recorder. Used to open a screen a test case does not open itself.
   */
  setScreenPath(db, screen, labels, from = 'Home') {
    const p = (labels || []).map((l) => String(l).trim()).filter(Boolean);
    if (!screen || !p.length || / - failed here$/.test(screen)) return false;
    db.screens = db.screens || {};
    // the shortest recorded way in wins: a longer path to the same name usually went through another screen
    const cur = db.screens[screen];
    if (cur && cur.from === from && cur.path.length <= p.length) return false;
    db.screens[screen] = { path: p, from, at: new Date().toISOString() };
    return true;
  }

  save(db) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const t = `${this.file}.tmp`; fs.writeFileSync(t, JSON.stringify(db, null, 1)); fs.renameSync(t, this.file); }

  /**
   * Add an element or a new strategy for it. Existing strategies are never replaced.
   * @returns {{key, added: boolean}}
   */
  add(db, { name, screen, platform = 'both', strategy, value, source = 'user', field = null, appVersion = '', fingerprint = null }) {
    if (!name || !strategy || value === undefined || value === null || value === '') throw new Error('A locator needs a name, a strategy and a value.');
    if (!SOURCES[source]) throw new Error(`Unknown source ${source}`);
    const problem = checkLocator(strategy, value);
    if (problem && source === 'user') throw new Error(problem);
    if (problem) return { key: null, added: false, invalid: problem };   // imports skip a locator that cannot work
    const key = `${slug(screen)}.${slug(name)}`;
    const now = new Date().toISOString();
    const el = db.elements[key] || (db.elements[key] = { key, name, screen: screen || 'App', field, strategies: [], history: [], createdAt: now });
    if (field && !el.field) el.field = field;
    // the latest captured fingerprint (ids, text, type, position, screen) lets self-healing recognise the element later
    if (fingerprint && JSON.stringify(fingerprint) !== JSON.stringify(el.fingerprint)) {
      el.history.push({ at: now, change: el.fingerprint ? 'fingerprint updated' : 'fingerprint captured', value: fingerprint.text || fingerprint.accessibilityId || fingerprint.resourceId || '', source });
      el.fingerprint = fingerprint;
    }
    if (el.strategies.some((s) => s.platform === platform && s.strategy === strategy && s.value === value)) return { key, added: false };
    el.strategies.push({ platform, strategy, value, source, addedAt: now, appVersion, verified: source === 'screen' });
    el.strategies.sort(compareStrategies);
    el.history.push({ at: now, change: `added ${platform} ${strategy}`, value, source });
    return { key, added: true };
  }

  /** Seed from the framework scan's locator rows (C07). Returns how many strategies were new. */
  importFromScan(rows, { classPrefix = null } = {}) {
    const db = this.load(); let added = 0;
    const prefix = classPrefix ? String(classPrefix).split(/[ /(]/)[0] : null;
    for (const r of rows || []) {
      const platform = r.platform === 'android' ? 'android' : r.platform === 'ios' ? 'ios' : 'both';
      if (this.add(db, { name: humanize(r.field), screen: screenOf(r.class, prefix), platform, strategy: r.strategy, value: r.value, source: 'framework', field: `${r.class}.${r.field}` }).added) added++;
    }
    this.repointMovedFields(db, rows || []);
    this.save(db); return added;
  }

  /**
   * A field the team moved (e.g. a repeated locator now declared once in CommonPageObj): the element points to the
   * class that declares the same locator today, so generated tests reuse it instead of declaring it again.
   * An element whose locator is nowhere in the project any more keeps its entry unchanged.
   */
  repointMovedFields(db, rows) {
    if (!rows.length) return 0;
    const declared = new Set(rows.map((r) => `${r.class}.${r.field}`));
    const byLocator = new Map();
    for (const r of rows) { const k = `${r.strategy}
${r.value}`; if (!byLocator.has(k)) byLocator.set(k, []); byLocator.get(k).push(r); }
    let moved = 0;
    for (const el of Object.values(db.elements)) {
      if (!el.field || declared.has(el.field)) continue;
      const score = new Map();
      for (const st of el.strategies || []) {
        for (const r of byLocator.get(`${st.strategy}
${st.value}`) || []) {
          const rp = r.platform === 'android' || r.platform === 'ios' ? r.platform : 'both';
          if (rp !== 'both' && st.platform !== 'both' && rp !== st.platform) continue;
          const f = `${r.class}.${r.field}`; score.set(f, (score.get(f) || 0) + 1);
        }
      }
      const common = (f) => (/^Common/.test(f) ? 1 : 0);
      const best = [...score].sort((a, b) => b[1] - a[1] || common(b[0]) - common(a[0]) || a[0].localeCompare(b[0]))[0];
      if (!best) continue;
      (el.history = el.history || []).push({ at: new Date().toISOString(), change: 'moved in the project', value: `${el.field} -> ${best[0]}`, source: 'framework' });
      el.field = best[0]; moved++;
    }
    return moved;
  }

  /**
   * Learn from a test run which way actually found each element (target/locator-usage.json written by the
   * generated Locator class). Counts are kept per strategy and the order is re-ranked: ways that worked on the
   * device first, ways that never matched last. Nothing is deleted.
   * @param rows      [{element, platform, by, worked, didNotMatch}]
   * @param nameToKey { elementName: repoKey } (from the project's fingerprints.json)
   */
  learnFromUsage(rows, nameToKey, runId = '') {
    const db = this.load(); const now = new Date().toISOString(); const touched = new Set(); let counted = 0;
    const byName = (n) => { const m = Object.values(db.elements).filter((e) => e.name.toLowerCase() === String(n).toLowerCase()); return m.length === 1 ? m[0].key : null; };
    for (const r of rows || []) {
      // older projects have fingerprints without the repository key: fall back to a unique element name
      const key = nameToKey[r.element] || byName(r.element); const el = key && db.elements[key]; if (!el) continue;
      const by = String(r.by || ''); const val = by.slice(by.indexOf(': ') + 2);
      const plat = /ios/i.test(r.platform) ? 'ios' : 'android';
      const st = el.strategies.find((x) => x.value === val && (x.platform === plat || x.platform === 'both'));
      if (!st) continue;
      st.device = st.device || { worked: 0, didNotMatch: 0 };
      st.device.worked += Number(r.worked) || 0; st.device.didNotMatch += Number(r.didNotMatch) || 0; st.device.lastAt = now;
      if (st.device.worked > 0) st.verified = true;
      touched.add(key); counted++;
    }
    const reranked = [];
    for (const key of touched) {
      const sig = (e) => JSON.stringify(e.strategies.map((x) => [x.platform, x.strategy, x.value]));
      const el = db.elements[key]; const before = sig(el);
      el.strategies.sort(compareStrategies);
      if (sig(el) !== before) {
        el.history.push({ at: now, change: 're-ranked from device results', value: `${el.strategies[0].strategy}: ${el.strategies[0].value}`, source: 'screen', runId });
        reranked.push(el.name);
      }
    }
    this.save(db);
    return { counted, elements: touched.size, reranked };
  }

  /** Remove one strategy (by a person). Recorded in history; the element stays. */
  removeStrategy(key, index) {
    const db = this.load(); const el = db.elements[key]; if (!el || !el.strategies[index]) throw new Error('Locator not found.');
    const [s] = el.strategies.splice(index, 1);
    el.history.push({ at: new Date().toISOString(), change: `removed ${s.platform} ${s.strategy}`, value: s.value, source: 'user' });
    this.save(db); return el;
  }

  /**
   * Find the known element that a step means ("Next", "Amount field", "Account Top-up").
   * Looks at element names, framework field names and text/accessibility values.
   * @returns [{key, name, screen, score}] best first
   */
  match(phrase, { screen = '', db = null } = {}) {
    const data = db || this.load(); const out = [];
    for (const el of Object.values(data.elements)) {
      const values = el.strategies.filter((s) => ['accessibilityId', 'name'].includes(s.strategy) || /text|label|content-desc|@name/.test(s.value)).map((s) => s.value.replace(/^.*['"]([^'"]+)['"].*$/, '$1'));
      let score = Math.max(similarity(phrase, el.name), ...values.map((v) => similarity(phrase, v)), el.field ? similarity(phrase, el.field.split('.').pop()) : 0);
      if (screen && score > 0) score = Math.min(1, score + (similarity(screen, el.screen) >= 0.5 ? 0.05 : -0.05));
      // known only from the app build (Locator Finder): chosen by itself only on the screen the step is about; on any
      // other screen it is a suggestion for a person ("Login" must not become an OK button of the Forgot PIN screen)
      const buildOnly = el.strategies.length > 0 && el.strategies.every((s) => s.source === 'apk' && deviceRank(s) === 2);
      if (buildOnly && !(screen && similarity(screen, el.screen) >= 0.5)) score = Math.min(score, 0.75);
      if (score >= 0.4) out.push({ key: el.key, name: el.name, screen: el.screen, score: Math.round(score * 100) / 100, buildOnly });
    }
    // among confident matches, an element known from the framework, a person or a device wins over a build-only one
    const late = (x) => (x.score >= 0.8 && x.buildOnly ? 1 : 0);
    const conf = (x) => (x.score >= 0.8 ? 0 : 1);
    return out.sort((a, b) => (conf(a) - conf(b)) || (late(a) - late(b)) || (b.score - a.score)).slice(0, 5).map(({ buildOnly, ...m }) => m);
  }
}

module.exports = { checkLocator, LocatorRepo, humanize, screenOf, similarity, SOURCES, STRATEGY_ORDER, slug, compareStrategies };
