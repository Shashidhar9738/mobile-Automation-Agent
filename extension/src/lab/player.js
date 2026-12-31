'use strict';
/**
 * 0.10.29 App Lab: the step player. Plays plain test steps ("Tap Send money", "Enter amount 500", "Check that
 * \"Done\" is shown") on a live phone session, the way a tester would, and keeps evidence of every step: the screen
 * (page source + screenshot), how long the app took to settle, what the app said (error messages), and whether the
 * app crashed or froze. Used by the bug reproducer and the network lab.
 *
 * Waits adapt to a slow app: an element is looked for up to waitMs, and for as long as a loading spinner shows (up to
 * busyMs). A step that would complete a payment or another irreversible action (FINAL) is not tapped unless the person
 * allowed it for this run.
 */
const fs = require('fs');
const path = require('path');
const SCR = require('./screen');
const U = require('../gen/understand');
const { FINAL, UNSAFE } = require('../integrations/explorer');
const RUN = require('../run/runner');

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));
const ENV = /^env:([A-Za-z_][A-Za-z0-9_]*)$/;

/**
 * Plain steps -> playable steps. Compound steps are split ("Enter 500 and tap Next"); an "Expected" line is a check.
 * @returns [{ text, action, target, value, kind }]  action: tap|type|back|swipe|verifyText|verifyScreen|wait|launch|unknown
 */
function planSteps(lines, data = {}) {
  const out = [];
  for (const raw of lines || []) {
    const line = String(raw || '').replace(/^\s*(?:step\s*)?\d+\s*[.):-]\s*/i, '').replace(/^[-*•]\s*/, '').trim();
    if (!line) continue;
    const parts = U.splitCompound ? U.splitCompound(line) : [line];
    const from = out.length;
    for (const p of (Array.isArray(parts) && parts.length ? parts : [line])) {
      const text = String(p.text || p).trim(); if (!text) continue;
      let a = U.parseAction(text, data);
      if (/^(verify|check|validate|observe|confirm that|ensure|expect)/i.test(text) || a.action === 'verifyOutcome') {
        const c = U.parseCheck(text); if (c && c.action !== 'verifyOutcome') a = c;
      }
      if (/^verify/.test(a.action)) {
        const q = /["“]([^"”]+)["”]/.exec(text);
        if (q) a = { action: 'verifyText', value: q[1] };
        else a = { action: 'verifyText', value: String(a.value || a.target || '').replace(/^(verify|check|validate|ensure|confirm)( that)?\s+/i, '').replace(/\s+(is|are)\s+(shown|displayed|visible|present)\.?$/i, '').replace(/^the\s+/i, '').replace(/\s+(screen|page)$/i, '') || null };
      }
      // the step reader leaves a PIN written in the step for the person to give as env:NAME; a bug report or a
      // test step may still carry one ("Enter PIN 1234") - it is typed and blanked in all evidence
      if (a.action === 'type' && (a.value === null || a.value === undefined)) {
        const v = /["“]([^"”]+)["”]\s*$|\s(\d{3,})\s*$/.exec(text);
        if (v) a = { ...a, value: v[1] || v[2], category: 'explicit' };
      }
      // a target that names nothing on the screen ("the", "the contact", "it") is not guessed
      if (['tap', 'type'].includes(a.action) && (!a.target || /^(the|a|an|it|this|that|them|list|item|option|one|value|field|button)\b(\s+\w+)?$/i.test(String(a.target).trim()) && !/["“]/.test(text))) {
        if (!a.target || /^(the|a|an)\s|^(the|a|an|it|this|that|them|list|item|option|one|value|field|button)$/i.test(String(a.target).trim())) a = { action: 'unknown', target: a.target };
      }
      const wait = /^wait\b.*?(\d+)\s*(s|sec|second)/i.exec(text);
      if (wait) a = { action: 'wait', value: Number(wait[1]) };
      out.push({ text, action: a.action, target: a.target || null, value: a.value === undefined ? null : a.value, kind: a.kindHint || null, dataKey: a.dataKey || null });
    }
    // one unclear part makes the whole written step unclear ("Select the contact from the list" is not two steps)
    if (out.length - from > 1 && out.slice(from).some((x) => x.action === 'unknown')) out.splice(from, out.length - from, { text: line, action: 'unknown', target: null, value: null, kind: null, dataKey: null });
  }
  return out;
}

/**
 * Play steps on a session.
 * @param o.appPackage  the app (to tell a crash or leaving the app from a normal screen)
 * @param o.resolve     (name, screenHint) -> [{strategy,value}] from the locator repository (tried first)
 * @param o.values      { dataKey: value } typed when a step has no value of its own (env:NAME read from the environment)
 * @param o.allowFinal  tap confirm / pay / submit steps (only when the person allowed it for this run)
 * @param o.before      async (i, step) hook before each step (e.g. the network lab drops the network here)
 * @returns { steps: [...evidence], stoppedAt, reason }
 */
async function play(wd, steps, o = {}) {
  const { dir, appPackage = '', resolve = () => [], values = {}, allowFinal = false, waitMs = 15000, busyMs = 120000, settleMs = 30000,
    sleep = sleepDefault, log = () => {}, before = null, stop = () => false, env = process.env, redact = [] } = o;
  fs.mkdirSync(dir, { recursive: true });
  // the app in front (a person may have left it), then wait for a usable screen (splash screens take a while)
  if (appPackage) { const cur = (await wd.currentApp().catch(() => ({}))).currentPackage || ''; if (cur && cur !== appPackage && wd.activate) { await wd.activate(appPackage).catch(() => {}); await sleep(2000); } }
  if (o.ready !== false) await waitReady(wd, { sleep, timeoutMs: Math.min(60000, busyMs) });
  const secrets = [...redact];
  const hide = (x) => secrets.filter((s) => s && String(s).length >= 4).reduce((t, s) => t.split(String(s)).join('******'), String(x));
  const out = []; let stoppedAt = -1; let reason = ''; let lastXml = ''; let finalAt;
  const valueOf = (st) => {
    let v = st.value; if ((v === null || v === undefined || v === '') && st.dataKey && values[st.dataKey] !== undefined) v = values[st.dataKey];
    if (v === null || v === undefined || v === '') return { missing: true };
    const m = ENV.exec(String(v).trim());
    if (m) { const e = env[m[1]]; if (!e) return { missing: true, env: m[1] }; secrets.push(e); return { value: e, secret: true }; }
    if (/pin|password|passcode|otp/i.test(`${st.target} ${st.dataKey}`)) secrets.push(String(v));
    return { value: String(v) };
  };

  /** Look for the step's element: repository locators first, then what the screen says; waits while a spinner shows. */
  const locate = async (st) => {
    const field = st.action === 'type';
    const start = Date.now(); let lastXml = '';
    for (;;) {
      for (const l of resolve(st.target, field) || []) {
        const el = await wd.find(l.strategy, l.value).catch(() => null);
        if (el) return { el, via: `${l.strategy}` };
      }
      lastXml = await wd.source().catch(() => '');
      const n = SCR.findByLabel(SCR.nodes(lastXml), st.target, { kind: field ? 'field' : null });
      if (n) {
        const locs = SCR.locatorsFor(n, SCR.nodes(lastXml));
        for (const l of locs) { const el = await wd.find(l.strategy, l.value).catch(() => null); if (el) return { el, via: 'screen', node: n }; }
        const c = SCR.centre(n); if (c && !field) return { point: c, via: 'position', node: n };
        if (field) {
          const el = await wd.find('xpath', SCR.labelXpath(st.target, { field: true })).catch(() => null); if (el) return { el, via: 'screen' };
          if (c) return { point: c, via: 'position', node: n };   // tapped, then typed into the focused field
        }
      }
      const waited = Date.now() - start;
      if (waited > waitMs && !(SCR.busy(lastXml) && waited < busyMs)) return { xml: lastXml };
      await sleep(1000);
    }
  };

  /** After an action: wait until the screen stops changing and no spinner shows. Returns ms waited and the last source. */
  const settle = async () => {
    const t = Date.now(); let prev = null; let xml = '';
    for (;;) {
      xml = await wd.source().catch(() => '');
      const still = prev !== null && xml === prev;
      if (still && !SCR.busy(xml)) break;
      const spent = Date.now() - t;
      if (spent > (SCR.busy(xml) ? busyMs : settleMs)) break;
      prev = xml; await sleep(700);
    }
    return { ms: Date.now() - t, xml, stillBusy: SCR.busy(xml) };
  };

  for (let i = 0; i < steps.length; i++) {
    if (stop()) { stoppedAt = i; reason = 'Stopped by the person.'; break; }
    const st = steps[i]; const ev = { i, text: st.text, action: st.action, ok: false };
    const t0 = Date.now();
    try {
      if (before) await before(i, st);
      switch (st.action) {
        case 'launch': ev.note = 'The app is already open.'; break;
        case 'wait': await sleep(Math.min(120, Number(st.value) || 3) * 1000); break;
        case 'back': await wd.back(); break;
        case 'swipe': await wd.scroll(st.value === 'down' ? 'up' : 'down'); break;
        case 'tap': {
          if (!st.target) throw new Error('The step does not say what to tap.');
          if ((FINAL.test(st.target) || UNSAFE.test(st.target)) && !allowFinal) {
            const e = new Error(`"${st.target}" would complete the action (pay, confirm, send or log out). It was not tapped: allow such steps for this run to go further.`); e.guard = true; throw e;
          }
          const f = await locate(st);
          if (!f.el && !f.point) { const e = new Error(`"${st.target}" is not on the screen.`); e.xml = f.xml; throw e; }
          if (f.el) await wd.click(f.el); else await wd.tapAt(f.point[0], f.point[1]);
          ev.via = f.via; break;
        }
        case 'type': {
          const v = valueOf(st);
          if (v.missing) throw new Error(v.env ? `The value is env:${v.env}, which is not set on this computer.` : `The step does not give the value to type into "${st.target || 'the field'}".`);
          const f = await locate(st);
          let target = f.el;
          if (!target && f.point) { await wd.tapAt(f.point[0], f.point[1]); await sleep(500); target = await wd.focused().catch(() => null); }
          if (!target) { const e = new Error(`The field "${st.target}" is not on the screen.`); e.xml = f.xml; throw e; }
          if (f.el) await wd.click(f.el).catch(() => {});
          await wd.type(target, v.value); await wd.hideKeyboard();
          ev.via = f.via; ev.typed = v.secret || secrets.includes(v.value) ? '******' : v.value; break;
        }
        case 'verifyText': {
          if (!st.value && !st.target) throw new Error('The check does not say what should be shown.');
          const want = st.value || st.target;
          const t = Date.now(); let found = false; let xml = '';
          while (!found) {
            xml = await wd.source().catch(() => '');
            found = !!SCR.findByLabel(SCR.nodes(xml), want) || SCR.texts(xml).some((x) => SCR.norm(x).includes(SCR.norm(want)));
            const w = Date.now() - t;
            if (found || (w > waitMs && !(SCR.busy(xml) && w < busyMs))) break;
            await sleep(1000);
          }
          ev.check = { want, found };
          if (!found) { const e = new Error(`"${want}" is not shown.`); e.check = true; e.xml = xml; throw e; }
          break;
        }
        default: throw new Error('The agent cannot do this step by itself yet. Write it as "Tap …", "Enter … in …", "Check that … is shown", "Go back" or "Scroll down".');
      }
      ev.ok = true;
    } catch (e) { ev.ok = false; ev.error = hide(e.message); ev.guard = !!e.guard; ev.check = ev.check || (e.check ? { want: st.value || st.target, found: false } : undefined); }
    // evidence after every step (also after a failure: what the screen showed)
    const s = ['launch', 'wait'].includes(st.action) && ev.ok ? { ms: 0, xml: await wd.source().catch(() => ''), stillBusy: false } : await settle();
    ev.ms = Date.now() - t0; ev.settleMs = s.ms; ev.stillBusy = s.stillBusy; lastXml = hide(s.xml);
    if (st.action === 'tap' && st.target && FINAL.test(st.target) && finalAt === undefined) finalAt = i;
    const base = path.join(dir, `step${String(i + 1).padStart(2, '0')}`);
    try { fs.writeFileSync(`${base}.xml`, hide(s.xml)); ev.xmlFile = `${base}.xml`; } catch { /* evidence is best effort */ }
    try { fs.writeFileSync(`${base}.png`, await wd.screenshot()); ev.pngFile = `${base}.png`; } catch { /* the session may be gone */ }
    ev.appSaid = RUN.appMessage(s.xml) || null;
    ev.system = SCR.systemProblem(s.xml);
    if (appPackage && !ev.system) {
      const cur = (await wd.currentApp().catch(() => ({}))).currentPackage || '';
      if (cur && cur !== appPackage && !/permissioncontroller|packageinstaller/.test(cur)) { ev.left = cur; ev.leftByBack = st.action === 'back'; }
    }
    out.push(ev);
    log(`${ev.ok ? '✓' : '✗'} ${st.text}${ev.ok ? ` (${Math.round(ev.ms / 100) / 10} s)` : ` — ${ev.error}`}`);
    if (!ev.ok || ev.system || ev.left) { stoppedAt = i; reason = ev.error || (ev.system ? ev.system.message : `The app closed (${ev.left} is in front).`); break; }
  }
  return { steps: out, stoppedAt, reason, lastXml, finalAt, secrets };
}

/** Wait until the app shows something to use (a button or a field, no spinner): splash screens can take a while. */
async function waitReady(wd, { timeoutMs = 60000, sleep = sleepDefault } = {}) {
  const t = Date.now();
  for (;;) {
    const xml = await wd.source().catch(() => '');
    const list = SCR.nodes(xml);
    if (!SCR.busy(xml) && list.some((n) => (n.clickable || n.field) && n.visible)) return true;
    if (Date.now() - t > timeoutMs) return false;
    await sleep(1000);
  }
}

/** A fresh app often opens on an intro / tutorial: tap its Skip (or the like) so the steps start on the real first screen. */
const SKIP = /^\s*(skip( tutorial| intro)?|omitir( tutorial)?|saltar|passer|ignorer|pular)\s*(>>|»|›)?\s*$/i;
async function skipIntro(wd, { sleep = sleepDefault, log = () => {}, tries = 3 } = {}) {
  await waitReady(wd, { sleep });
  let skipped = false;
  for (let i = 0; i < tries; i++) {
    const xml = await wd.source().catch(() => '');
    const n = SCR.nodes(xml).find((x) => SKIP.test(SCR.labelOf(x)) && x.bounds);
    if (!n) break;
    await wd.tapAt(...SCR.centre(n)); skipped = true; log(`Skipped the app's intro ("${SCR.labelOf(n)}").`); await sleep(2500);
  }
  return skipped;
}

module.exports = { planSteps, play, skipIntro, waitReady, SKIP };
