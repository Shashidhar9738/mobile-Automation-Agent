'use strict';
// C43: OTP link, WebDriver client and the read-only app explorer (all with fakes; no network, no device).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fetchOtp, validateConfig } = require('../src/integrations/otp');
const { WebDriver } = require('../src/integrations/webdriver');
const X = require('../src/integrations/explorer');
const { isChainError, httpFetch } = require('../src/core/http');

const OTP = { url: 'https://uat.example.com/fetch/otp/{mobile}', field: 'otp' };
const ok = (json) => async () => ({ status: 200, body: JSON.stringify(json), json });

test('OTP link: config is checked in plain language', () => {
  assert.throws(() => validateConfig(null), /No OTP link/);
  assert.throws(() => validateConfig({ url: 'http://x/{mobile}' }), /https/);
  assert.throws(() => validateConfig({ url: 'https://x/otp' }), /\{mobile\}/);
  assert.deepEqual(validateConfig(OTP), { url: OTP.url, field: 'otp' });
});

test('OTP link: reads the code, puts the number in the URL, checks status', async () => {
  let asked = null;
  const http = async (m, url) => { asked = url; return { status: 200, json: { status: 'SUCCESS', msisdn: '0900000000', otp: '380154' } }; }; // secret-scan: ignore (fake value)
  assert.equal(await fetchOtp(OTP, '0900000000', { http }), '380154');
  assert.equal(asked, 'https://uat.example.com/fetch/otp/0900000000');
  await assert.rejects(fetchOtp(OTP, '0900000000', { http: ok({ status: 'FAILED' }) }), /FAILED/);
  await assert.rejects(fetchOtp(OTP, '0900000000', { http: ok({ status: 'SUCCESS' }) }), /no code/);
  await assert.rejects(fetchOtp(OTP, 'abc', { http }), /mobile number/);
  assert.equal(await fetchOtp({ ...OTP, field: 'data.code' }, '0900000000', { http: ok({ data: { code: 1234 } }) }), '1234');
});

test('OTP link: certificate-chain problem on Windows falls back to PowerShell (no checks disabled)', async () => {
  const chainErr = Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
  assert.ok(isChainError(chainErr));
  let envUrl = null;
  const exec = (cmd, args, opts, cb) => { envUrl = opts.env.MAA_OTP_URL; assert.ok(!args.join(' ').includes('uat.example.com'), 'URL passed via env, not the command line'); cb(null, '{"status":"SUCCESS","otp":"654321"}', ''); }; // secret-scan: ignore (fake value)
  const http = async () => { throw chainErr; };
  assert.equal(await fetchOtp(OTP, '0900000000', { http, exec, platform: 'win32' }), '654321');
  assert.equal(envUrl, 'https://uat.example.com/fetch/otp/0900000000');
  await assert.rejects(fetchOtp(OTP, '0900000000', { http, exec, platform: 'linux' }), /first certificate/);
});

test('httpFetch: encodes FormData as multipart', async () => {
  const srv = require('http').createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { res.end(JSON.stringify({ ct: req.headers['content-type'], has: b.includes('hello.apk') && b.includes('APKDATA') })); }); });
  await new Promise((r) => srv.listen(0, r));
  try {
    const form = new FormData(); form.append('appFile', new Blob([Buffer.from('APKDATA')]), 'hello.apk');
    const r = await httpFetch(`http://127.0.0.1:${srv.address().port}/up`, { method: 'POST', body: form });
    const j = await r.json();
    assert.ok(r.ok); assert.match(j.ct, /^multipart\/form-data; boundary=/); assert.equal(j.has, true);
  } finally { srv.close(); }
});

test('WebDriver: W3C calls, auth header, strategy names, errors', async () => {
  const calls = [];
  const http = async (method, url, o) => {
    calls.push({ method, url, body: o.body, auth: o.headers.Authorization });
    if (url.endsWith('/session')) return { status: 200, json: { value: { sessionId: 'S1', capabilities: {} } } };
    if (url.endsWith('/elements')) return { status: 200, json: { value: o.body.value === 'none' ? [] : [{ 'element-6066-11e4-a52e-4f735466cecf': 'E1' }] } };
    if (url.endsWith('/source')) return { status: 200, json: { value: '<hierarchy/>' } };
    if (url.endsWith('/click')) return { status: 404, json: { value: { error: 'no such element', message: 'gone\nstack…' } } };
    return { status: 200, json: { value: null } };
  };
  const wd = new WebDriver('https://hub.example.com/wd/hub/', { user: 'u', key: 'k', http });
  assert.equal(await wd.start({ platformName: 'android' }), 'S1');
  assert.equal(calls[0].auth, 'Basic ' + Buffer.from('u:k').toString('base64'));
  assert.deepEqual(calls[0].body.capabilities.alwaysMatch, { platformName: 'android' });
  assert.equal(await wd.find('accessibilityId', 'Login'), 'E1');
  assert.equal(calls[1].body.using, 'accessibility id');
  assert.equal(await wd.find('xpath', 'none'), null);
  assert.equal(await wd.source(), '<hierarchy/>');
  await assert.rejects(wd.click('E1'), /^Error: gone$/);
  await wd.quit(); assert.equal(calls.at(-1).method, 'DELETE'); assert.equal(wd.id, null);
});

/** A tiny fake app: home -> History / Transfer (with a Next button) / Logout. */
function fakeApp() {
  let screen = 'login'; const stack = []; const typed = {}; const tapped = [];
  const screens = {
    login: '<hierarchy><android.widget.EditText content-desc="Username"/></hierarchy>',
    otp: '<hierarchy>Enter the OTP <android.widget.EditText/></hierarchy>',
    home: '<hierarchy>HOME</hierarchy>', history: '<hierarchy>HISTORY</hierarchy>', transfer: '<hierarchy>TRANSFER</hierarchy>', done: '<hierarchy>SENT!</hierarchy>',
  };
  const els = { user: 'login', pin: 'login', signin: 'login', 'otp-field': 'otp', History: 'home', Transfer: 'home', Logout: 'home', Next: 'transfer' }; // secret-scan: ignore (fake value)
  const go = { signin: 'otp', History: 'history', Transfer: 'transfer', Logout: 'login', Next: 'done' };
  const wd = {
    find: async (s, v) => (els[v] === screen ? v : null),
    findAll: async () => (screen === 'otp' ? ['otp-field'] : []),
    click: async (e) => { tapped.push(e); if (go[e]) { stack.push(screen); screen = go[e]; } },
    type: async (e, t) => { typed[e] = t; if (e === 'otp-field') screen = 'home'; },
    hideKeyboard: async () => {}, back: async () => { screen = stack.pop() || screen; },
    source: async () => screens[screen], screenshot: async () => Buffer.from('png'),
  };
  const el = (label, kind = 'Button') => ({ kind, label, locators: [{ strategy: 'id', value: label, unique: true, stable: true }] });
  const analyze = async (file) => {
    const xml = fs.readFileSync(file, 'utf8');
    if (xml.includes('HOME')) return { fingerprint: ['home'], elements: [el('History'), el('Transfer'), el('Logout'), el('Amount', 'Text field')] };
    if (xml.includes('TRANSFER')) return { fingerprint: ['transfer'], elements: [el('Next')] };
    if (xml.includes('HISTORY')) return { fingerprint: ['history'], elements: [] };
    return { fingerprint: ['other'], elements: [] };
  };
  return { wd, analyze, typed, tapped, where: () => screen };
}

test('explorer: logs in with the OTP from the link, then walks screens read-only', async () => {
  const app = fakeApp(); const sleep = async () => {};
  const loc = (v) => ({ strategy: 'id', value: v });
  const r = await X.login(app.wd, { user: loc('user'), secret: loc('pin'), submit: loc('signin'), userValue: '0900000000', secretValue: '1111', otp: { fetch: async () => '380154' } }, { sleep });
  assert.equal(r.otp, true);
  assert.equal(app.typed['otp-field'], '380154');
  assert.equal(app.where(), 'home');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-explore-'));
  const screens = await X.explore(app.wd, { analyze: app.analyze, dir, sleep });
  assert.deepEqual(screens.map((s) => s.name), ['Home', 'History', 'Transfer']);
  assert.ok(!app.tapped.includes('Logout'), 'never taps Logout');
  assert.ok(!app.tapped.includes('Next'), 'never taps an action button inside a feature screen');
  assert.ok(!app.tapped.includes('Amount'), 'only buttons/list items are tapped');
  assert.ok(fs.existsSync(screens[1].xmlFile) && fs.existsSync(screens[1].pngFile));
  assert.equal(app.where(), 'home');
});

test('explorer: waits for the OTP screen to go away; fails clearly when the code is refused', async () => {
  const loc = (v) => ({ strategy: 'id', value: v }); const sleep = async () => {};
  const login = { user: loc('user'), secret: loc('pin'), submit: loc('signin'), userValue: '0900000000', secretValue: '1111', otp: { fetch: async () => '000000' } }; // secret-scan: ignore (fake value)
  const stuck = fakeApp(); stuck.wd.type = async () => {};   // the app never leaves the OTP screen
  await assert.rejects(X.login(stuck.wd, login, { sleep }), /stayed on the OTP screen/);
});

test('explorer: skips timers (unstable locators) and elements that vanish', async () => {
  const app = fakeApp(); const sleep = async () => {};
  await X.login(app.wd, { user: { strategy: 'id', value: 'user' }, secret: { strategy: 'id', value: 'pin' }, submit: { strategy: 'id', value: 'signin' }, userValue: '0900000000', secretValue: '1111', otp: { fetch: async () => '380154' } }, { sleep }); // secret-scan: ignore (fake value)
  const analyze = async (file) => (fs.readFileSync(file, 'utf8').includes('HOME')
    ? { fingerprint: ['home'], elements: [{ kind: 'Button', label: '29:58', locators: [{ strategy: 'id', value: 'timer', unique: true, stable: false }] },
      { kind: 'Button', label: 'Gone', locators: [{ strategy: 'id', value: 'History', unique: true, stable: true }] }] }
    : { fingerprint: ['x'], elements: [] });
  const click = app.wd.click; app.wd.click = async (e) => { if (e === 'History') throw new Error('Cached elements do not exist in DOM anymore'); return click(e); };
  const logs = []; const screens = await X.explore(app.wd, { analyze, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'maa-x-')), sleep, log: (m) => logs.push(m) });
  assert.deepEqual(screens.map((s) => s.name), ['Home']);
  assert.ok(!app.tapped.includes('timer'));
  assert.ok(logs.some((l) => /"Gone" could not be tapped/.test(l)));
});

test('explorer: recognises the app error pop-up (real GLOBEX "sessions exceeded" dialog) and explains it', async () => {
  const dialog = '<hierarchy><android.view.View content-desc="Error image"/><android.widget.TextView text="خطأ" content-desc="Error"/>'
    + '<android.widget.TextView text="عدد الجلسات التي تم تجاوزها" content-desc="Error message"/><android.view.View content-desc="Ok"><android.widget.TextView text="نعم"/></android.view.View></hierarchy>';
  const msg = X.appError(dialog);
  assert.equal(msg, 'خطأ — عدد الجلسات التي تم تجاوزها', 'title + message, without the OK button');
  assert.match(X.explainAppError(msg), /too many active sessions/);
  assert.equal(X.appError('<hierarchy><android.widget.TextView text="Home"/></hierarchy>'), null);
  const app = fakeApp(); app.wd.source = async () => dialog;
  await assert.rejects(X.explore(app.wd, { analyze: app.analyze, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'maa-d-')), sleep: async () => {} }), /showing a message/);
  assert.ok(X.DIALOG_BUTTON.test('Ok') && X.DIALOG_BUTTON.test('نعم') && !X.DIALOG_BUTTON.test('History'));
  assert.ok(X.DIALOG_BUTTON.test('تغيير') && !X.DIALOG_BUTTON.test('Change PIN'), 'language dialog Change is never tapped; Change PIN still opens');
});

test('explorer: the OTP that was typed is blanked in saved screen files', async () => {
  const app = fakeApp(); const sleep = async () => {};
  const r = await X.login(app.wd, { user: { strategy: 'id', value: 'user' }, secret: { strategy: 'id', value: 'pin' }, submit: { strategy: 'id', value: 'signin' }, userValue: '0900000000', secretValue: '1111', otp: { fetch: async () => '380154' } }, { sleep }); // secret-scan: ignore (fake value)
  assert.deepEqual(r.redact, ['380154']); // secret-scan: ignore (fake value)
  const src = app.wd.source; app.wd.source = async () => (await src()).replace('HOME', 'HOME code 380154'); // secret-scan: ignore (fake value)
  const screens = await X.explore(app.wd, { analyze: app.analyze, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'maa-r-')), sleep, redact: r.redact });
  const saved = fs.readFileSync(screens[0].xmlFile, 'utf8');
  assert.ok(!saved.includes('380154') && saved.includes('******')); // secret-scan: ignore (fake value)
});

test('explorer: waits while a screen is still loading before recording it', async () => {
  const app = fakeApp(); const sleep = async () => {};
  await X.login(app.wd, { user: { strategy: 'id', value: 'user' }, secret: { strategy: 'id', value: 'pin' }, submit: { strategy: 'id', value: 'signin' }, userValue: '0900000000', secretValue: '1111', otp: { fetch: async () => '380154' } }, { sleep }); // secret-scan: ignore (fake value)
  let calls = 0;
  const analyze = async (file) => { calls++; const r = await app.analyze(file); return calls < 3 ? { ...r, loading: true, elements: [] } : r; };
  const screens = await X.explore(app.wd, { analyze, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'maa-l-')), sleep, maxDepth: 1 });
  assert.equal(screens[0].analysis.loading, undefined, 'recorded after loading finished');
  assert.ok(screens[0].analysis.elements.length > 0);
});

test('explorer: logs its own session out at the end (menu, Log out, the app confirmation)', async () => {
  let screen = 'home'; const tapped = [];
  const wd = {
    find: async (st, x) => {
      if (screen === 'home' && x.includes('Hamburger icon')) return 'menu';
      if (screen === 'menu' && x.includes("'Logout'")) return 'logout';
      if (screen === 'confirm' && x.includes("'Yes'")) return 'yes';
      return null;
    },
    click: async (e) => { tapped.push(e); screen = { menu: 'menu', logout: 'confirm', yes: 'login' }[e]; },
    back: async () => {}, source: async () => (screen === 'login' ? '<x content-desc="Username"/>' : '<x/>'),
  };
  const logs = [];
  assert.equal(await X.logout(wd, { sleep: async () => {}, log: (m) => logs.push(m) }), true);
  assert.deepEqual(tapped, ['menu', 'logout', 'yes']);
  const none = { find: async () => null, click: async () => {}, back: async () => {}, source: async () => '<x/>' };
  assert.equal(await X.logout(none, { sleep: async () => {}, log: (m) => logs.push(m) }), false, 'best effort: never throws');
  assert.ok(logs.some((l) => /Could not find Log out/.test(l)));
});

test('explorer: waits for a NEW code from the OTP link (it returns the last code sent)', async () => {
  const app = fakeApp(); const sleep = async () => {};
  const codes = ['111111', '111111', '111111', '222222']; let calls = 0; // secret-scan: ignore (fake value)
  const fetch = async () => codes[Math.min(calls++, codes.length - 1)];
  await X.login(app.wd, { user: { strategy: 'id', value: 'user' }, secret: { strategy: 'id', value: 'pin' }, submit: { strategy: 'id', value: 'signin' }, userValue: '0900000000', secretValue: '1111', otp: { fetch } }, { sleep }); // secret-scan: ignore (fake value)
  assert.equal(app.typed['otp-field'], '222222', 'the new code, not the one from before Log in'); // secret-scan: ignore (fake value)
});

test('explorer: the real GLOBEX Home screen (it says "رمز QR") is not mistaken for the OTP screen', async () => {
  const home = fs.readFileSync(path.join(__dirname, 'fixtures', 'globex-home-arabic.xml'), 'utf8');
  const otpScreen = '<hierarchy><android.view.View content-desc="Verification"/><android.widget.EditText content-desc="otp"/><android.widget.TextView text="Enter the OTP"/></hierarchy>';
  let screen = 'login'; const typed = {};
  const wd = {
    find: async (st, v) => ({ login: ['user', 'pin', 'signin'] }[screen] || []).includes(v) ? v : null,
    findAll: async () => (screen === 'otp' ? ['f'] : []),
    click: async (e) => { if (e === 'signin') screen = 'otp'; },
    type: async (e, t) => { typed[e] = t; if (e === 'f') screen = 'home'; },
    hideKeyboard: async () => {}, back: async () => {},
    source: async () => (screen === 'login' ? '<x content-desc="Username"/>' : screen === 'otp' ? otpScreen : home),
  };
  const loc = (v) => ({ strategy: 'id', value: v });
  const r = await X.login(wd, { user: loc('user'), secret: loc('pin'), submit: loc('signin'), userValue: '0900000000', secretValue: '1111', otp: { fetch: async () => '424242' } }, { sleep: async () => {} }); // secret-scan: ignore (fake value)
  assert.equal(r.otp, true, 'Home reached = OTP accepted');
});

test('explorer: a side menu that closes on Back is re-opened to reach its next item', async () => {
  // home -> menu (Profile, Settings); Back from Profile/Settings lands on HOME with the menu closed
  let screen = 'home'; const tapped = [];
  const items = { home: ['Menu'], menu: ['Profile', 'Settings'] };
  const wd = {
    find: async (st, v) => ((items[screen] || []).includes(v) ? v : null),
    click: async (e) => { tapped.push(e); screen = { Menu: 'menu', Profile: 'profile', Settings: 'settings' }[e]; },
    back: async () => { screen = 'home'; }, source: async () => '<' + screen + '/>', screenshot: async () => Buffer.from('png'),
  };
  const el = (label) => ({ kind: 'Button', label, locators: [{ strategy: 'id', value: label, unique: true, stable: true }] });
  const analyze = async (file) => { const x = fs.readFileSync(file, 'utf8');
    if (x.includes('<home')) return { fingerprint: ['home'], elements: [el('Menu')] };
    if (x.includes('<menu')) return { fingerprint: ['menu'], elements: [el('Profile'), el('Settings')] };
    return { fingerprint: [x], elements: [] }; };
  const screens = await X.explore(wd, { analyze, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'maa-m-')), sleep: async () => {} });
  assert.deepEqual(screens.map((s) => s.name), ['Home', 'Menu', 'Profile', 'Settings'], 'Settings reached after the menu closed');
  assert.deepEqual(tapped, ['Menu', 'Profile', 'Menu', 'Settings', 'Menu'], 're-opens the menu after each item (and after the last, to restore where it was)');
});

test('explorer: before login, only the Login screen links (Forgot PIN, Sign up) are opened and recorded; nothing typed', async () => {
  let screen = 'login'; const tapped = []; const typed = [];
  const wd = {
    find: async (st, v) => (screen === 'login' && ['user', 'forgot', 'signup', 'next'].includes(v) ? v : null),
    click: async (e) => { tapped.push(e); screen = { forgot: 'forgot', signup: 'signup' }[e] || screen; },
    type: async (e, t) => typed.push(e), back: async () => { screen = 'login'; },
    source: async () => '<' + screen + '/>', screenshot: async () => Buffer.from('png'),
  };
  const el = (label, value) => ({ kind: 'Button', label, locators: [{ strategy: 'id', value, unique: true, stable: true }] });
  const analyze = async (file) => (fs.readFileSync(file, 'utf8').includes('<login')
    ? { fingerprint: ['login'], elements: [el('Forgot your PIN?', 'forgot'), el('Sign up', 'signup'), el('Next', 'next')] } : { fingerprint: ['x'], elements: [] });
  const screens = await X.recordLoginLinks(wd, { analyze, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'maa-ll-')), sleep: async () => {}, loginField: { strategy: 'id', value: 'user' } });
  assert.deepEqual(screens.map((s) => s.name), ['Login', 'Forgot your PIN?', 'Sign up']);
  assert.deepEqual(tapped, ['forgot', 'signup'], 'the log-in button is never tapped');
  assert.deepEqual(typed, []);
});

test('explorer: file names are plain ASCII (Java on Windows), real names kept in the recording index', async () => {
  let screen = 'home';
  const wd = { find: async (st, v) => (screen === 'home' && v === 'tr' ? v : null), click: async () => { screen = 'tr'; }, back: async () => { screen = 'home'; },
    source: async () => '<' + screen + '/>', screenshot: async () => Buffer.from('png') };
  const analyze = async (file) => (fs.readFileSync(file, 'utf8').includes('<home')
    ? { fingerprint: ['home'], elements: [{ kind: 'Button', label: 'التحويل عبر رقم الموبايل', locators: [{ strategy: 'id', value: 'tr', unique: true, stable: true }] }] }
    : { fingerprint: ['tr'], elements: [] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-ascii-'));
  const screens = await X.explore(wd, { analyze, dir, sleep: async () => {}, maxDepth: 1 });
  for (const sc of screens) assert.match(path.basename(sc.xmlFile), /^[A-Za-z0-9_.-]+$/);
  const index = JSON.parse(fs.readFileSync(path.join(dir, X.INDEX_FILE), 'utf8'));
  assert.deepEqual(index.map((x) => x.name), ['Home', 'التحويل عبر رقم الموبايل']);
});

test('flow recorder: follows taps/typing, records screens, and refuses to tap confirm/pay', async () => {
  let screen = 'home'; const typed = {};
  const wd = {
    find: async (st, x) => { if (screen === 'home' && x.includes("'Transfer to Bank'")) return 'tb'; if (screen === 'form' && x.includes('EditText') && x.includes("'BBAN'")) return 'bban'; if (screen === 'form' && x.includes("'Next'")) return 'next'; return null; },
    click: async (e) => { if (e === 'tb') screen = 'form'; if (e === 'next') screen = 'review'; },
    type: async (e, v) => { typed[e] = v; }, hideKeyboard: async () => {}, back: async () => {},
    source: async () => '<' + screen + '/>', screenshot: async () => Buffer.from('png'),
  };
  const analyze = async () => ({ fingerprint: [], elements: [] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-flow-'));
  const shots = await X.recordFlow(wd, [{ tap: 'Transfer to Bank' }, { type: 'BBAN', value: '80111111112222' }, { tap: 'Next' }, { record: 'Transfer review' }], { analyze, dir, sleep: async () => {} });
  assert.deepEqual(shots.map((x) => x.name), ['Transfer review']);
  assert.equal(typed.bban, '80111111112222');
  await assert.rejects(X.recordFlow(wd, [{ tap: 'Confirm' }], { analyze, dir, sleep: async () => {} }), /a person does that step/);
  await assert.rejects(X.recordFlow(wd, [{ tap: 'تأكيد' }], { analyze, dir, sleep: async () => {} }), /a person does that step/);
});

test('WebDriver scroll: a W3C swipe from lower to upper screen (shows what is below)', async () => {
  const calls = [];
  const http = async (method, url, o) => { calls.push({ method, url, body: o.body });
    if (url.endsWith('/window/rect')) return { status: 200, json: { value: { width: 1000, height: 2000 } } };
    return { status: 200, json: { value: null } }; };
  const wd = new WebDriver('http://hub', { http }); wd.id = 'S';
  await wd.scroll('down');
  const a = calls.find((c) => c.url.endsWith('/actions') && c.method === 'POST').body.actions[0].actions;
  assert.equal(a[0].y, 1500); assert.equal(a[3].y, 600);
});

test('http: a dropped connection is retried for GET only', async () => {
  const { request } = require('../src/core/http');
  let gets = 0; let posts = 0;
  const srv = require('http').createServer((req, res) => {
    if (req.method === 'GET') { gets++; if (gets === 1) return req.socket.destroy(); return res.end('{"ok":true}'); }
    posts++; req.socket.destroy();
  });
  await new Promise((r) => srv.listen(0, r)); const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const r = await request('GET', base + '/x'); assert.equal(r.json.ok, true); assert.equal(gets, 2);
    await assert.rejects(request('POST', base + '/y', { body: {} })); assert.equal(posts, 1, 'never repeated');
  } finally { srv.close(); }
});

test('explorer: action filter (English + Arabic, depth-aware)', () => {
  assert.equal(X.isAction('next button', 2), true);
  assert.equal(X.isAction('مشاركة', 2), true);
  assert.equal(X.isAction('Send Money', 1), false, 'feature tile on Home opens a screen');
  assert.equal(X.isAction('Send Money', 2), true);
  assert.equal(X.isAction('Pending Transactions', 2), false);
  assert.equal(X.isAction('التحويل عبر رقم الموبايل', 2), false, 'transfer VIA mobile number = an option that opens a form');
  assert.equal(X.isAction('Pay with QR Code', 2), false);
  assert.equal(X.isAction('Confirm with PIN', 2), true, 'confirming is still an action');
  assert.equal(X.isAction('تأكيد عبر الرقم السري', 2), true);
  assert.ok(X.UNSAFE.test('Logout') && X.UNSAFE.test('تسجيل الخروج'));
});

test('name file: named screens get their names; unnamed elements and unnamed screens are skipped', () => {
  const screens = [
    { i: 0, name: 'Screen A', items: [{ label: 'history  image' }, { label: 'Welcome Ahmed Ali, good morning to you' }, { label: 'logo' }] },
    { i: 1, name: 'Screen B', items: [{ label: 'profile image' }] },
  ];
  const r = X.applyNames(screens, { screens: { 0: 'History' }, elements: { 0: { 'history image': 'History tab', 'Welcome Ahmed Ali': 'Welcome text' } } });
  assert.deepEqual(r.screens, { 0: 'History' });
  assert.equal(r.elements[0]['history  image'], 'History tab', 'spacing ignored');
  assert.equal(r.elements[0]['Welcome Ahmed Ali, good morning to you'], 'Welcome text', 'long label matches by its start');
  assert.equal(r.elements[0].logo, '', 'not named = skipped');
  assert.deepEqual(r.elements[1], { 'profile image': '' }, 'a screen the file does not name adds nothing');
  assert.equal(X.NAMES_FILE, '_names.json');
});

test('status report: ready, drafts with what they need, cannot-automate with the reason', () => {
  const { buildStatusReport } = require('../src/gen/statusReport');
  const cases = [
    { key: 'TC_1', id: 'TC_1', title: 'Open   history', module: 'History', status: 'automated' },
    { key: 'TC_2', id: 'TC_2', title: 'Pay a bill', module: 'Bills', status: 'draft' },
    { key: 'TC_3', id: 'TC_3', title: 'Photo', module: 'Profile', status: 'cannot-automate', statusNote: 'no picture in this app' },
  ];
  const preview = { cases: [{ key: 'TC_1', id: 'TC_1', draft: false }, { key: 'TC_2', id: 'TC_2', draft: true, reasons: ['no locator yet for "Meter | number"', 'no locator yet for "Meter | number"'] }] };
  const r = buildStatusReport(cases, preview, new Date('2026-11-30T10:00:00Z'));
  assert.deepEqual([r.ready, r.drafts, r.cannot], [1, 1, 1]);
  assert.match(r.text, /- TC_1 — Open history/);
  assert.match(r.text, /\| TC_2 \| Bills \| screen element not recorded yet: "Meter \/ number" \|/, 'deduplicated, table-safe');
  assert.match(r.text, /- TC_3 — no picture in this app/);
  assert.match(r.text, /Generated 2026-11-30 10:00/);
});
