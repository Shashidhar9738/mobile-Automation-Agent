'use strict';
/**
 * Offline self-healing calibration on a client's REAL recorded screens (no device needed).
 *
 * Panel: Self-healing → "Check healing on the recorded screens".  Command line: node scripts/calibrate-healing.js <client id> [--json out.json]
 *
 * For every element the generated tests use (the project's healing/fingerprints.json) it takes a recorded screen that
 * shows the element and asks the runtime's healer three questions:
 *   A. unchanged screen         -> should heal automatically, to the same element
 *   B. the app renamed it       -> may heal (same place/kind/neighbours) or ask a person; must never pick another element
 *   C. the element is gone      -> must NOT heal automatically (a wrong tap is worse than a stop)
 * C is the safety number: any automatic heal there is a false positive. The report suggests thresholds from the data.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const doctor = require('../env/doctor');
const { ClientStore } = require('../core/clientStore');

const DEFAULT_HOME = process.env.MAA_HOME || path.join(os.homedir(), 'MobileAutomationAgent');
const DEFAULT_JAR = path.join(__dirname, '..', '..', 'runtime', 'mobile-agent-runtime.jar');
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const xmlAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Remove the element that carries attribute name="value" (with its children). Returns null when not found. */
function removeNode(xml, name, value) {
  const re = new RegExp(`<([\\w.$-]+)\\b[^>]*\\s${name}="${esc(xmlAttr(value))}"[^>]*?(/?)>`);
  const m = re.exec(xml); if (!m) return null;
  const start = m.index; const tag = m[1];
  if (m[2] === '/') return xml.slice(0, start) + xml.slice(start + m[0].length);
  let depth = 1; const open = new RegExp(`<${esc(tag)}\\b[^>]*?(/?)>|</${esc(tag)}>`, 'g'); open.lastIndex = start + m[0].length;
  let t;
  while ((t = open.exec(xml))) {
    if (t[0].startsWith('</')) depth--; else if (t[1] !== '/') depth++;
    if (!depth) return xml.slice(0, start) + xml.slice(open.lastIndex);
  }
  return null;
}

async function main(clientId, jsonOut, { home = DEFAULT_HOME, jar = DEFAULT_JAR, javaBin = null, quiet = false } = {}) {
  const JAR = jar;
  const store = new ClientStore(home); const c = store.get(clientId);
  if (!c || !c.framework) throw new Error(`No client ${clientId} with a project.`);
  const fps = JSON.parse(fs.readFileSync(path.join(c.framework.path, 'src', 'test', 'resources', 'healing', 'fingerprints.json'), 'utf8'));
  const screensDir = path.join(store.dir(clientId), 'screens');
  const xmls = [];
  for (const d of fs.readdirSync(screensDir)) {
    const full = path.join(screensDir, d);
    if (!fs.statSync(full).isDirectory()) continue;
    for (const f of fs.readdirSync(full)) if (/\.xml$/i.test(f) && !f.startsWith('_')) xmls.push(path.join(full, f));
  }
  const cache = new Map(); const read = (f) => { if (!cache.has(f)) cache.set(f, fs.readFileSync(f, 'utf8')); return cache.get(f); };
  const java = javaBin ? { bin: javaBin } : (await doctor.findJavas())[0];
  if (!java) throw new Error('Java not found (see Computer setup).');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'calib-'));
  const heal = async (fp, xml, action) => {
    const fpF = path.join(tmp, 'fp.json'); const xF = path.join(tmp, 's.xml');
    fs.writeFileSync(fpF, JSON.stringify(fp)); fs.writeFileSync(xF, xml);
    const r = await doctor.run(java.bin, ['-jar', JAR, 'heal', fpF, xF, action], { timeout: 60000 });
    return JSON.parse(r.out.slice(r.out.indexOf('{')));
  };
  const rows = [];
  for (const [name, fp] of Object.entries(fps)) {
    // checks are never healed: only elements the tests tap or type into are measured
    if (!['tappable', 'input', 'toggle'].includes(fp.kindFamily)) { rows.push({ name, skipped: 'text used only in checks (checks are never healed)' }); continue; }
    const action = fp.kindFamily === 'input' ? 'type' : 'tap';
    const own = fp.accessibilityId ? ['content-desc', fp.accessibilityId] : fp.text ? ['text', fp.text] : null;
    const inner = !own && fp.label ? (xmls.some((f) => read(f).includes(`content-desc="${xmlAttr(fp.label)}"`)) ? ['content-desc', fp.label] : ['text', fp.label]) : null;
    const key = own || inner;
    if (!key) { rows.push({ name, skipped: 'no name, text or inner label in the description' }); continue; }
    const needle = `${key[0]}="${xmlAttr(key[1])}"`;
    // the recorded screen most like the one the element was captured on (its screen fingerprint)
    const tokens = (fp.screenFingerprint || []).map((t) => { const i = t.indexOf(':'); const k = t.slice(0, i); const v = xmlAttr(t.slice(i + 1)); return k === 'a11y' ? `content-desc="${v}"` : k === 'text' ? `text="${v}"` : k === 'id' ? `resource-id="${v}"` : null; }).filter(Boolean);
    const overlap = (f) => tokens.reduce((n, t) => n + (read(f).includes(t) ? 1 : 0), 0);
    const file = xmls.filter((f) => read(f).includes(needle)).sort((a, b) => overlap(b) - overlap(a))[0];
    if (!file) { rows.push({ name, skipped: 'no recorded screen shows it' }); continue; }
    const xml = read(file);
    const A = await heal({ ...fp, name }, xml, action);
    const top = (r) => (r.candidates || [])[0] || null;
    const same = (x, y) => !!x && !!y && JSON.stringify(x.bounds) === JSON.stringify(y.bounds);
    const renamed = xml.split(needle).join(`${key[0]}="${xmlAttr(`${key[1]} v2`)}"`);
    const B = await heal({ ...fp, name }, renamed, action);
    const removedXml = removeNode(xml, key[0], key[1]);
    const C = removedXml ? await heal({ ...fp, name }, removedXml, action) : null;
    rows.push({ name, screen: path.basename(path.dirname(file)) + '/' + path.basename(file),
      sensitive: !!A.sensitive,
      A: { decision: A.decision, conf: top(A) ? top(A).confidence : 0, second: (A.candidates || [])[1] ? A.candidates[1].confidence : 0 },
      B: { decision: B.decision, conf: top(B) ? top(B).confidence : 0, sameElement: same(top(A), top(B)) },
      C: C ? { decision: C.decision, conf: top(C) ? top(C).confidence : 0 } : null });
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  const done = rows.filter((r) => r.A);
  const count = (s, d) => done.filter((r) => r[s] && r[s].decision === d).length;
  const pct = (n, of) => `${n}/${of}${of ? ` (${Math.round((100 * n) / of)}%)` : ''}`;
  const withC = done.filter((r) => r.C);
  const falseAuto = withC.filter((r) => r.C.decision === 'AUTO_RETRY');
  const wrongB = done.filter((r) => r.B.decision === 'AUTO_RETRY' && !r.B.sameElement);
  const q = (arr, p) => { const s = arr.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
  const report = {
    client: clientId, elements: rows.length, measured: done.length, skipped: rows.filter((r) => r.skipped).length,
    A_unchanged: { auto: pct(count('A', 'AUTO_RETRY'), done.length), approvalBecauseSensitive: done.filter((r) => r.sensitive && r.A.decision === 'NEEDS_APPROVAL').length, approvalOther: done.filter((r) => !r.sensitive && r.A.decision === 'NEEDS_APPROVAL').map((r) => r.name), stop: done.filter((r) => r.A.decision === 'STOP').map((r) => r.name), medianConfidence: q(done.map((r) => r.A.conf), 0.5) },
    B_renamed: { auto: pct(count('B', 'AUTO_RETRY'), done.length), approval: count('B', 'NEEDS_APPROVAL'), stop: count('B', 'STOP'), autoToAnotherElement: wrongB.map((r) => r.name) },
    C_removed: { measured: withC.length, autoHealedToAnotherElement: falseAuto.map((r) => `${r.name} (${Math.round(r.C.conf * 100)}%)`), approval: withC.filter((r) => r.C.decision === 'NEEDS_APPROVAL').length,
      stop: withC.filter((r) => r.C.decision === 'STOP').length, highestConfidence: Math.max(0, ...withC.map((r) => r.C.conf)), p90Confidence: q(withC.map((r) => r.C.conf), 0.9) },
  };
  // threshold advice: automatic healing must stay above what a WRONG element scores when the right one is gone
  const unsafeMax = Math.max(0, ...withC.map((r) => r.C.conf), ...wrongB.map((r) => r.B.conf));
  report.advice = unsafeMax >= 0.85
    ? `Raise autoThreshold above ${Math.ceil(unsafeMax * 100) / 100}: a wrong element scored ${Math.round(unsafeMax * 100)}% when the right one was gone.`
    : `autoThreshold 0.85 is safe on these screens: the best wrong element scored ${Math.round(unsafeMax * 100)}% (margin ${Math.round((0.85 - unsafeMax) * 100)} points).`;
  if (!quiet) console.log(JSON.stringify(report, null, 1));
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ report, rows }, null, 1));
  return { report, rows };
}

module.exports = { main, removeNode };
