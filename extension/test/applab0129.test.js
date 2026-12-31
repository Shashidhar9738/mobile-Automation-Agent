'use strict';
// 0.10.29 App Lab: bug reproducer, build compare, bug hunter, network lab, language check, tester recording.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SCR = require('../src/lab/screen');
const P = require('../src/lab/player');
const BUG = require('../src/lab/bugRepro');
const BC = require('../src/lab/buildCompare');
const HUNT = require('../src/lab/bugHunter');
const NET = require('../src/lab/network');
const LA = require('../src/lab/languageAudit');
const REP = require('../src/lab/labReport');
const REC = require('../src/gen/recorder');

const PKG = 'com.example.pay';
const node = (cls, a, i) => `<${cls} index="${i}" package="${a.pkg || PKG}" class="${cls}" text="${a.text || ''}" hint="${a.hint || ''}" resource-id="${a.id || ''}" content-desc="${a.acc || ''}" clickable="${a.click ? 'true' : 'false'}" enabled="true" password="${a.pw ? 'true' : 'false'}" bounds="[${a.b[0]},${a.b[1]}][${a.b[2]},${a.b[3]}]" />`;
const screen = (els) => `<?xml version="1.0"?><hierarchy rotation="0">${els.map((e, i) => node(e.cls || (e.field ? 'android.widget.EditText' : e.click ? 'android.widget.Button' : 'android.widget.TextView'), e, i)).join('')}</hierarchy>`;

/** A tiny fake app: screens, what each tap opens, a spinner for some polls, crashes on demand. */
function fakeApp(def) {
  const st = { at: def.start, typed: {}, taps: [], busy: 0, pkg: PKG, orientation: 'PORTRAIT', log: [] };
  const els = () => def.screens[st.at].els;
  const xml = () => (st.busy > 0 ? (st.busy--, screen([{ cls: 'android.widget.ProgressBar', b: [0, 0, 10, 10] }])) : screen(els().map((e) => (e.field ? { ...e, text: st.typed[e.id] || e.text || '' } : e))));
  const match = (strategy, value) => {
    const list = els();
    if (strategy === 'id') return list.findIndex((e) => e.id === value);
    if (strategy === 'accessibilityId') return list.findIndex((e) => e.acc === value);
    const q = /['"]([^'"]+)['"]/.exec(value); if (!q) return -1;
    return list.findIndex((e) => (!/EditText/.test(value) || e.field) && [e.text, e.acc, e.hint].includes(q[1]));
  };
  const tapEl = (e) => {
    st.taps.push(e.text || e.acc || e.id);
    if (e.crash) { st.at = 'crash'; return; }
    const to = (def.screens[st.at].go || {})[e.text || e.acc || e.id];
    if (to) { st.busy = def.screens[to].busy || 0; st.at = to; }
  };
  const wd = {
    st,
    async find(s, v) { const i = match(s, v); return i >= 0 ? `${st.at}|${i}` : null; },
    async click(h) { const [sc, i] = h.split('|'); if (sc === st.at) tapEl(els()[+i]); },
    async type(h, t) { const [, i] = h.split('|'); st.typed[els()[+i].id] = t; st.log.push(['type', els()[+i].id]); },
    async tapAt(x, y) { const e = els().find((n) => n.b && x >= n.b[0] && x <= n.b[2] && y >= n.b[1] && y <= n.b[3] && n.click); if (e) tapEl(e); },
    async back() { st.log.push(['back']); const b = def.screens[st.at].back; if (b) st.at = b; },
    async source() { return xml(); },
    async screenshot() { return Buffer.from('png'); },
    async hideKeyboard() {},
    async currentApp() { return { currentPackage: st.at === 'gone' ? 'com.android.launcher' : PKG }; },
    async scroll() { st.log.push(['scroll']); },
    async rotate(o) { st.orientation = o; st.log.push(['rotate', o]); },
    async background() { st.log.push(['background']); },
    async activate() { st.at = def.start; st.log.push(['activate']); },
  };
  return wd;
}

const APP = {
  start: 'login',
  screens: {
    login: { els: [{ text: 'Log in', b: [0, 0, 400, 60] }, { id: 'mobile', hint: 'Mobile number', field: true, b: [0, 100, 400, 160] }, { id: 'pin', hint: 'PIN', field: true, pw: true, b: [0, 200, 400, 260] }, { text: 'Next', click: true, b: [0, 300, 400, 360] }, { text: 'Forgot PIN', click: true, b: [0, 400, 400, 450] }],
      go: { Next: 'home', 'Forgot PIN': 'forgot' } },
    forgot: { els: [{ text: 'Reset PIN', b: [0, 0, 400, 60] }, { text: 'Back', click: true, b: [0, 500, 100, 560] }], go: { Back: 'login' }, back: 'login' },
    home: { busy: 3, els: [{ text: 'Welcome', b: [0, 0, 400, 60] }, { text: 'Send money', click: true, b: [0, 100, 400, 160] }, { text: 'Balance: null', b: [0, 200, 400, 260] }], go: { 'Send money': 'send' }, back: 'home' },
    send: { els: [{ text: 'Send money', b: [0, 0, 400, 60] }, { id: 'amount', hint: 'Amount', field: true, b: [0, 100, 400, 160] }, { text: 'Pay now', click: true, b: [0, 300, 400, 360] }, { text: 'Help', click: true, crash: true, b: [0, 400, 400, 450] }], go: { 'Pay now': 'done' }, back: 'home' },
    done: { els: [{ text: 'Error', acc: 'Error', b: [0, 0, 400, 60] }, { text: 'Something went wrong', b: [0, 100, 400, 160] }, { text: 'OK', click: true, b: [0, 300, 400, 360] }], go: { OK: 'home' }, back: 'home' },
    crash: { els: [{ text: 'Example Pay has stopped', pkg: 'android', b: [0, 0, 400, 60] }, { text: 'Close app', click: true, pkg: 'android', b: [0, 100, 400, 160] }], go: { 'Close app': 'login' }, back: 'login' },
  },
};
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `lab-${n}-`));
const fast = { sleep: async () => {}, waitMs: 50, settleMs: 50 };

test('screen reader: elements, labels, locators, spinner, crash text', () => {
  const xml = screen(APP.screens.login.els);
  const list = SCR.nodes(xml);
  assert.strictEqual(list.length, 5);
  assert.strictEqual(SCR.findByLabel(list, 'next').text, 'Next');
  assert.strictEqual(SCR.findByLabel(list, 'Mobile number', { kind: 'field' }).id, 'mobile');
  assert.deepStrictEqual(SCR.locatorsFor(list[1], list)[0], { strategy: 'id', value: 'mobile' });
  assert.strictEqual(SCR.locatorMatches({ strategy: 'xpath', value: "//*[@text='Next']" }, list), true);
  assert.strictEqual(SCR.locatorMatches({ strategy: 'xpath', value: "//*[@text='Gone']" }, list), false);
  assert.strictEqual(SCR.locatorMatches({ strategy: 'androidUiAutomator', value: 'new UiSelector()' }, list), null);
  assert.ok(SCR.busy('<android.widget.ProgressBar bounds="[0,0][1,1]"/>'));
  assert.strictEqual(SCR.systemProblem(screen(APP.screens.crash.els)).kind, 'crash');
});

test('step plan: compound steps split, checks keep their quoted text, waits', () => {
  const p = P.planSteps(['1. Tap Forgot PIN', '2. Enter mobile number 22200000001 and tap Next', 'Verify "Reset PIN" is displayed', 'Wait 3 seconds']);
  assert.deepStrictEqual(p.map((s) => s.action), ['tap', 'type', 'tap', 'verifyText', 'wait']);
  assert.strictEqual(p[1].value, '22200000001');
  assert.strictEqual(p[3].value, 'Reset PIN');
});

test('player: follows steps, waits through a spinner, keeps evidence, hides the PIN', async () => {
  const wd = fakeApp(APP); const dir = tmp('play');
  const plan = P.planSteps(['Enter mobile number 22200000001', 'Enter PIN 4321', 'Tap Next', 'Check that "Welcome" is shown']);
  const r = await P.play(wd, plan, { dir, appPackage: PKG, ...fast });
  assert.strictEqual(r.stoppedAt, -1, r.reason);
  assert.ok(r.steps.every((s) => s.ok));
  assert.strictEqual(r.steps[1].typed, '******');
  assert.ok(fs.existsSync(path.join(dir, 'step03.png')));
  assert.ok(!fs.readFileSync(path.join(dir, 'step02.xml'), 'utf8').includes('4321'), 'the PIN is blanked in the evidence');
});

test('player: a pay / confirm step is not tapped unless allowed; a crash stops the run', async () => {
  const wd = fakeApp({ ...APP, start: 'send' }); const dir = tmp('guard');
  const r = await P.play(wd, P.planSteps(['Tap Pay now']), { dir, appPackage: PKG, ...fast });
  assert.strictEqual(r.stoppedAt, 0); assert.ok(r.steps[0].guard); assert.ok(!wd.st.taps.includes('Pay now'));
  const ok = await P.play(fakeApp({ ...APP, start: 'send' }), P.planSteps(['Tap Pay now']), { dir, appPackage: PKG, allowFinal: true, ...fast });
  assert.ok(ok.steps[0].ok); assert.strictEqual(ok.steps[0].appSaid !== null, true, 'the app\'s error is read');
  const c = await P.play(fakeApp({ ...APP, start: 'send' }), P.planSteps(['Tap Help', 'Tap Send money']), { dir, appPackage: PKG, ...fast });
  assert.strictEqual(c.stoppedAt, 0); assert.strictEqual(c.steps[0].system.kind, 'crash');
});

test('bug reproducer: reads a report, says reproduced / not reproduced / blocked', async () => {
  const text = 'Title: Paying shows an error\nSteps to reproduce:\n1. Tap Send money\n2. Enter amount 100\n3. Tap Pay now\nExpected: "Payment done" is shown\nActual: "Something went wrong" is shown';
  const bug = BUG.parseBug(text);
  assert.strictEqual(bug.steps.length, 3); assert.deepStrictEqual(bug.quotes, ['Something went wrong']); assert.strictEqual(bug.title, 'Paying shows an error');
  const plan = P.planSteps([...bug.steps, ...BUG.expectedChecks(bug)]);
  const run = await P.play(fakeApp({ ...APP, start: 'home' }), plan, { dir: tmp('bug'), appPackage: PKG, allowFinal: true, ...fast });
  assert.strictEqual(BUG.verdict(bug, run).verdict, 'reproduced');
  const guarded = await P.play(fakeApp({ ...APP, start: 'home' }), plan, { dir: tmp('bug2'), appPackage: PKG, ...fast });
  assert.strictEqual(BUG.verdict(bug, guarded).verdict, 'blocked');
  const fine = BUG.parseBug('Steps:\n1. Tap Forgot PIN\nExpected: "Reset PIN" is shown\nActual: nothing opens');
  const r2 = await P.play(fakeApp(APP), P.planSteps([...fine.steps, ...BUG.expectedChecks(fine)]), { dir: tmp('bug3'), appPackage: PKG, ...fast });
  r2.expectedFound = r2.steps[1].ok;
  assert.strictEqual(BUG.verdict(fine, r2).verdict, 'not-reproduced');
  const c = BUG.regressionCase(bug, { id: 'BUG_01' });
  assert.match(c.fields.title, /^Regression: /); assert.strictEqual(c.steps.length, 3);
  assert.ok(BUG.parseBug('h3. Steps\n# Tap Send money\n# Tap Pay now\n*Expected:* done').steps.length === 2, 'Jira wiki lists');
});

test('build compare: new / gone / changed screens, locators to fix, drafts for new screens', () => {
  const rec = (dir, screens) => { fs.mkdirSync(dir, { recursive: true }); const idx = []; screens.forEach((s, i) => { const f = `${String(i).padStart(2, '0')}_${s.name}.xml`; fs.writeFileSync(path.join(dir, f), screen(s.els)); idx.push({ file: f, name: s.name, path: s.path || [] }); }); fs.writeFileSync(path.join(dir, '_screens.json'), JSON.stringify(idx)); return dir; };
  const base = tmp('cmp');
  const oldD = rec(path.join(base, 'old'), [{ name: 'Home', els: [{ id: 'send', text: 'Send money', click: true, b: [0, 100, 400, 160] }, { id: 'title', text: 'Welcome', b: [0, 0, 400, 60] }] }, { name: 'Cards', path: ['Cards'], els: [{ text: 'My cards', b: [0, 0, 400, 60] }] }]);
  const newD = rec(path.join(base, 'new'), [{ name: 'Home', els: [{ id: 'send_money_btn', text: 'Send money', click: true, b: [0, 100, 400, 160] }, { id: 'title', text: 'Hello', b: [0, 0, 400, 60] }] }, { name: 'Loans', path: ['Loans'], els: [{ text: 'Your loans', b: [0, 0, 400, 60] }, { text: 'Apply for a loan', b: [0, 100, 400, 160] }] }]);
  const db = { elements: { 'home.send': { key: 'home.send', name: 'Send money button', screen: 'Home', strategies: [{ platform: 'android', strategy: 'id', value: 'send' }] } } };
  const r = BC.compare(oldD, newD, { db });
  assert.deepStrictEqual(r.summary, { newScreens: 1, goneScreens: 1, changedScreens: 1, sameScreens: 0 });
  assert.deepStrictEqual(r.screens[0].changed.find((c) => c.what === 'text'), { what: 'text', id: 'title', from: 'Welcome', to: 'Hello' });
  assert.strictEqual(r.heal.length, 1); assert.deepStrictEqual(r.heal[0].suggest[0], { strategy: 'id', value: 'send_money_btn' });
  assert.ok(r.heal[0].confidence >= 0.6);
  assert.strictEqual(r.drafts[0].fields.title, 'New screen: Loans'); assert.deepStrictEqual(r.drafts[0].steps.slice(0, 2), ['Tap "Loans"', 'Check that "Your loans" is shown']);
  const html = fs.readFileSync(REP.compareReport(path.join(base, 'rep'), r), 'utf8');
  assert.match(html, /send_money_btn/);
});

test('bug hunter: finds a crash and developer text, never taps pay or submits a form, repeatable seed', async () => {
  const wd = fakeApp({ ...APP, start: 'home' }); let t = 0;
  const r = await HUNT.hunt(wd, { dir: tmp('hunt'), appPackage: PKG, maxActions: 120, minutes: 60, seed: 7, sleep: async () => {}, now: () => (t += 10) });
  const kinds = r.findings.map((f) => f.kind);
  assert.ok(kinds.includes('leak'), JSON.stringify(r.findings.map((f) => f.message)));
  assert.ok(kinds.includes('crash') || kinds.includes('error'));
  assert.ok(!wd.st.taps.includes('Pay now'), 'pay is never tapped');
  assert.ok(!wd.st.taps.includes('Next'), 'the login form is never submitted');
  assert.ok(r.findings.every((f) => Array.isArray(f.trail)));
  const a = HUNT.rng(42); const b = HUNT.rng(42); assert.strictEqual(a(), b());
  assert.ok(HUNT.NO_TAP.test('Confirm transfer') && HUNT.NO_TAP.test('Cerrar sesión') && !HUNT.NO_TAP.test('Send money history'.replace('Send', 'View')));
});

test('network lab: switches LambdaTest offline / online, scenarios, plain verdicts', async () => {
  const calls = [];
  const c = NET.controller({ provider: 'lambdatest', sessionId: 'S1', username: 'u', key: 'k', http: async (m, url, o) => { calls.push([m, url, o.body.mode, o.headers.Authorization]); return { status: 200, json: { response: 'successfully changed network profile.' } }; } });
  await c.offline(true); await c.offline(false);
  assert.deepStrictEqual(calls.map((x) => x[2]), ['offline', 'online']);
  assert.match(calls[0][1], /sessions\/S1\/update_network$/); assert.strictEqual(calls[0][3], `Basic ${Buffer.from('u:k').toString('base64')}`);
  const bad = NET.controller({ provider: 'lambdatest', sessionId: 'S1', username: 'u', key: 'k', http: async () => ({ status: 200, json: { response: 'Only offline mode supported as of now.' } }) });
  await assert.rejects(bad.offline(true), /did not switch/);
  const plan = P.planSteps(['Enter amount 100', 'Tap Next', 'Tap Pay now', 'Check that "Done" is shown']);
  const sc = NET.scenarios(plan, { seconds: 8 });
  assert.deepStrictEqual(sc.map((s) => s.id), ['normal', 'drop', 'offline', 'flaky']); assert.strictEqual(sc[1].seconds, 8);
  const ok = { steps: [{ i: 0, ms: 1000 }], stoppedAt: -1, lastXml: '' };
  assert.strictEqual(NET.judge(sc[0], ok).grade, 'good');
  assert.strictEqual(NET.judge(sc[2], { steps: [{ i: 1, text: 'Tap Next', stillBusy: true, settleMs: 90000 }], stoppedAt: 1, reason: 'x', lastXml: '' }).grade, 'bad');
  assert.strictEqual(NET.judge(sc[2], { steps: [{ i: 1, appSaid: 'No internet connection' }], stoppedAt: 1, reason: 'x', lastXml: '' }).grade, 'good');
  assert.match(NET.judge(sc[2], { steps: [{ i: 1, appSaid: 'Something went wrong' }], stoppedAt: 1, reason: 'x', lastXml: '' }).details.join(' '), /general error/);
  assert.strictEqual(NET.judge(sc[1], { steps: [{ i: 0, system: { kind: 'crash', message: 'X has stopped' }, text: 'Tap Next' }], stoppedAt: 0, lastXml: '' }).grade, 'bad');
});

test('language check: untranslated, developer text, cut off, number format, app texts only', () => {
  const es = screen([{ text: 'Enviar dinero', b: [0, 0, 1, 1] }, { text: 'Saldo disponible', b: [0, 0, 1, 1] }, { text: 'Send money now', b: [0, 0, 1, 1] }, { text: 'home_title_label', b: [0, 0, 1, 1] }, { text: 'Transferenc…', b: [0, 0, 1, 1] }, { text: 'Total: 1,234.50 XAF', b: [0, 0, 1, 1] }, { text: '10 hours ago, battery saver is on', pkg: 'com.android.systemui', b: [0, 0, 1, 1] }]);
  const r = LA.audit([{ name: 'Inicio', xml: es }]);
  assert.strictEqual(r.lang, 'es');
  const kinds = r.findings.map((f) => `${f.kind}:${f.text}`);
  assert.ok(kinds.includes('untranslated:Send money now'), kinds.join(' | '));
  assert.ok(kinds.includes('placeholder:home_title_label'));
  assert.ok(kinds.includes('cut:Transferenc…'));
  assert.ok(kinds.some((k) => k.startsWith('format:')));
  assert.ok(!kinds.some((k) => /battery/.test(k)), 'system texts are not the app\'s');
  assert.strictEqual(LA.audit([{ name: 'x', xml: es }], { lang: 'en' }).findings.filter((f) => f.kind === 'untranslated').length >= 1, true);
  assert.ok(fs.existsSync(REP.languageReport(tmp('lang'), r)));
});

test('tester recording: a check step for an element (nothing tapped)', () => {
  const s = REC.recordStep({ kind: 'check', el: { label: 'Welcome', locators: [{ strategy: 'id', value: 'title', unique: true }] }, screen: 'Home' });
  assert.strictEqual(s.text, 'Check that "Welcome" is shown');
  assert.deepStrictEqual(s.locators, [{ strategy: 'id', value: 'title' }]);
  assert.strictEqual(require('../src/gen/understand').parseAction(s.text, {}).action, 'verifyVisible');
});

test('vague steps are flagged, not guessed; a blocked run is not "reproduced"', () => {
  const plan = P.planSteps(['Select the contact from the list', 'Tap it', 'Tap the Login button', 'Tap Send money']);
  assert.deepStrictEqual(plan.map((s) => s.action), ['unknown', 'unknown', 'tap', 'tap']);
  const bug = BUG.parseBug('Steps to reproduce:\n1. Tap Send money\nExpected: "Review" is shown\nActual: nothing');
  const v = BUG.verdict(bug, { steps: [{ text: 'Tap Send money', ok: false, problem: 'not on the screen' }], expectedFound: null });
  assert.strictEqual(v.verdict, 'blocked');
});
