'use strict';
/**
 * Live app explorer (C43): logs in (with OTP when the client has an OTP link), then walks the app's screens
 * and records each one (page source + screenshot + the runtime's element analysis) so their real locators can
 * be added to the locator repository.
 *
 * READ-ONLY by design: it only opens screens and goes back. It never taps anything that looks like it
 * confirms, pays, sends, deletes or logs out (see ACTION / UNSAFE).
 *
 * Dependencies are injected so it can run on a cloud device or local Appium and be unit-tested:
 *   wd       WebDriver (integrations/webdriver.js)
 *   analyze  async (xmlPath) -> runtime "analyze" result {elements:[{kind,label,locators:[{strategy,value,unique}]}], fingerprint:[]}
 */
const fs = require('fs');
const path = require('path');

const UNSAFE = /log ?out|sign ?out|delete|remove|close account|deactivat|block|خروج|حذف/i;
const ACTION = /\b(confirm|submit|pay|proceed|next|verify|ok|yes|generate|share|download|reject|approve|accept|send|done|continue|save|update|add|scan|camera|gallery|upload|call|resend)\b|تأكيد|إرسال|موافق|مشاركة|التالي|تنزيل|دفع|تحويل/i;
/** On Home/menu (depth 1) feature tiles like "Send Money" only open screens; deeper, anything action-like is skipped. */
/** "Transfer via mobile number" / "التحويل عبر …" picks HOW to do something: it opens a form, it does not do it. */
const VIA_OPTION = /\b(via|with|by|using)\b|عبر/i;
const isAction = (label, depth) => {
  const l = String(label).replace(/\b(button|btn|icon|image|img)\b/gi, ' ');
  return depth > 1 && ACTION.test(l) && !(VIA_OPTION.test(l) && !/\b(confirm|submit|proceed|verify)\b|تأكيد|إرسال/i.test(l));
};
/** Buttons of a pop-up: never explored (they close/confirm the pop-up, they do not open a screen). */
// (one word only: "Change" confirms e.g. a language switch; "Change PIN" opens a screen and is not matched)
const DIALOG_BUTTON = /^(ok|okay|cancel|close|dismiss|yes|no|change|نعم|لا|موافق|إلغاء|إغلاق|تغيير)$/i;
const NAVIGABLE = new Set(['Button', 'List item', 'Tab', 'Menu', 'Menu item']);

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));
const similarity = (a, b) => { const A = new Set(a || []); const B = new Set(b || []); let i = 0; for (const x of A) if (B.has(x)) i++; return A.size + B.size ? i / (A.size + B.size - i) : 0; };
// file names are plain ASCII: Windows can mangle other scripts when the path is handed to Java ("Illegal char").
// The real (e.g. Arabic) screen names are kept in _screens.json next to the files.
const fileName = (s) => String(s).replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'screen';
const INDEX_FILE = '_screens.json';

async function waitFor(wd, loc, { timeoutMs = 120000, every = 4000, sleep = sleepDefault } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const el = await wd.find(loc.strategy, loc.value).catch(() => null);
    if (el) return el;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}

/**
 * Log in through the app's own login screen, then enter the OTP from the client's OTP link when asked.
 * @param login { user:{strategy,value}, secret:{…}, submit:{…}, userValue, secretValue, otp?: {fetch: async () => code, screen?: RegExp} }
 */
async function login(wd, login, { sleep = sleepDefault, log = () => {} } = {}) {
  const u = await waitFor(wd, login.user, { sleep });
  if (!u) throw new Error('The login screen did not appear (the user / mobile number field was not found).');
  await wd.click(u); await wd.type(u, login.userValue);
  const s = await wd.find(login.secret.strategy, login.secret.value);
  if (!s) throw new Error('The PIN / password field was not found on the login screen.');
  await wd.click(s); await wd.type(s, login.secretValue);
  await wd.hideKeyboard(); await sleep(1000);
  let b = await wd.find(login.submit.strategy, login.submit.value);
  if (!b) { await wd.back(); await sleep(1000); b = await wd.find(login.submit.strategy, login.submit.value); }   // keyboard still covering it
  if (!b) throw new Error('The log in button was not found (it may be hidden behind the keyboard).');
  // the OTP link returns the LAST code sent: remember it now, so the new one can be told apart after Log in
  const before = login.otp ? await login.otp.fetch().catch(() => null) : null;
  await wd.click(b);
  log('Login submitted.');
  if (!login.otp) {
    await sleep(5000);
    const err = appError(await wd.source());
    if (err) throw new Error(explainAppError(err));
    return { otp: false, redact: [] };
  }

  // OTP wording AND an input box: Home also says "رمز QR" (QR code), so wording alone is not enough
  const screenRe = login.otp.screen || /OTP|one[- ]time|verification|رمز التحقق|التحقق/i;
  const onOtp = (xml) => screenRe.test(xml) && /EditText|TextField/.test(xml);
  for (let i = 0; i < 15; i++) {
    await sleep(4000);
    const xml = await wd.source();
    if (!onOtp(xml)) continue;
    // wait (up to ~30 s) until the link returns a code different from the one before Log in
    let code = await login.otp.fetch();
    for (let t = 0; t < 10 && before && code === before; t++) { await sleep(3000); code = await login.otp.fetch(); }
    if (before && code === before) log('The OTP link still returns the previous code — trying it anyway.');
    const fields = await wd.findAll('className', /XCUIElementType/.test(xml) ? 'XCUIElementTypeTextField' : 'android.widget.EditText');
    if (!fields.length) throw new Error('The OTP screen has no input field.');
    if (fields.length === 1) await wd.type(fields[0], code);
    else for (let k = 0; k < fields.length && k < code.length; k++) await wd.type(fields[k], code[k]);   // one box per digit
    log(`OTP entered (${code.length} digits).`);
    await wd.hideKeyboard(); await sleep(1500);
    if (onOtp(await wd.source())) {
      const v = await wd.find('xpath', "//*[@clickable='true'][.//*[@content-desc='Verify' or @text='Verify' or @label='Verify'] or @content-desc='Verify' or @text='Verify']");
      if (v) { await wd.click(v); log('Verify tapped.'); }
    }
    // wait until the app has left the OTP screen (the server checks the code first); stop on an error message
    for (let k = 0; k < 10; k++) {
      await sleep(3000);
      const now = await wd.source();
      const err = appError(now);
      if (err) throw new Error(explainAppError(err));
      if (!onOtp(now)) return { otp: true, redact: [code] };
    }
    const e = new Error('The app stayed on the OTP screen: the code was not accepted (expired, or the OTP link returned an older code). Try again.');
    // evidence for the person: the screen's text with the code blanked (no screenshot - it would show the code)
    e.screen = (await wd.source()).split(code).join('******');
    throw e;
  }
  log('No OTP screen appeared — continuing.');
  const err = appError(await wd.source());
  if (err) throw new Error(explainAppError(err));
  return { otp: false, redact: [] };
}

/**
 * An error/alert message the app is showing (title + message), or null. Compose pop-ups often have no
 * Android dialog class, so this looks for the usual labels instead.
 */
function appError(xml) {
  if (!/content-desc="(Error|Error message|Error image|Alert)"|text="(Error|خطأ|تنبيه)"/.test(xml)) return null;
  const texts = [...new Set([...xml.matchAll(/ text="([^"]+)"/g)].map((m) => m[1]).filter((t) => !/^(ok|okay|yes|no|نعم|لا|موافق)$/i.test(t.trim())))];
  return texts.join(' — ').slice(0, 300) || 'Error';
}
const KNOWN_ERRORS = [
  [/الجلسات|sessions? (exceeded|limit)|too many sessions/i, 'This test user has too many active sessions on the server (each login opens one). Wait for older sessions to expire (often 15–30 minutes), or ask the app team to clear them, then try again.'],
  [/(invalid|wrong|incorrect).{0,20}(otp|code)|رمز.{0,20}(غير صحيح|خاطئ)/i, 'The app says the one-time code is wrong. The OTP link may have returned an older code — try again.'],
  [/(invalid|wrong|incorrect).{0,20}(pin|password)|الرقم السري.{0,20}(غير صحيح|خاطئ)/i, 'The app says the PIN is wrong. Check the PIN environment variable for this client.'],
  [/blocked|locked|محظور|مقفل/i, 'The app says this test user is blocked or locked. Ask the app team to unblock it.'],
];
function explainAppError(msg) {
  const k = KNOWN_ERRORS.find(([re]) => re.test(msg));
  return `The app showed an error after login: "${msg}".${k ? ` ${k[1]}` : ''}`;
}

/**
 * Walk the app from the current (home) screen. Depth 1 = everything reachable with one tap, depth 2 = one more.
 * @returns {Promise<Array<{name, path:string[], xmlFile, pngFile, analysis}>>}
 */
/**
 * One screen recorder (shared by the walk and the pre-login links): page source with secrets blanked, the runtime's
 * analysis (waits while it says "loading"), and a screenshot. Records into `screens`.
 */
function makeRecorder(wd, { analyze, dir, sleep = sleepDefault, log = () => {}, redact = [], prefix = '' }) {
  fs.mkdirSync(dir, { recursive: true });
  const screens = []; let n = 0;
  const hide = (xml) => redact.filter((s) => s && String(s).length >= 4).reduce((x, s) => x.split(String(s)).join('******'), xml);   // e.g. the OTP just typed
  const capture = async (name, trail) => {
    const base = `${prefix}${String(n++).padStart(2, '0')}_${fileName(name)}`;
    const xmlFile = path.join(dir, `${base}.xml`);
    // wait (up to ~30 s) while the runtime's analysis says the screen is still loading (spinner, progress bar)
    let analysis = null;
    for (let tries = 0; ; tries++) {
      fs.writeFileSync(xmlFile, hide(await wd.source()));
      analysis = await analyze(xmlFile);
      if (!analysis.loading || tries >= 10) break;
      await sleep(3000);
    }
    if (analysis.loading) log(`  "${name}" was still loading after 30 s — recorded as it is.`);
    let pngFile = null; try { pngFile = path.join(dir, `${base}.png`); fs.writeFileSync(pngFile, await wd.screenshot()); } catch { pngFile = null; }
    const rec = { name, path: trail, xmlFile, pngFile, analysis };
    screens.push(rec); log(`Recorded "${trail.concat(name).join(' › ')}" (${(analysis.elements || []).length} elements).`);
    // index with the real names (kept even if the run stops later)
    const indexFile = path.join(dir, INDEX_FILE);
    let index = []; try { index = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch { index = []; }
    index.push({ file: path.basename(xmlFile), name, path: trail });
    fs.writeFileSync(indexFile, JSON.stringify(index, null, 1));
    return rec;
  };
  return { screens, capture };
}

/**
 * Before logging in: open the Login screen's own links (Forgot PIN, Sign up / Register) one at a time, record each
 * and come back. Nothing is typed or submitted. Labels matching LOGIN_LINKS only.
 */
const LOGIN_LINKS = /forgot|forget|sign ?up|register|create account|نسيت|إنشاء حساب|تسجيل جديد/i;
async function recordLoginLinks(wd, { analyze, dir, sleep = sleepDefault, log = () => {}, loginField } = {}) {
  if (!(await waitFor(wd, loginField, { sleep }))) throw new Error('the login screen did not appear');
  const atLogin = async () => !!(await wd.find(loginField.strategy, loginField.value).catch(() => null));
  const { screens, capture } = makeRecorder(wd, { analyze, dir, sleep, log, prefix: 'L' });
  const login = await capture('Login', []);
  const links = (login.analysis.elements || []).filter((e) => e.label && LOGIN_LINKS.test(e.label) && e.locators && e.locators[0] && e.locators[0].unique);
  for (const e of links) {
    const el = await wd.find(e.locators[0].strategy, e.locators[0].value).catch(() => null);
    if (!el) { log(`  "${e.label}" is not on the Login screen — skipped`); continue; }
    await wd.click(el).catch(() => {}); await sleep(4500);
    await capture(e.label, ['Login']);
    for (let i = 0; i < 3 && !(await atLogin()); i++) { await wd.back(); await sleep(2500); }
  }
  return screens;
}

/**
 * Labels that complete a money movement or an irreversible change. recordFlow refuses to tap them - a person does
 * that step (or runs the generated test). "Next" is allowed: it only leads to the review screen.
 */
const FINAL = /\b(confirm|submit|pay now|transfer now|send money now|approve|authori[sz]e)\b|تأكيد|إرسال|ادفع|دفع الآن|موافقة/i;

/**
 * Follow a scripted path through the app and record every screen on the way - used to reach screens the read-only
 * walk cannot (a review screen after filling a form). Steps:
 *   { tap: "<label>" } | { type: "<field label>", value: "<text>" } | { record: "<screen name>" } | { back: true }
 *   { path: "<name>", steps: [...] }  - a group: if one of its steps fails, the group is abandoned (Back ×3) and
 *                                        the next group runs in the same session (no extra logins).
 * A label matches content-desc or text, on the element or inside it. Never taps FINAL labels (throws instead).
 */
async function recordFlow(wd, steps, { analyze, dir, sleep = sleepDefault, log = () => {}, redact = [], prefix = 'F', home = null, notHome = null, recover = [] } = {}) {
  const { screens, capture } = makeRecorder(wd, { analyze, dir, sleep, log, redact, prefix });
  // labels compared with spacing normalised: apps vary it ("Txn icon 11" in one build, "Txn icon  11" in the next)
  const eq = (l) => { const v = xq(String(l).replace(/\s+/g, ' ').trim()); return `normalize-space(@content-desc)=${v} or normalize-space(@text)=${v}`; };
  const has = (l) => `${eq(l)} or .//*[${eq(l)}]`;
  const present = async (l) => !!(await wd.find('xpath', `//*[${has(l)}]`).catch(() => null));
  // home = its marker is shown and (e.g.) no side menu lies over it - a menu's page source still contains the home page
  const atHome = async () => !!home && (await present(home)) && !(notHome && (await present(notHome)));
  // an element may still be sliding in (menus, new screens): wait up to ~12 s for it
  const findWithin = (x) => waitFor(wd, { strategy: 'xpath', value: x }, { timeoutMs: 12000, every: 2000, sleep });
  const trail = [];
  const run = async (st) => {
    if (st.path) {
      try { trail.length = 0; for (const sub of st.steps || []) await run(sub); }
      catch (e) {
        if (/a person does that step/.test(e.message)) throw e;          // a confirm/pay step is never skipped silently
        log(`  "${st.path}" not finished: ${e.message}`);
        await capture(`${st.path} - failed here`, trail.slice()).catch(() => {});   // evidence: what the screen showed
        // the app's own way home first (e.g. a Home tab: Back on a bottom tab closes the app), then Back
        for (const r of recover) { if (await atHome()) break; try { await run(r); } catch { /* try the next way */ } }
        // back to the start, but stop as soon as the home marker shows (one Back too many closes the app)
        for (let i = 0; i < 3 && !(await atHome()); i++) { await wd.back().catch(() => {}); await sleep(2000); }
      }
      return;
    }
    if (st.record) { await capture(st.record, trail.slice()); return; }
    if (st.back) { await wd.back(); await sleep(2500); return; }
    if (st.scroll) { await wd.scroll(st.scroll); await sleep(2000); log(`  scrolled ${st.scroll}`); return; }
    // { press: "<label>" } - tap an element that the app does not mark clickable (e.g. a list row handled by its parent)
    if (st.press) {
      if (FINAL.test(st.press)) throw new Error(`"${st.press}" would complete the transaction - a person does that step.`);
      const el = await findWithin(`//*[${eq(st.press)}]`);
      if (!el) throw new Error(`"${st.press}" is not on the screen.`);
      await wd.click(el); await sleep(4000); trail.push(st.press); log(`  pressed "${st.press}"`); return;
    }
    // { walk: 1, name: "Partial Login" } - the read-only explorer from the current screen (same safety rules)
    if (st.walk) {
      const found = await explore(wd, { analyze, dir: path.join(dir, `walk-${fileName(st.name || 'screen')}`), maxDepth: st.walk, sleep, log, redact });
      if (found[0]) found[0].name = st.name || found[0].name;
      screens.push(...found); return;
    }
    if (st.tap) {
      if (FINAL.test(st.tap)) throw new Error(`"${st.tap}" would complete the transaction - a person does that step.`);
      const el = await findWithin(`//*[@clickable='true'][${has(st.tap)}]`);
      if (!el) throw new Error(`"${st.tap}" is not on the screen.`);
      await wd.click(el); await sleep(4000); trail.push(st.tap); log(`  tapped "${st.tap}"`); return;
    }
    if (st.type) {
      const el = await findWithin(`//*[self::android.widget.EditText or self::XCUIElementTypeTextField][${has(st.type)}]`);
      if (!el) throw new Error(`The field "${st.type}" is not on the screen.`);
      await wd.click(el); await wd.type(el, st.value); await wd.hideKeyboard(); await sleep(1500); log(`  typed into "${st.type}"`); return;
    }
    throw new Error(`Unknown flow step ${JSON.stringify(st)}`);
  };
  for (const st of steps) await run(st);
  return screens;
}

async function explore(wd, { analyze, dir, maxDepth = 2, maxPerScreen = 12, sleep = sleepDefault, log = () => {}, stop = () => false, redact = [] } = {}) {
  const { screens, capture } = makeRecorder(wd, { analyze, dir, sleep, log, redact });
  const first = await wd.source();
  const err = appError(first);
  if (err) throw new Error(`The app is showing a message, not its home screen: "${err}". Close it on the phone or fix the cause, then explore again.`);
  const targets = (a, parent, depth) => (a.elements || []).filter((e) => NAVIGABLE.has(e.kind) && e.label && e.locators && e.locators[0] && e.locators[0].unique && e.locators[0].stable
    && !UNSAFE.test(e.label) && !isAction(e.label, depth) && !DIALOG_BUTTON.test(e.label.trim()) && !/^back|back button|navigate up|top appbar|header|^close\b|close navigation|إغلاق/i.test(e.label)
    && !(parent || []).includes(e.label))
    // rows of one list ("name label 1", "name label 2"…) open the same screen: only the first is opened
    .filter((e, i, all) => all.findIndex((o) => o.label.replace(/\d+/g, '#') === e.label.replace(/\d+/g, '#')) === i)
    .slice(0, maxPerScreen);
  // an element can vanish between finding and tapping (timers, animations): that is a skip, not a failure
  const tapEl = async (e) => {
    try { const el = await wd.find(e.locators[0].strategy, e.locators[0].value); if (!el) { log(`  "${e.label}" is not on the screen — skipped`); return false; } await wd.click(el); } catch (err) { log(`  "${e.label}" could not be tapped (${err.message}) — skipped`); return false; }
    await sleep(4500); return true;
  };

  const home = await capture('Home', []);
  const seen = new Set([home.analysis.fingerprint && home.analysis.fingerprint.join('|')]);
  const backTo = async (fp, replay) => {
    for (let i = 0; i < 3; i++) {
      await wd.back(); await sleep(2500);
      const xml = await wd.source(); if (/content-desc="Username"|XCUIElementTypeSecureTextField/.test(xml) && i > 0) break;
      const tmp = path.join(dir, '_probe.xml'); fs.writeFileSync(tmp, xml);
      const a = await analyze(tmp); if (similarity(a.fingerprint, fp) >= 0.6) return true;
    }
    for (const step of replay) if (!(await tapEl(step))) return false;   // rebuild the path from home
    return true;
  };

  /** Back to Home, then repeat the taps that led to the current screen (e.g. re-open the side menu, which closes on Back). */
  const restore = async (steps) => {
    for (let i = 0; i < 4; i++) {
      const tmp = path.join(dir, '_probe.xml'); fs.writeFileSync(tmp, await wd.source());
      if (similarity((await analyze(tmp)).fingerprint, home.analysis.fingerprint) >= 0.6) break;
      await wd.back(); await sleep(2500);
    }
    for (const step of steps) {
      if (await tapEl(step)) continue;
      await sleep(3000);                       // a menu may still be closing: one more try
      if (!(await tapEl(step))) return false;
    }
    return true;
  };

  const walk = async (rec, trail, steps, depth) => {
    if (depth > maxDepth) return;
    for (const e of targets(rec.analysis, trail, depth)) {
      if (stop()) return;
      let tapped = await tapEl(e);
      if (!tapped) { log(`  going back to ${trail.length ? `"${trail.join(' › ')}"` : 'Home'} to reach "${e.label}"`); tapped = (await restore(steps)) && (await tapEl(e)); }
      if (!tapped) continue;
      const xml = await wd.source();
      if (/content-desc="Username"/.test(xml)) { log('  the app logged out — stopping'); return; }
      const child = await capture(e.label, trail);
      const key = child.analysis.fingerprint && child.analysis.fingerprint.join('|');
      if (!seen.has(key) && similarity(child.analysis.fingerprint, rec.analysis.fingerprint) < 0.85) { seen.add(key); await walk(child, trail.concat(e.label), steps.concat([e]), depth + 1); }
      if (!(await backTo(rec.analysis.fingerprint, steps))) { log('  lost the way back — stopping'); return; }
    }
  };
  await walk(home, [], [], 1);
  try { fs.unlinkSync(path.join(dir, '_probe.xml')); } catch { /* none */ }
  return screens;
}

/**
 * Best effort: log the explorer's OWN session out at the end, so the test user does not pile up server sessions
 * (some accounts allow only a few: "number of sessions exceeded"). This is the one place a logout is tapped on purpose.
 * Goes back to the start, opens the menu, taps Log out and confirms the app's own "log out?" question.
 * @returns {Promise<boolean>} true when the login screen is shown again
 */
async function logout(wd, { sleep = sleepDefault, log = () => {}, record = null } = {}) {
  const has = (labels) => labels.map((l) => `@content-desc=${xq(l)} or @text=${xq(l)}`).join(' or ');
  const tapAny = async (labels) => {
    const x = `//*[@clickable='true'][${has(labels)} or .//*[${has(labels)}]]`;
    const el = await wd.find('xpath', x).catch(() => null);
    if (!el) return false;
    await wd.click(el).catch(() => {});   // the element can vanish while the app reacts (e.g. the dialog closes): still tapped
    await sleep(2500); return true;
  };
  // logged out = a login screen: the full one, or the PIN-only screen apps show a known user ("partial login");
  // either way there is a password/PIN field and no more side menu
  const atLogin = async () => { const x = await wd.source(); return /password="true"|XCUIElementTypeSecureTextField|content-desc="Username"/.test(x) && !/Hamburger|navigation menu/i.test(x); };
  try {
    for (let i = 0; i < 4 && !(await tapAny(['Hamburger icon', 'Menu', 'menu', 'القائمة'])); i++) { await wd.back(); await sleep(2000); }
    if (!(await tapAny(['Logout', 'Log out', 'logout text', 'Sign out', 'تسجيل الخروج', 'خروج']))) { log('Could not find Log out — the session stays open until the server ends it.'); return false; }
    if (record) await record('Logout confirmation').catch(() => {});   // the only time this dialog is seen: keep it for the Logout tests
    await tapAny(['Yes', 'OK', 'Ok', 'Logout', 'Log out', 'نعم', 'موافق', 'تسجيل الخروج']);   // the app's own confirmation, if any
    const ok = await atLogin();
    log(ok ? 'Logged out (the test user\'s session is closed).' : 'Log out was tapped but the login screen did not come back.');
    return ok;
  } catch (e) { log(`Log out failed: ${e.message}`); return false; }
}
const xq = (s) => (String(s).includes("'") ? `"${s}"` : `'${s}'`);

/** true once the login screen shows (its user field is found). */
const waitForLogin = async (wd, loginField, o = {}) => !!(await waitFor(wd, loginField, o));

/** Name file kept beside a recording: { "screens": { "<index>": "<name>" }, "elements": { "<index>": { "<label or its start>": "<name>" } } } */
const NAMES_FILE = '_names.json';
/**
 * Apply a name file to recorded screens (exploreView().screens). Every element it does not name is skipped (decoration,
 * personal data, duplicates) - so a screen it does not name adds nothing.
 * Labels match with spacing ignored; a long given label (15+ characters) also matches by its start.
 * @returns {{ screens: {[i]: name}, elements: {[i]: {[label]: name | ''}} }}  in the shape exploreSave takes
 */
function applyNames(screens, names) {
  const norm = (t) => String(t).replace(/\s+/g, ' ').trim();
  const N = names || {}; const out = { screens: {}, elements: {} };
  for (const s of screens) {
    const named = String((N.screens || {})[s.i] || '').trim();
    if (named) out.screens[s.i] = named;
    const given = Object.entries(((N.elements || {})[s.i]) || {}).map(([k, v]) => [norm(k), String(v || '').trim()]);
    out.elements[s.i] = {};
    for (const it of s.items || []) {
      const k = norm(it.label);
      const hit = named && given.find(([g]) => k === g || (g.length >= 15 && k.startsWith(g)));
      out.elements[s.i][it.label] = hit ? hit[1] : '';
    }
  }
  return out;
}

module.exports = { waitForLogin, login, explore, logout, recordLoginLinks, recordFlow, FINAL, LOGIN_LINKS, INDEX_FILE, appError, explainAppError, UNSAFE, ACTION, DIALOG_BUTTON, isAction, similarity, applyNames, NAMES_FILE };
