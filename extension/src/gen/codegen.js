'use strict';
/**
 * Java + Appium script generation for frameworks created by this agent (chunks C26, C28).
 * Input: analysed test cases (understand.js) + the client's locator repository.
 * Output: page objects (one per screen), a LoginFlow when needed, one test class per module, test data entries.
 * Rules: no hard-coded test data or expected texts (they go to testdata.properties), secrets only as env: references,
 * descriptions copied verbatim, one assertion per check, cases with open questions or unknown locators are DRAFT
 * (generated, compiled, but @Test(enabled = false) so they cannot run).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { otpFlowJava } = require('./otpFlowJava');

/**
 * Answer meaning "the person fills this value in testdata.properties later" (e.g. account ids, amounts not known yet).
 * The key is written empty with a comment; the test skips itself (not fails) while the value is empty.
 */
const FILL_IN = '@testdata';
const FILL_MARK = '\u0000fill-in:';
const fillIn = (what) => FILL_MARK + what;
/**
 * 0.10.30: which user a login step names, for tests with two users ("Log in as the receiver", "log in as user B",
 * "sign in with the second user"). null = the usual test user (login.user).
 */
function userRole(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(receiver|recipient|beneficiary|payee|second|other|another)\b/.test(t) || /\buser\s*(b|2|two)\b/.test(t)) return 'receiver';
  const m = /\b(?:as|with)\s+(?:the\s+|an?\s+)?(?:user\s+)?([a-z][a-z0-9]{1,20})\b/.exec(t);
  if (m && !/^(user|sender|payer|first|same|valid|correct|registered|existing|my|your|his|her|their|pin|password|otp|credentials?|mobile|phone|number|email|wrong|invalid|incorrect|new|blocked|locked)$/.test(m[1])) return m[1];
  return null;
}
const isFillIn = (v) => typeof v === 'string' && v.startsWith(FILL_MARK);

const BY = { accessibilityId: 'accessibilityId', id: 'id', androidUiAutomator: 'androidUIAutomator', iosPredicate: 'iOSNsPredicateString', iosClassChain: 'iOSClassChain', xpath: 'xpath', name: 'name', className: 'className' };
const LOGIN_PARTS = {
  user: ['mobile number', 'username', 'user name', 'user id', 'phone number', 'msisdn', 'email', 'login', 'user'],
  secret: ['pin', 'password', 'passcode', 'mpin'],
  submit: ['log in', 'login', 'sign in', 'continue', 'submit'],
};

/**
 * Screens a test can use without logging in. Every test starts on a freshly started app, so a case whose first step is
 * on any other screen needs the login first, even when its preconditions only describe the user's data.
 */
const BEFORE_LOGIN = /^\s*(login|partial login|registration|sign ?up|forgot|otp|language|splash|onboarding|welcome)\b/i;
const behindLogin = (screen) => !!String(screen || '').trim() && !BEFORE_LOGIN.test(screen);
/** The repository element a step target is matched to (a person's choice first), or null — no side effects. */
function elementFor(a, target, links, resolve, db) {
  const linked = ((links || {})[a.key] || {})[target];
  if (linked) return db.elements[linked] || null;
  const b = (resolve ? resolve(target, a.module) : [])[0];
  return b && b.score >= 0.8 ? db.elements[b.key] || null : null;
}
/** For a TAP: a screen's title/header is not something to tap — the best match that is not one wins (a person's choice first). */
function tapElementFor(a, target, links, resolve, db) {
  const linked = ((links || {})[a.key] || {})[target];
  if (linked) return db.elements[linked] || null;
  const hits = (resolve ? resolve(target, a.module) : []).filter((b) => b.score >= 0.8).map((b) => db.elements[b.key]).filter(Boolean);
  return hits.find((e) => !/\b(title|header|heading)\b/i.test(e.name)) || hits[0] || null;
}
/** True when the case has no login step but its first step is on a screen behind login. */
function needsImplicitLogin(a, links, resolve, db) {
  const all = [...a.preconditions, ...a.steps];
  if (all.some((x) => x.action === 'login')) return false;
  const s = all.find((x) => x.target);
  const el = s ? elementFor(a, s.target, links, resolve, db) : null;
  return !!el && behindLogin(el.screen);
}
/** "Check the Full Name field" ticks a box only when the element really is a checkbox/switch; otherwise it means look at it. */
const isToggle = (el, target) => (el && el.fingerprint && el.fingerprint.kindFamily === 'toggle') || /\b(check ?box|switch|toggle|radio)\b/i.test(target || '');

/** Repository elements for the login screen: user field, PIN/password field, log-in button (best match each, or null). */
function findLoginElements(resolve, db) {
  // elements of the Login screen itself win over similar ones elsewhere ("PIN" on a PIN-only "Partial Login" screen)
  const onLogin = (x) => db.elements[x.key] && /^\s*login\s*$/i.test(db.elements[x.key].screen || '');
  const pick = (kind) => {
    const all = LOGIN_PARTS[kind].flatMap((p) => resolve(p, 'Login').slice(0, 5)).filter((x) => x && x.score >= 0.8);
    const best = [...all.filter(onLogin), ...all.filter((x) => !onLogin(x))].sort((x, y) => (onLogin(y) - onLogin(x)) || (y.score - x.score))[0];
    return best ? db.elements[best.key] || null : null;
  };
  return { user: pick('user'), secret: pick('secret'), submit: pick('submit') };
}

const javaStr = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
const propKey = (s) => String(s).replace(/([=:#!\\\s])/g, '\\$1');
const propVal = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/^\s/, '\\ ');
// "Vérifier" -> "Verifier": accents removed so Java names stay readable ASCII
const words = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
const pascal = (s) => { const w = words(s).map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase()).join(''); return /^\d/.test(w) ? `N${w}` : w || 'Element'; };
const camel = (s) => { const p = pascal(s); return p[0].toLowerCase() + p.slice(1); };
const constName = (s) => { const c = words(s).join('_').toUpperCase(); return /^\d/.test(c) ? `E_${c}` : c || 'ELEMENT'; };
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
/** "Topup" and "Account Top-up" are the same screen; "Login" and "Account Top-up" are not. */
const sameScreen = (a, b) => { const x = words(a).join('').toLowerCase(); const y = words(b).join('').toLowerCase(); return !!x && !!y && (x.includes(y) || y.includes(x)); };

/**
 * Screen navigation from the recorded paths (repository db.screens[screen].path = labels tapped from Home).
 * A test case often says only "Navigate to Profile Details": the generator adds the recorded taps that open the screen
 * of the next element (e.g. the side menu first) — only from Home, only with recorded elements, never confirm/pay.
 */
const HOME_SCREEN = /^\s*home(\s*screen)?\s*$/i;
/** "Forgot PIN screen" / "the Main Login page" → "Forgot PIN" / "Login"; null when the target is not a screen. */
function screenTarget(target) {
  const m = /^(?:the\s+)?(?:main\s+)?(.+?)\s+(?:screen|page)$/i.exec(String(target || '').trim());
  return m ? m[1].trim() : null;
}
/** Screens the repository knows (recorded elements' screens), best match first. */
function knownScreen(name, db) {
  const all = [...new Set(Object.values(db.elements || {}).map((e) => e.screen).filter(Boolean))];
  const bare = (s) => String(s).toLowerCase().replace(/\s+(screen|page)$/, '').replace(/^(the|main)\s+/, '').trim();
  return all.find((s) => bare(s) === bare(name)) || all.find((s) => sameScreen(s, name) && Math.abs(bare(s).length - bare(name).length) <= 4) || null;
}
/**
 * The element that proves a screen is shown: its title/header when recorded, else the best match ON that screen.
 * Never an element of another screen (a "Forgot PIN" link on the Login screen does not prove the Forgot PIN screen).
 */
function screenProof(screen, target, db, resolve) {
  const on = Object.values(db.elements || {}).filter((e) => e.screen === screen && (e.strategies || []).some((s) => !s.broken));
  const title = on.find((e) => /\b(title|header|heading)\b/i.test(e.name));
  if (title) return title;
  const hit = (resolve ? resolve(target, screen) : []).map((b) => db.elements[b.key]).find((e) => e && e.screen === screen);
  return hit || null;
}
function makeNavigator(db) {
  const screens = (db && db.screens) || {};
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const isLabelOf = (el, label) => norm(el.name) === norm(label) || (el.strategies || []).some((s) => !s.broken && (norm(s.value) === norm(label)
    || String(s.value).includes(`'${String(label).trim()}'`) || String(s.value).includes(`"${String(label).trim()}"`)));
  const byLabel = (label, onScreen) => {
    const all = Object.values(db.elements || {}).filter((e) => isLabelOf(e, label));
    return all.find((e) => sameScreen(e.screen, onScreen)) || null;
  };
  /** screen that tapping this element opens (it is the last tap of that screen's recorded path), or null */
  const opens = (el) => {
    if (!el) return null;
    const hit = Object.entries(screens).find(([, sc]) => sc.from !== 'Login' && sc.path && sc.path.length && isLabelOf(el, sc.path[sc.path.length - 1]));
    return hit ? hit[0] : null;
  };
  /** repository elements to tap, from Home, to reach `screen` (null when no recorded path or an element is missing) */
  const pathTo = (screen) => {
    const sc = Object.entries(screens).find(([n]) => n === screen);   // exact: "Login" is not "Partial Login"
    if (!sc || sc[1].from === 'Login' || !sc[1].path || !sc[1].path.length) return null;
    const out = []; let on = 'Home Screen';
    for (const label of sc[1].path) {
      const e = byLabel(label, on) || (out.length ? null : Object.values(db.elements || {}).find((x) => HOME_SCREEN.test(x.screen || '') && isLabelOf(x, label)));
      if (!e) return null;
      out.push(e); on = opens(e) || e.screen;
    }
    return out;
  };
  return { opens, pathTo, isHome: (s) => HOME_SCREEN.test(s || '') };
}

/**
 * @param o.basePackage        e.g. com.mobileagent.acmebank
 * @param o.analyses           [analysis] from understand.analyzeCase (with .source info)
 * @param o.repo               locator repository db ({elements})
 * @param o.resolve            (phrase, screenHint) => [{key, score}] — element matching
 * @param o.links              { [caseKey]: { [target]: elementKey } } — choices confirmed by a person
 * @param o.clientLogin        { user, secret } (secret must be env:NAME)
 * @returns {{ files: [{path, content}], testData: {key: value}, cases: [{key, id, draft, reasons, testClass, method}], unresolved: [...] }}
 */
/**
 * D58: where an agent-made standard project keeps its framework classes. New projects: src/test/java (one java folder,
 * like the teams' own projects); projects made before 0.9.25: src/main/java (kept, never moved).
 */
function javaRootFor(root, basePackage) {
  const fs = require('fs'); const path = require('path');
  const old = root && path.join(root, 'src', 'main', 'java', ...String(basePackage || '').split('.'), 'core');
  return old && fs.existsSync(old) ? 'src/main/java' : 'src/test/java';
}

function generateScripts(o) {
  const P = o.basePackage; const PD = P.replace(/\./g, '/');
  const JR = o.javaRoot || 'src/main/java';
  const db = o.repo || { elements: {} }; const links = o.links || {};
  const pages = new Map();         // pageClass -> { screen, elements: Map(constName -> {name, el|null}), methods: Map(sig -> code), cases:Set }
  const testData = {}; const caseOwned = []; const casesOut = []; const unresolved = []; const testClasses = new Map();
  let needsLogin = false; let needsText = false; let needsRequired = false; let needsUsers = false;
  // framework v10: LoginGuard (no second PIN try after the app refused one) and Users (tests with two users)
  const v10 = (o.frameworkVersion || 0) >= 10;

  const pageFor = (screen) => {
    const cls = `${pascal(screen)}Page`;
    if (!pages.has(cls)) pages.set(cls, { cls, screen, elements: new Map(), byKey: new Map(), methods: new Map(), cases: new Set() });
    return pages.get(cls);
  };
  /** One constant per element per page: reuse the existing one for the same repository element. */
  const declare = (page, el, fallbackName) => {
    if (el && page.byKey.has(el.key)) return page.byKey.get(el.key);
    let cn = constName(el ? el.name : fallbackName); let i = 2;
    while (page.elements.has(cn) && (page.elements.get(cn).el || {}).key !== (el || {}).key) cn = `${constName(el ? el.name : fallbackName)}_${i++}`;
    if (!page.elements.has(cn)) page.elements.set(cn, { name: el ? el.name : fallbackName, el });
    if (el) page.byKey.set(el.key, cn);
    return cn;
  };
  const caseLinks = {};
  /** Resolve a step target to {page, constant} — draft reason when unknown. */
  const element = (a, target, reasons) => {
    const linked = (links[a.key] || {})[target];
    let el = linked ? db.elements[linked] : null; let score = linked ? 1 : 0;
    if (!el) { const best = (o.resolve ? o.resolve(target, a.module) : [])[0]; if (best && best.score >= 0.8) { el = db.elements[best.key]; score = best.score; } }
    const page = pageFor(el ? el.screen : (a.module || 'App'));
    const cn = declare(page, el, target);
    page.cases.add(a.id);
    // every match is reported so a person can confirm it (especially when it comes from another screen)
    (caseLinks[a.key] = caseLinks[a.key] || {})[target] = el
      ? { elementKey: el.key, element: el.name, screen: el.screen, score, confirmed: !!linked, otherScreen: !!a.module && !sameScreen(el.screen, a.module) }
      : null;
    if (!el || !el.strategies.length) { reasons.push(`no locator yet for "${target}"`); unresolved.push({ caseKey: a.key, target, screen: page.screen }); }
    return { page, cn, method: pascal(el ? el.name : target), varName: camel(page.cls) };
  };
  const addMethod = (page, sig, code) => { if (!page.methods.has(sig)) page.methods.set(sig, code); };

  for (const a of o.analyses) {
    // a person decided this case cannot be automated: it is still generated (pages stay complete) but never enabled
    const reasons = [...(a.cannotAutomate ? [`cannot be automated: ${a.cannotAutomate}`] : []), ...a.questions.map((q) => q.text)];
    const lines = []; const usedPages = new Set(); const caseId = a.id; let checkNo = 0; const required = [];
    const use = (r) => { usedPages.add(r.page.cls); return r.varName; };
    const note = (t) => lines.push(`// ${String(t).replace(/\n/g, ' ')}`);
    const all = [...a.preconditions, ...a.steps];
    if (needsImplicitLogin(a, links, o.resolve, db)) {
      // every test starts on a fresh app: a case that begins behind the login logs in first
      all.unshift({ action: 'login', text: 'Log in first (added by the agent: the first step is on a screen behind login).' });
    }
    for (const s of all) {
      if (s.action === 'launch') { note(`${s.text} — the app is started by BaseTest before each test.`); continue; }
      if (s.action === 'note') { note(`Precondition: ${s.text}`); continue; }
      if (s.action === 'login' && v10 && userRole(s.detail || s.text)) {
        // a second user in the same test: the app is reset and that user logs in (Users.switchTo)
        needsLogin = true; needsUsers = true;
        const role = userRole(s.detail || s.text);
        for (const [k, what] of [['user', `user / mobile number of the ${role} user`], ['secret', `PIN / password of the ${role} user: write env:NAME and set the environment variable NAME`]]) {
          const key = `users.${role}.${k}`;
          if (testData[key] === undefined || testData[key] === null) testData[key] = fillIn(what);
          required.push(key);
        }
        lines.push(`Users.switchTo(${javaStr(role)});   // ${s.text}`);
        continue;
      }
      if (s.action === 'login') {
        needsLogin = true;
        if (!(o.clientLogin && o.clientLogin.user && /^env:/.test(o.clientLogin.secret || ''))) reasons.push('login user / PIN not confirmed');
        // framework v10: a login the test case expects to fail ("log in with a wrong PIN") is not counted by LoginGuard
        if (v10 && /\b(wrong|invalid|incorrect|blocked|locked|expired)\b/i.test(`${s.detail || ''} ${s.text || ''}`)) lines.push('LoginGuard.expectRefusal();   // this login is meant to be refused');
        lines.push(`LoginFlow.login(TestData.get("login.user"), TestData.get("login.secret"));   // ${s.text}`);
        continue;
      }
      if (s.action === 'none') { note(`No action needed: ${s.text}`); continue; }
      if (s.action === 'unknown') { note(`NOT AUTOMATED YET: "${s.text}" — answer the question in the agent to generate this step.`); continue; }
      if (s.action === 'enterKey') { lines.push(`DriverManager.get().switchTo().activeElement().sendKeys(org.openqa.selenium.Keys.ENTER);   // ${s.text}`); continue; }
      if (s.action === 'back') { lines.push(`DriverManager.get().navigate().back();   // ${s.text}`); continue; }
      if (s.action === 'swipe') { lines.push(`GestureUtils.swipe(DriverManager.get(), ${javaStr(s.value)});   // ${s.text}`); continue; }
      if (s.action === 'verifyOutcome') { note(`CHECK NOT AUTOMATED YET: "${s.text}"`); continue; }
      if (s.action && s.action.startsWith('verify')) { emitCheck(s); continue; }
      const r = element(a, s.target, reasons); const v = use(r);
      switch (s.action) {
        case 'tap':
          addMethod(r.page, `tap${r.method}`, `    public void tap${r.method}() {\n        tap(${r.cn});\n    }`);
          lines.push(`${v}.tap${r.method}();   // ${s.text}`); break;
        case 'type': {
          addMethod(r.page, `enter${r.method}`, `    public void enter${r.method}(String value) {\n        type(${r.cn}, value);\n    }`);
          const key = `${caseId}.${s.dataKey}`;
          if (s.value === null || s.value === undefined) { reasons.push(`no value for "${s.target}"`); testData[key] = testData[key] || null; }
          else if (s.value === FILL_IN) { testData[key] = fillIn(`${s.target} (${caseId})`); required.push(key); }   // the person fills it in later
          else { testData[key] = s.value; if (/^this test case's /.test(s.valueFrom || '')) caseOwned.push(key); }
          lines.push(`${v}.enter${r.method}(TestData.get(${javaStr(key)}));   // ${s.text}`); break;
        }
        case 'clear':
          addMethod(r.page, `clear${r.method}`, `    public void clear${r.method}() {\n        find(${r.cn}).clear();\n    }`);
          lines.push(`${v}.clear${r.method}();   // ${s.text}`); break;
        case 'scrollTo':
          addMethod(r.page, `scrollTo${r.method}`, `    public void scrollTo${r.method}() {\n        if (!GestureUtils.scrollTo(driver, ${r.cn}, 8)) {\n            throw new NoSuchElementException("Could not scroll to " + ${r.cn}.name());\n        }\n    }`);
          lines.push(`${v}.scrollTo${r.method}();   // ${s.text}`); break;
        case 'waitFor':
          addMethod(r.page, `waitFor${r.method}`, `    public void waitFor${r.method}() {\n        find(${r.cn});\n    }`);
          lines.push(`${v}.waitFor${r.method}();   // ${s.text}`); break;
        case 'check':
          if (!isToggle(elementFor(a, s.target, links, o.resolve, db), s.target)) { emitCheck({ action: 'verifyVisible', target: s.target, text: s.text }); break; }
          addMethod(r.page, `set${r.method}Checked`, `    public void set${r.method}Checked(boolean on) {\n        WebElement element = find(${r.cn});\n        boolean checked = "true".equals(element.getAttribute("checked")) || "1".equals(element.getAttribute("value"));\n        if (checked != on) {\n            element.click();\n        }\n    }`);
          lines.push(`${v}.set${r.method}Checked(${s.value === 'on'});   // ${s.text}`); break;
        default: note(`Step not generated: ${s.text}`);
      }
    }
    function emitCheck(c) {
      const msg = javaStr(c.expected || c.text);
      // two expected-result lines can prove the same thing: assert once, mention the other line in a comment
      const push = lines.push.bind(lines);
      const lines_ = { push: (stmt) => {
        const call = stmt.slice(0, stmt.lastIndexOf(', '));
        const i = lines.findIndex((l) => l.startsWith(`${call}, `));
        if (i < 0) return push(stmt);
        lines[i] = `${lines[i]}   // also: ${String(c.expected || c.text).replace(/\s+/g, ' ').slice(0, 100)}`;
        return lines.length;
      } };
      return emitCheckInto(c, msg, lines_);
    }
    function emitCheckInto(c, msg, lines) {
      if (c.action === 'verifyText') {
        needsText = true; checkNo++;
        const key = `${caseId}.expected.${checkNo}`; testData[key] = c.value;
        lines.push(`Assert.assertTrue(ScreenText.isShown(TestData.get(${javaStr(key)})), ${msg});`); return;
      }
      if (c.action === 'verifyOutcome') { note(`CHECK NOT AUTOMATED YET: "${c.text}" — answer the question in the agent.`); return; }
      const r = element(a, c.target, reasons); const v = use(r);
      if (c.action === 'verifyVisible' || c.action === 'verifyScreen') {
        addMethod(r.page, `is${r.method}Shown`, `    public boolean is${r.method}Shown() {\n        return isShown(${r.cn});\n    }`);
        lines.push(`Assert.assertTrue(${v}.is${r.method}Shown(), ${msg});`);
      } else if (c.action === 'verifyGone') {
        addMethod(r.page, `is${r.method}ShownWithin`, `    public boolean is${r.method}ShownWithin(Duration wait) {\n        return isShown(${r.cn}, wait);\n    }`);
        lines.push(`Assert.assertFalse(${v}.is${r.method}ShownWithin(Duration.ofSeconds(3)), ${msg});`);
      } else if (c.action === 'verifyEnabled') {
        addMethod(r.page, `is${r.method}Enabled`, `    public boolean is${r.method}Enabled() {\n        return find(${r.cn}).isEnabled();\n    }`);
        lines.push(`Assert.${c.value === false ? 'assertFalse' : 'assertTrue'}(${v}.is${r.method}Enabled(), ${msg});`);
      }
    }
    a.checks.forEach(emitCheck);
    if (!a.checks.length) note('NO CHECK: the test case has no expected result yet.');

    const uniqueReasons = [...new Set(reasons)];
    const draft = uniqueReasons.length > 0;
    const testCls = `${pascal(a.module || 'App')}Test`;
    if (!testClasses.has(testCls)) testClasses.set(testCls, { cls: testCls, module: a.module || 'App', methods: [], names: new Set() });
    const tc = testClasses.get(testCls);
    // "To verify the top-up screen opens" -> verifyTheTopUpScreenOpens
    let method = camel(String(a.title || a.id).replace(/^\s*to\s+(?=verify|check|validate|ensure)/i, '')); if (method.length > 60) method = method.slice(0, 60);
    if (!/^[a-z]/.test(method)) method = `test${pascal(method)}`;
    let m2 = method; let i = 2; while (tc.names.has(m2)) m2 = `${method}${i++}`; tc.names.add(m2);
    const pageVars = [...usedPages].map((cls) => `        ${cls} ${camel(cls)} = new ${cls}();`);
    const descr = `${a.id}: ${a.description || a.title}`;
    if (required.length) needsRequired = true;
    tc.methods.push([
      '    /**',
      `     * ${a.id} — ${String(a.title || '').replace(/\*\//g, '* /')}`,
      ...(draft ? ['     * DRAFT (will not run until resolved):', ...uniqueReasons.map((r) => `     *  - ${r.replace(/\*\//g, '* /')}`)] : []),
      '     */',
      `    @Test(${draft ? 'enabled = false, ' : ''}description = ${javaStr(draft ? `DRAFT ${descr}` : descr)})`,
      `    public void ${m2}() {`,
      ...pageVars,
      ...(required.length ? [`        RequiredData.require(${[...new Set(required)].map(javaStr).join(', ')});   // fill these in testdata.properties`] : []),
      ...lines.map((l) => `        ${l}`),
      '    }',
    ].join('\n'));
    casesOut.push({ key: a.key, id: a.id, draft, reasons: uniqueReasons, testClass: `${P}.tests.${testCls}`, method: m2, links: caseLinks[a.key] || {} });
  }

  // ---------------------------------------------------------------- login flow
  const files = [];
  if (needsLogin) {
    const lp = pageFor('Login'); const reasons = [];
    const found = o.resolve ? findLoginElements(o.resolve, db) : {};
    const part = (kind, label) => {
      const el = found[kind] || null;
      if (!el) unresolved.push({ caseKey: 'login', target: label, screen: 'Login' });
      return declare(lp, el, label);
    };
    const u = part('user', 'User / mobile number field'); const s = part('secret', 'PIN / password field'); const b = part('submit', 'Log in button');
    lp.methods.set('enterUser', `    public void enterUser(String user) {\n        type(${u}, user);\n    }`);
    lp.methods.set('enterSecret', `    public void enterSecret(String secret) {\n        type(${s}, secret);\n    }`);
    // the keyboard can cover the log-in button (and Compose does not draw what is covered): hide it first
    lp.methods.set('tapLogIn', `    public void tapLogIn() {\n        hideKeyboard();\n        tap(${b});\n    }`);
    if (o.clientLogin && o.clientLogin.user) testData['login.user'] = o.clientLogin.user; else testData['login.user'] = testData['login.user'] || null;
    if (o.clientLogin && /^env:/.test(o.clientLogin.secret || '')) testData['login.secret'] = o.clientLogin.secret; else testData['login.secret'] = testData['login.secret'] || null;
    const otp = o.otp && o.otp.url ? o.otp : null;
    if (otp) {
      testData['login.otpUrl'] = otp.url; testData['login.otpField'] = otp.field || 'otp';
      files.push({ path: `${JR}/${PD}/flows/OtpFlow.java`, content: otpFlowJava(P) });
    }
    files.push({ path: `${JR}/${PD}/flows/LoginFlow.java`, content: loginFlowJava(P, { otp: !!otp, guard: v10 }) });
    if (needsUsers) files.push({ path: `${JR}/${PD}/flows/Users.java`, content: usersJava(P) });
    void reasons;
  }
  if (needsRequired) {
    files.push({ path: `${JR}/${PD}/config/RequiredData.java`, content: `package ${P}.config;

import org.testng.SkipException;

/** Skips a test (it does not fail) while a value it needs is still empty in testdata.properties. Generated by Mobile Automation Agent. */
public final class RequiredData {

    private RequiredData() {
    }

    public static void require(String... keys) {
        for (String key : keys) {
            String value;
            try {
                value = TestData.get(key);
            } catch (IllegalStateException e) {
                value = "";
            }
            if (value == null || value.trim().isEmpty()) {
                throw new SkipException("Fill in '" + key + "' in src/test/resources/testdata/testdata.properties to run this test.");
            }
        }
    }
}
` });
  }
  if (needsText) {
    files.push({ path: `${JR}/${PD}/pages/ScreenText.java`, content: `package ${P}.pages;

import ${P}.config.Config;
import ${P}.core.DriverManager;
import ${P}.locators.Locator;
import io.appium.java_client.AppiumBy;
import java.time.Duration;

/** Checks that a text (message, title...) is visible anywhere on the screen. Generated by Mobile Automation Agent. */
public final class ScreenText {

    private ScreenText() {
    }

    public static boolean isShown(String text) {
        String escaped = text.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"");
        Locator locator = Locator.named("text \\"" + text + "\\"")
            .android(AppiumBy.androidUIAutomator("new UiSelector().textContains(\\"" + escaped + "\\")"),
                AppiumBy.androidUIAutomator("new UiSelector().descriptionContains(\\"" + escaped + "\\")"))
            .ios(AppiumBy.iOSNsPredicateString("label CONTAINS \\"" + escaped + "\\" OR value CONTAINS \\"" + escaped + "\\""))
            .build();
        return locator.isDisplayed(DriverManager.get(), Duration.ofSeconds(Config.getInt("wait.seconds", 15)));
    }
}
` });
  }

  // ---------------------------------------------------------------- page classes
  for (const pg of pages.values()) {
    const fields = [...pg.elements.entries()].map(([cn, { name, el }]) => {
      const strategies = el ? el.strategies.filter((s) => !s.broken) : [];   // locators a person confirmed as broken are left out
      const src = el ? [...new Set(strategies.map((s) => s.source))].join(', ') : '';
      if (!strategies.length) {
        return `    /** "${name}" — NO LOCATOR YET: capture this screen or add a locator in the agent's Locator repository. Tests using it are DRAFT. */\n    private static final Locator ${cn} = Locator.named(${javaStr(name)}).build();`;
      }
      const group = (plat) => strategies.filter((s) => s.platform === plat).map((s) => `AppiumBy.${BY[s.strategy] || 'xpath'}(${javaStr(s.value)})`);
      const parts = [['both', group('both')], ['android', group('android')], ['ios', group('ios')]].filter(([, g]) => g.length)
        .map(([plat, g]) => `\n        .${plat}(${g.join(',\n            ')})`).join('');
      return `    /** "${name}" (${src}). */\n    private static final Locator ${cn} = Locator.named(${javaStr(name)})${parts}\n        .build();`;
    });
    const body = [...pg.methods.values()].join('\n\n');
    const imports = [`import ${P}.core.BasePage;`, `import ${P}.locators.Locator;`];
    if (fields.some((f) => f.includes('AppiumBy.'))) imports.push('import io.appium.java_client.AppiumBy;');
    if (body.includes('Duration')) imports.push('import java.time.Duration;');
    if (body.includes('GestureUtils')) imports.push(`import ${P}.utilities.GestureUtils;`);
    if (body.includes('NoSuchElementException')) imports.push('import org.openqa.selenium.NoSuchElementException;');
    if (body.includes('WebElement')) imports.push('import org.openqa.selenium.WebElement;');
    files.push({ path: `${JR}/${PD}/pages/${pg.cls}.java`, content: `package ${P}.pages;

${imports.sort().join('\n')}

/** The "${pg.screen}" screen. Generated by Mobile Automation Agent${pg.cases.size ? ` for ${[...pg.cases].join(', ')}` : ''}. */
public class ${pg.cls} extends BasePage {

${fields.join('\n\n')}

${body}
}
` });
  }

  // ---------------------------------------------------------------- test classes
  for (const t of testClasses.values()) {
    const all = t.methods.join('\n\n');
    const imports = [`import ${P}.core.BaseTest;`, 'import org.testng.annotations.Test;'];
    if (/TestData\./.test(all)) imports.push(`import ${P}.config.TestData;`);
    if (/RequiredData\./.test(all)) imports.push(`import ${P}.config.RequiredData;`);
    if (/Assert\./.test(all)) imports.push('import org.testng.Assert;');
    if (/LoginFlow\./.test(all)) imports.push(`import ${P}.flows.LoginFlow;`);
    if (/\bUsers\./.test(all)) imports.push(`import ${P}.flows.Users;`);
    if (/LoginGuard\./.test(all)) imports.push(`import ${P}.core.LoginGuard;`);
    if (/DriverManager\./.test(all)) imports.push(`import ${P}.core.DriverManager;`);
    if (/GestureUtils\./.test(all)) imports.push(`import ${P}.utilities.GestureUtils;`);
    if (/Duration\./.test(all)) imports.push('import java.time.Duration;');
    if (/ScreenText\./.test(all)) imports.push(`import ${P}.pages.ScreenText;`);
    for (const pg of pages.keys()) if (new RegExp(`\\b${pg}\\b`).test(all)) imports.push(`import ${P}.pages.${pg};`);
    files.push({ path: `src/test/java/${PD}/tests/${t.cls}.java`, content: `package ${P}.tests;

${[...new Set(imports)].sort().join('\n')}

/** "${t.module}" test cases. Generated by Mobile Automation Agent — descriptions are copied exactly from the test-case file. */
public class ${t.cls} extends BaseTest {

${all}
}
` });
  }
  // fingerprints of the elements these tests use, so self-healing can recognise them later
  const fingerprints = {};
  for (const pg of pages.values()) for (const { name, el } of pg.elements.values()) if (el && el.fingerprint) fingerprints[name] = { ...el.fingerprint, repoKey: el.key };
  return { files, testData, caseOwned, cases: casesOut, unresolved, fingerprints };
}

/** A key whose value is a secret: it is written as env:NAME, never as the value. */
const SECRET_KEY = /(^|[._])(pin|secret|password|passcode|mpin|otp)/i;
const neededComment = (k) => (SECRET_KEY.test(k)
  ? '# NEEDED (secret): write env:NAME, e.g. env:APP_PIN, and set that environment variable on the computer that runs the tests — never the value itself'
  : '# NEEDED: fill in the value (or answer the question in the agent and generate again)');
/** The commented-out "needed" lines written before 0.10.15 (each generation repeated them). */
const OLD_NEEDED = /^\s*#\s*(\S+?)=\s*<- needed: answer the question in the agent\s*$/;

/**
 * Merge new test data into an existing testdata.properties text. Existing values are never changed.
 * 0.10.15: a value nobody has given yet is written as a real, empty key (with a NEEDED comment) so it can be filled in
 * here; old commented-out "needed" lines are replaced by that one key (they were repeated by every generation).
 */
function mergeTestData(existingText, entries, opts = {}) {
  const existing = {}; const conflicts = []; const added = [];
  // 0.10.26: keys whose value a person typed on the test case itself (Mobile number / PIN / Amount) replace the file's value
  const overwrite = new Set(opts.overwrite || []); const replaced = [];
  const oldNeeded = [];
  const kept = [];
  for (const line of String(existingText || '').split(/\r?\n/)) {
    const old = OLD_NEEDED.exec(line);
    if (old) { oldNeeded.push(old[1].replace(/\\(.)/g, '$1')); continue; }
    kept.push(line);
    const m = /^\s*([^#!\s][^=:]*?)\s*[=:]\s*(.*)$/.exec(line);
    if (m) existing[m[1].replace(/\\(.)/g, '$1')] = m[2];
  }
  const all = { ...Object.fromEntries(oldNeeded.map((k) => [k, null])), ...entries };
  let out = kept.join('\n').replace(/\s*$/, '\n');
  for (const [k, v] of Object.entries(all)) {
    // a value the person filled in is never replaced
    if (k in existing) {
      if (v !== null && !isFillIn(v) && existing[k] !== propVal(v)) {
        if (overwrite.has(k)) {
          const lit = propKey(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(`^([ \\t]*${lit}[ \\t]*[=:]).*$`, 'm');
          if (re.test(out)) { out = out.replace(re, (m0, a) => a + propVal(v)); existing[k] = propVal(v); replaced.push(k); continue; }
        }
        conflicts.push({ key: k, kept: existing[k], new: v });
      }
      continue;
    }
    if (isFillIn(v)) out += `# FILL IN: ${v.slice(FILL_MARK.length).replace(/[\r\n]+/g, ' ')}\n${propKey(k)}=\n`;
    else if (v === null) out += `${neededComment(k)}\n${propKey(k)}=\n`;
    else out += `${propKey(k)}=${propVal(v)}\n`;
    existing[k] = v === null || isFillIn(v) ? '' : propVal(v);
    added.push(k);
  }
  return { text: out, added, conflicts, replaced };
}

/**
 * 0.10.15: every key the project's tests read with TestData.get("…") / RequiredData.require("…") exists in
 * src/test/resources/testdata/testdata.properties (empty with a NEEDED comment when nobody has given it yet), so the
 * person can fill the values in that file. Values already there are never changed. Returns the keys added.
 */
/**
 * 0.10.20 (D91): the login from the client's test data (Test cases page): "mobile number" / "user name" for the user,
 * "PIN" / "password" for the secret - the secret only as an env:NAME reference. { user, secret } or null.
 */
function loginFromClientData(values) {
  const v = values || {}; const find = (re) => { const k = Object.keys(v).find((x) => re.test(String(x).trim())); return k ? String(v[k] || '').trim() : ''; };
  const user = find(/^(login\s+)?(mobile(\s+number)?|phone(\s+number)?|msisdn|user(\s*name)?|user\s*id|login\s*id)$/i);
  const secret = find(/^(login\s+)?(pin|m-?pin|password|passcode)$/i);
  if (!user && !secret) return null;
  return { user: user || '', secret: /^env:[A-Za-z_][A-Za-z0-9_]*$/.test(secret) ? secret : '' };
}

function syncTestDataKeys(root, { defaults } = {}) {
  const fs = require('fs'); const path = require('path');
  const keys = new Set();
  const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.java')) { const t = fs.readFileSync(p, 'utf8'); for (const m of t.matchAll(/\b(?:TestData\.get|RequiredData\.require)\s*\(([^)]*)\)/g)) for (const s of m[1].matchAll(/"((?:[^"\\]|\\.)+)"/g)) keys.add(s[1]); } } };
  walk(path.join(root, 'src', 'test', 'java'));
  const file = path.join(root, 'src', 'test', 'resources', 'testdata', 'testdata.properties');
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const r = mergeTestData(before || '# Test data used by the tests, one key per value: <TEST_CASE_ID>.<name>=value\n# Secrets are never written here: use env:NAME and set the environment variable NAME.\n', Object.fromEntries([...keys].sort().map((k) => [k, null])));
  // 0.10.20: empty keys get a value the person already gave elsewhere (e.g. the login from the client's test data);
  // a key with a value is never changed; a secret-like key only takes an env:NAME reference
  const filled = [];
  for (const [k, val] of Object.entries(defaults || {})) {
    const value = String(val || '').trim(); if (!value || /[\r\n]/.test(value)) continue;
    if (SECRET_KEY.test(k) && !/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(value)) continue;
    const re = new RegExp(`^([ \\t]*${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*=)[ \\t]*$`, 'm');
    if (re.test(r.text)) { r.text = r.text.replace(re, (m, a) => `${a}${value.replace(/\\/g, '\\\\')}`); filled.push(k); }
  }
  if (r.text !== before) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, r.text); }
  return { file, added: r.added, filled, changed: r.text !== before };
}

/**
 * Write generated files safely. A file is replaced only if the agent wrote it before AND nobody changed it since;
 * otherwise the new version is written next to it as <file>.agent-new.
 */
function writeGenerated(root, files) {
  const manifestPath = path.join(root, '.mobile-agent', 'generated.json');
  let manifest = {}; try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { /* first time */ }
  const result = { created: [], updated: [], unchanged: [], keptYours: [] };
  for (const f of files) {
    const p = path.join(root, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (!fs.existsSync(p)) { fs.writeFileSync(p, f.content); manifest[f.path] = sha(f.content); result.created.push(f.path); continue; }
    const current = fs.readFileSync(p, 'utf8');
    if (current === f.content) { manifest[f.path] = sha(f.content); result.unchanged.push(f.path); continue; }
    if (manifest[f.path] && manifest[f.path] === sha(current)) { fs.writeFileSync(p, f.content); manifest[f.path] = sha(f.content); result.updated.push(f.path); continue; }
    fs.writeFileSync(`${p}.agent-new`, f.content); result.keptYours.push(f.path);
  }
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  return result;
}

/** Every file the agent has generated into the project (.mobile-agent/generated.json), changed since or not. */
function generatedFiles(root) {
  try { return new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'generated.json'), 'utf8')))); } catch { return new Set(); }
}

/**
 * Start over: undo what GENERATION added to a project, nothing else.
 * - generated files (manifest) that nobody changed are deleted; changed ones are kept and listed;
 * - "<file>.agent-new" files (a newer version written beside a file a person changed) are deleted;
 * - properties files the generator appended to are restored from "<file>.agent-backup", but only when the current
 *   file still starts with that backup (= nothing but the agent's lines were added); otherwise kept and listed.
 * Files the "add self-healing" option changed (Java/pom) are left as they are.
 */
function resetGenerated(root) {
  const out = { deleted: [], keptEdited: [], keptFramework: [], restored: [], keptChanged: [], removedNew: [], unmerged: [] };
  // tests merged into team classes and suite lines (D40): remove the marked blocks/lines and the imports added
  const MT = require('./mergeTeam');
  const statePath = path.join(root, '.mobile-agent', 'merged.json');
  let state = {}; try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { state = {}; }
  for (const [rel, info] of Object.entries(state)) {
    if (rel === '__suite') continue;
    const p = path.join(root, ...rel.split('/'));
    if (!fs.existsSync(p)) continue;
    const backup = `${p}.agent-merge-backup`;
    const wasEmpty = fs.existsSync(backup) && !fs.readFileSync(backup, 'utf8').trim();
    fs.writeFileSync(p, wasEmpty ? '' : MT.unmerge(fs.readFileSync(p, 'utf8'), info.addedImports || []));
    fs.rmSync(backup, { force: true }); out.unmerged.push(rel);
  }
  if (state.__suite) {
    const sp = path.join(root, ...state.__suite.split('/'));
    if (fs.existsSync(sp)) { fs.writeFileSync(sp, MT.stripSuite(fs.readFileSync(sp, 'utf8'))); out.unmerged.push(state.__suite); }
    fs.rmSync(`${sp}.agent-merge-backup`, { force: true });
  }
  fs.rmSync(statePath, { force: true });
  const manifestPath = path.join(root, '.mobile-agent', 'generated.json');
  let manifest = {}; try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { /* nothing generated */ }
  const own = agentOwnedFiles(root);
  const keepFw = frameworkGuard(root, manifest);
  for (const rel of Object.keys(manifest)) {
    const p = path.join(root, ...rel.split('/'));
    if (!fs.existsSync(p)) { delete manifest[rel]; continue; }
    if (keepFw(rel)) { out.keptFramework.push(rel); continue; }   // 0.10.16 (D88): the framework itself stays
    if (own.has(rel)) { fs.rmSync(p, { force: true }); out.deleted.push(rel); delete manifest[rel]; } else out.keptEdited.push(rel);
  }
  const walk = (d, rel = '') => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isDirectory()) { if (!/^(\.git|target|node_modules|lib-repo|reports|logs|CITReports)$/.test(e.name)) walk(path.join(d, e.name), `${rel}${e.name}/`); continue; }
      const p = path.join(d, e.name);
      if (/\.agent-new$/.test(e.name)) { fs.rmSync(p, { force: true }); out.removedNew.push(`${rel}${e.name}`); continue; }
      if (/\.properties\.agent-backup$/.test(e.name)) {
        const orig = p.replace(/\.agent-backup$/, '');
        const before = fs.readFileSync(p, 'utf8'); let now = ''; try { now = fs.readFileSync(orig, 'utf8'); } catch { /* gone */ }
        if (now.startsWith(before.replace(/\s*$/, ''))) { fs.writeFileSync(orig, before); fs.rmSync(p, { force: true }); out.restored.push(`${rel}${e.name.replace(/\.agent-backup$/, '')}`); } else out.keptChanged.push(`${rel}${e.name.replace(/\.agent-backup$/, '')}`);
      }
    }
  };
  walk(root);
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  return out;
}

/**
 * 0.10.16 (D88): in a project the agent created, the framework files (pom.xml, config, core, utilities...) are in the
 * same list as the generated scripts - they are never removed by "Start over" or stale-file clean-up.
 */
function frameworkGuard(root, manifest) {
  const agentMade = !!(manifest['.mobile-agent/framework.json'] || manifest['pom.xml'] || fs.existsSync(path.join(root, '.mobile-agent', 'framework.json')));
  if (!agentMade) return () => false;
  const { isFrameworkFile } = require('../generator/standardFramework');
  return (rel) => isFrameworkFile(rel);
}

/** Files the agent wrote earlier that nobody has changed since (from .mobile-agent/generated.json). */
function agentOwnedFiles(root) {
  let manifest = {}; try { manifest = JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'generated.json'), 'utf8')); } catch { return new Set(); }
  const own = new Set();
  for (const [rel, hash] of Object.entries(manifest)) {
    try { if (sha(fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8')) === hash) own.add(rel); } catch { /* gone */ }
  }
  return own;
}

/**
 * Remove files the agent generated before, that the new generation no longer writes, and that nobody changed since
 * (e.g. a test class renamed). Files a person edited are kept. Returns the removed paths.
 */
function removeStaleGenerated(root, keep, isGeneratedCode) {
  const manifestPath = path.join(root, '.mobile-agent', 'generated.json');
  let manifest = {}; try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { return []; }
  const own = agentOwnedFiles(root); const removed = [];
  const keepFw = frameworkGuard(root, manifest);
  for (const rel of Object.keys(manifest)) {
    if (keep.has(rel) || !isGeneratedCode(rel) || keepFw(rel)) continue;
    if (own.has(rel)) { fs.rmSync(path.join(root, ...rel.split('/')), { force: true }); removed.push(rel); }
    if (own.has(rel) || !fs.existsSync(path.join(root, ...rel.split('/')))) delete manifest[rel];
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  return removed;
}

/** The generated LoginFlow. guard (framework v10): LoginGuard stops further logins of a run once the app refused one. */
function loginFlowJava(P, { otp = false, guard = false } = {}) {
  const L = [
    `package ${P}.flows;`, '',
    ...(guard ? [`import ${P}.core.LoginGuard;`] : []),
    `import ${P}.pages.LoginPage;`,
    ...(guard ? ['import java.util.Map;'] : []), '',
    "/** Logs in through the app's login screen. Generated by Mobile Automation Agent. */",
    'public final class LoginFlow {', '',
    '    private LoginFlow() {', '    }', '',
    '    public static void login(String user, String secret) {',
    ...(guard ? ['        LoginGuard.before();   // skips the test when the app already refused a login in this run (the account may lock)'] : []),
    '        LoginPage page = new LoginPage();',
    '        page.enterUser(user);',
    '        page.enterSecret(secret);',
    ...(otp ? ['        OtpFlow.rememberCurrent(user);'] : []),
    ...(guard ? ['        Map<String, Boolean> shown = LoginGuard.screen();'] : []),
    '        page.tapLogIn();',
    ...(guard ? ["        LoginGuard.after(shown);   // fails at once with the app's own message when it refuses the login"] : []),
    ...(otp ? ['        OtpFlow.enterIfAsked(user);'] : []),
    '    }', '}', '',
  ];
  return L.join('\n');
}

/** 0.10.30: tests with two users (send from one, check on the other): Users.switchTo("receiver"). */
function usersJava(P) {
  return `package ${P}.flows;

import ${P}.config.TestData;
import ${P}.core.AppLanguage;
import ${P}.core.DriverManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Tests with two users on one phone: Users.switchTo("receiver") resets the app (as for a new test), sets the app
 * language again and logs in as that user, with users.receiver.user and users.receiver.secret from testdata.properties
 * (the PIN as env:NAME). The test goes on as that user, for example to check that money sent by the first user arrived.
 * Generated by Mobile Automation Agent.
 */
public final class Users {

    private static final Logger LOG = LoggerFactory.getLogger(Users.class);

    private Users() {
    }

    public static void switchTo(String role) {
        LOG.info("Switching to the {} user", role);
        DriverManager.resetApp();
        AppLanguage.apply();
        LoginFlow.login(TestData.get("users." + role + ".user"), TestData.get("users." + role + ".secret"));
    }
}
`;
}

module.exports = { loginFlowJava, usersJava, userRole, loginFromClientData, javaRootFor, resetGenerated, tapElementFor, screenTarget, knownScreen, screenProof, makeNavigator, generatedFiles, agentOwnedFiles, removeStaleGenerated, BEFORE_LOGIN, behindLogin, elementFor, needsImplicitLogin, isToggle, FILL_IN, fillIn, generateScripts, findLoginElements, mergeTestData, syncTestDataKeys, writeGenerated, pascal, camel, constName, javaStr, sameScreen };
