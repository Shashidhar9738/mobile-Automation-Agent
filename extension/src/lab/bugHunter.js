'use strict';
/**
 * 0.10.29 App Lab: bug hunter. Explores the app by itself for a set time, the way a curious tester would: taps what it
 * has not tried yet, types odd values into fields (empty, very long, emoji, symbols, negative numbers, accents), turns
 * the phone, sends the app to the background and back, scrolls, goes back - and, on a cloud phone, cuts the network for
 * a few seconds. Everything it sees go wrong becomes a finding with a screenshot and the exact actions that led there:
 *   crash     the app stopped ("… has stopped") or closed by itself
 *   frozen    "… isn't responding", or a spinner that never goes away
 *   error     the app showed an error message
 *   blank     an empty screen (nothing to read, nothing to tap)
 *   leak      raw developer text on screen: null, undefined, NaN, %s, {0}, [object Object], error codes / stack traces
 * Safety: it never taps anything that pays, confirms, sends, deletes or logs out (explorer's UNSAFE / FINAL / action
 * words) and never presses Enter, so it does not submit forms. Random choices come from a seed, so a run can be repeated.
 */
const fs = require('fs');
const path = require('path');
const SCR = require('./screen');
const RUN = require('../run/runner');
const { UNSAFE, FINAL, DIALOG_BUTTON } = require('../integrations/explorer');

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));
/** Never tapped by the hunter: completes something, or leaves the area under test. */
// a button that DOES the thing ("Send", "Pay now", "Confirmar") - a tile that opens a screen ("Send money") is fine
const NO_TAP = new RegExp([
  /\b(confirm|submit|proceed|approve|accept|authori[sz]e|delete|remove|log ?out|sign ?out|deactivat|close account|block|call|share|download|upload|camera|gallery|scan|rate us|update app|pay now|send now|transfer now|buy now)\b/.source,
  /^\s*(send|pay|transfer|buy|purchase|withdraw|deposit|ok|yes|enviar|pagar|transferir|comprar|retirar|depositar|s[ií])\s*$/.source,
  /confirmar|aceptar|eliminar|borrar|cerrar sesi[oó]n|^\s*salir\s*$|llamar|compartir|descargar/.source,
].join('|'), 'i');
/** On a screen with input fields these would send what was typed (a login, a form): not tapped. */
const SUBMIT = /\b(log ?in|sign ?in|next|continue|verify|validate|save|done|ok|go|search|apply)\b|iniciar sesi[oó]n|entrar|acceder|siguiente|continuar|verificar|guardar|aceptar|buscar/i;
const ODD_VALUES = [
  { label: 'empty', value: ' ' },
  { label: 'very long', value: '9'.repeat(64) },
  { label: 'letters in a number field', value: 'abcXYZ' },
  { label: 'symbols', value: `<>'"%;&()$#@!` },
  { label: 'emoji', value: '😀💸🔥' },
  { label: 'negative', value: '-1' },
  { label: 'zero', value: '0' },
  { label: 'decimal', value: '0.001' },
  { label: 'accents', value: 'ñáéíóú ÑÁÉ' },
  { label: 'spaces around', value: '  12 34  ' },
];
const LEAK = /\b(null|undefined|NaN)\b|%[sd@]|\{\d\}|\{\{\w+\}\}|\[object Object\]|Exception\b|at [\w.$]+\([\w.]+:\d+\)|\b[A-Z_]{3,}_[A-Z_]{3,}\b/;

/** Small seeded random numbers (mulberry32): the same seed repeats the same run. */
function rng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Problems a screen shows by itself. */
function inspect(xml, { appPackage = '' } = {}) {
  const out = [];
  const sys = SCR.systemProblem(xml);
  if (sys) out.push({ kind: sys.kind, message: sys.message });
  const said = RUN.appMessage(xml); if (said && !sys) out.push({ kind: 'error', message: said });
  const list = SCR.nodes(xml);
  const own = appPackage ? list.filter((n) => !n.pkg || n.pkg === appPackage) : list;
  const readable = own.filter((n) => (n.text || n.acc) && n.visible);
  if (own.length && !readable.length && !own.some((n) => n.clickable) && !SCR.busy(xml)) out.push({ kind: 'blank', message: 'The screen is empty: nothing to read and nothing to tap.' });
  for (const n of readable) {
    const t = `${n.text} ${n.acc}`;
    const m = LEAK.exec(t);
    if (m && !/^(null|undefined)$/i.test(n.id)) { out.push({ kind: 'leak', message: `Raw developer text on screen: "${(n.text || n.acc).slice(0, 80)}"` }); break; }
  }
  return out;
}

/** What the hunter may tap on this screen, least tried first. */
function candidates(list, tried, screenKey) {
  const form = list.some((n) => n.field);
  return list.filter((n) => n.clickable && n.enabled && n.visible && n.bounds && (n.bounds[2] - n.bounds[0]) > 4 && (n.bounds[3] - n.bounds[1]) > 4)
    .map((n) => ({ n, label: SCR.labelOf(n) || n.id.replace(/^.*[:/]/, '') || n.cls.replace(/^.*\./, '') }))
    .filter(({ n, label }) => !n.field && !NO_TAP.test(label) && !(form && SUBMIT.test(label)) && !UNSAFE.test(label) && !FINAL.test(label))
    .map((c) => ({ ...c, tries: tried.get(`${screenKey}|${c.label}`) || 0 }));
}

/**
 * Hunt for bugs.
 * @param o.minutes / o.maxActions  how long
 * @param o.chaos     { rotate, background, network } extra moves (network needs o.net = controller)
 * @param o.seed      repeatable random choices
 * @returns { findings:[{kind,message,screen,trail,pngFile,xmlFile,at}], actions, screens, seed, minutes }
 */
async function hunt(wd, o = {}) {
  const { dir, appPackage = '', minutes = 10, maxActions = 300, seed = Date.now() % 100000, chaos = { rotate: true, background: true, network: false }, net = null,
    sleep = sleepDefault, log = () => {}, stop = () => false, redact = [], now = () => Date.now() } = o;
  fs.mkdirSync(dir, { recursive: true });
  const rand = rng(seed); const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const hide = (x) => redact.filter((s) => s && String(s).length >= 4).reduce((t, s) => t.split(String(s)).join('******'), String(x));
  const end = now() + minutes * 60000;
  const tried = new Map(); const screens = new Set(); const findings = []; const seen = new Set();
  const trail = []; let actions = 0; let busySince = null;
  // the app in front, then a usable screen (splash screens take a while)
  if (appPackage) { const c0 = (await wd.currentApp().catch(() => ({}))).currentPackage || ''; if (c0 && c0 !== appPackage) { await wd.activate(appPackage).catch(() => {}); await sleep(2000); } }
  await require('./player').waitReady(wd, { sleep });

  const note = async (f, xml) => {
    const sig = `${f.kind}|${SCR.norm(f.message).replace(/\d+/g, '#')}`;
    if (seen.has(sig)) { const old = findings.find((x) => x.sig === sig); if (old) old.times++; return; }
    seen.add(sig);
    const base = path.join(dir, `finding${String(findings.length + 1).padStart(2, '0')}`);
    let pngFile = null; try { fs.writeFileSync(`${base}.png`, await wd.screenshot()); pngFile = `${base}.png`; } catch { /* gone */ }
    fs.writeFileSync(`${base}.xml`, hide(xml || ''));
    findings.push({ ...f, sig, times: 1, trail: trail.slice(-12), pngFile, xmlFile: `${base}.xml`, at: new Date().toISOString(), screenTexts: SCR.texts(xml).slice(0, 6) });
    log(`Found (${f.kind}): ${f.message}`);
  };

  const backIntoApp = async () => {
    if (!appPackage) return;
    const cur = (await wd.currentApp().catch(() => ({}))).currentPackage || '';
    if (cur && cur !== appPackage) { await wd.activate(appPackage).catch(() => {}); await sleep(3000); trail.push('(the agent opened the app again)'); }
  };

  while (now() < end && actions < maxActions && !stop()) {
    const xml = await wd.source().catch(() => '');
    const list = SCR.nodes(xml);
    const key = [...SCR.tokens(xml)].sort().slice(0, 25).join('|');
    screens.add(key);
    // a spinner that stays: frozen after 60 s on the same screen
    if (SCR.busy(xml)) { busySince = busySince || now(); if (now() - busySince > 60000) { await note({ kind: 'frozen', message: 'A loading spinner stayed for more than a minute.' }, xml); busySince = null; await wd.back().catch(() => {}); } else { await sleep(2000); continue; } }
    else busySince = null;
    for (const f of inspect(xml, { appPackage })) await note(f, xml);
    // dismiss system crash dialogs / app error pop-ups so the hunt can go on
    const dlg = list.find((n) => n.clickable && DIALOG_BUTTON.test(SCR.labelOf(n).trim()) && /^(ok|okay|close|dismiss|cerrar|aceptar)$/i.test(SCR.labelOf(n).trim()));
    if (dlg && (inspect(xml, { appPackage }).length)) { await wd.tapAt(...SCR.centre(dlg)).catch(() => {}); trail.push(`Tap "${SCR.labelOf(dlg)}" (close the message)`); await sleep(1500); continue; }
    const cur = appPackage ? ((await wd.currentApp().catch(() => ({}))).currentPackage || '') : '';
    if (appPackage && cur && cur !== appPackage) {
      const lastMove = trail[trail.length - 1] || '';
      if (!/^Press Back|background/.test(lastMove)) await note({ kind: 'crash', message: `The app closed by itself (${cur} came to the front).` }, xml);
      await backIntoApp(); continue;
    }

    // choose a move: mostly taps on what was tried least, sometimes typing, sometimes chaos
    const fields = list.filter((n) => n.field && n.enabled && n.visible && !n.password);
    const cands = candidates(list, tried, key);
    const r = rand(); actions++;
    try {
      if (fields.length && r < 0.25) {
        const f = pick(fields); const v = pick(ODD_VALUES);
        const loc = SCR.locatorsFor(f, list)[0] || { strategy: 'xpath', value: SCR.labelXpath(SCR.labelOf(f) || '', { field: true }) };
        const el = await wd.find(loc.strategy, loc.value).catch(() => null);
        if (el) { await wd.click(el).catch(() => {}); await wd.type(el, v.value); await wd.hideKeyboard(); trail.push(`Type a ${v.label} value ("${v.value.trim() || ' '}") into "${SCR.labelOf(f) || 'a field'}"`); }
      } else if (chaos.rotate && r < 0.30) {
        await wd.rotate('LANDSCAPE'); await sleep(1500); await wd.rotate('PORTRAIT'); trail.push('Turn the phone sideways and back');
      } else if (chaos.background && r < 0.34) {
        await wd.background(3); trail.push('Send the app to the background for 3 s');
      } else if (chaos.network && net && r < 0.37) {
        await net.offline(true); trail.push('Network off for 5 s'); await sleep(5000); await net.offline(false);
      } else if (r < 0.42) {
        await wd.scroll(rand() < 0.7 ? 'down' : 'up'); trail.push('Scroll');
      } else if (!cands.length || r < 0.50) {
        await wd.back(); trail.push('Press Back');
      } else {
        const least = Math.min(...cands.map((c) => c.tries));
        const c = pick(cands.filter((x) => x.tries === least));
        tried.set(`${key}|${c.label}`, c.tries + 1);
        await wd.tapAt(...SCR.centre(c.n)); trail.push(`Tap "${c.label}"`);
      }
    } catch (e) { trail.push(`(move failed: ${hide(e.message).slice(0, 80)})`); }
    await sleep(1500);
    if (trail.length > 200) trail.splice(0, 100);
  }
  // put the network back in any case
  if (net && chaos.network) await net.offline(false).catch(() => {});
  return { findings: findings.map(({ sig, ...f }) => f), actions, screens: screens.size, seed, minutes };
}

module.exports = { hunt, inspect, candidates, rng, ODD_VALUES, NO_TAP, SUBMIT, LEAK };
