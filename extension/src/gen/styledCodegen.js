'use strict';
/**
 * Script generation INTO an existing framework, in its own house style (chunk C26, second half).
 * The style comes from styleLearner.learnStyle(); nothing here is specific to one client.
 *
 * Safety rules (master prompt): existing classes are never modified. Known elements are reused through the
 * existing page objects/features; new elements go to NEW page-object/feature classes; tests go to NEW test classes.
 * Properties files (test-case ids, expected messages, test data) are only appended to — existing keys are never
 * changed. Expected texts and data come only from the test case; cases with gaps are DRAFT (enabled = false).
 */
const fs = require('fs');
const path = require('path');
const IDS = require('../core/ids');
const { pascal, camel, javaStr, sameScreen, FILL_IN, fillIn, elementFor, needsImplicitLogin, isToggle, makeNavigator, screenTarget, knownScreen, screenProof, tapElementFor } = require('./codegen');

const SECRET = /\b(pin|password|passcode|otp|mpin|cvv)\b/i;

function readPropsMap(file) {
  const m = new Map();
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const r = /^\s*([^#!\s][^=:]*?)\s*[=:]\s*(.*)$/.exec(line);
      if (r) m.set(r[1].replace(/\\(.)/g, '$1').trim(), r[2].trim());
    }
  } catch { /* missing */ }
  return m;
}
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const keySafe = (s) => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '');

/** XPath text literal (handles quotes). */
function xpLit(v) {
  if (!v.includes('\'')) return `'${v}'`;
  if (!v.includes('"')) return `"${v}"`;
  return `concat('${v.split('\'').join('\', "\'", \'')}')`;
}

/** Turn repository strategies into one locator annotation in the learned style. Returns lines or null. */
function annotationFor(style, strategies, pkg) {
  const usable = strategies.filter((s) => !s.broken);
  const form = style.page.annotation || 'FindBy:xpath';
  if (/^FindBy:xpath$/.test(form)) {
    const alts = [];
    const add = (x) => { if (x && !alts.includes(x)) alts.push(x); };
    for (const s of usable) {
      if (s.strategy === 'accessibilityId') style.page.xpath.accessibility.forEach((a) => add(`//*[@${a}=${xpLit(s.value)}]`));
      else if (s.strategy === 'id') style.page.xpath.id.forEach((a) => add(`//*[@${a}=${xpLit(s.value)}]`));
      else if (s.strategy === 'name') add(`//*[@name=${xpLit(s.value)}]`);
      else if (s.strategy === 'xpath') add(s.value);
    }
    return alts.length ? [`@FindBy(xpath = ${javaStr(alts.join(' | '))})`] : null;
  }
  // platform annotations, e.g. @AndroidFindBy(id = ...) + @iOSXCUITFindBy(accessibility = ...)
  const AND = { accessibilityId: 'accessibility', id: 'id', xpath: 'xpath', androidUiAutomator: 'uiAutomator', className: 'className' };
  const IOS = { accessibilityId: 'accessibility', iosPredicate: 'iOSNsPredicate', iosClassChain: 'iOSClassChain', xpath: 'xpath', name: 'id' };
  const pickFor = (plat, map) => usable.find((s) => (s.platform === plat || s.platform === 'both') && map[s.strategy]);
  const out = [];
  // an id is written as the teams write it: "buttonCancel", not "<app package>:id/buttonCancel" (UiAutomator2 adds the app's package)
  const a = pickFor('android', AND); if (a) out.push(`@AndroidFindBy(${AND[a.strategy]} = ${javaStr(IDS.display(a.strategy, a.value, pkg))})`);
  const i = pickFor('ios', IOS); if (i) out.push(`@iOSXCUITFindBy(${IOS[i.strategy]} = ${javaStr(i.value)})`);
  return out.length ? out : null;
}

/**
 * @param o.style      learned style (styleLearner)
 * @param o.root       framework folder (to read properties files)
 * @param o.scan       framework scan (existing classes and their locator fields)
 * @param o.analyses   analysed test cases
 * @param o.repo, o.resolve, o.links   as in codegen.generateScripts
 * @param o.ownFiles       project files the agent generated before and nobody changed (regenerated in place)
 * @param o.strictScreens  false for a project the agent owns (copied framework, elements from recorded flows): a match
 *                         on another screen is reported for review but does not make the case DRAFT (as in codegen)
 * @returns {{ files, appends: [{file, entries, label}], cases, unresolved, fingerprints, notes }}
 */
function generateStyled(o) {
  const S = o.style; const db = o.repo || { elements: {} }; const links = o.links || {};
  const N = S.naming; const prefix = N.prefix || '';
  // classes the agent generated before (and nobody changed) are regenerated, not treated as the team's own
  const own = o.ownFiles || new Set();
  const classes = new Map((o.scan.classes || []).filter((c) => c.type && !own.has(c.file)).map((c) => [c.type.name, c]));
  const featureOfPage = new Map();
  for (const c of classes.values()) if ((c.roles || []).includes('feature') && c.type.extends && classes.has(c.type.extends)) if (!featureOfPage.has(c.type.extends)) featureOfPage.set(c.type.extends, c.type.name);
  const pathOf = (pkg, cls) => `${S.sourceRoot}/${pkg.replace(/\./g, '/')}/${cls}.java`;
  // names are compared ignoring case: on Windows MyQrFeature.java and MyQRFeature.java are the same file
  // file names count too: a file MyQRTest.java may hold a class with another name, and still collide with MyQrTest.java
  const taken = new Set([...(o.scan.classes || [])].filter((c) => c.type).flatMap((c) => [c.type.name.toLowerCase(), path.basename(String(c.file || ''), '.java').toLowerCase()]));
  // …and every .java file already on disk in the packages the generator writes to (even an empty one, which the scan
  // cannot see) — unless the agent wrote it itself
  if (o.root) {
    for (const pkg of [S.packages.tests, S.packages.pageObjects, S.packages.features]) {
      const dir = path.join(o.root, ...String(S.sourceRoot || 'src/test/java').split('/'), ...String(pkg || '').split('.'));
      let names = []; try { names = fs.readdirSync(dir); } catch { names = []; }
      const relDir = `${S.sourceRoot || 'src/test/java'}/${String(pkg).replace(/\./g, '/')}`;
      for (const n of names) if (/\.java$/i.test(n) && !own.has(`${relDir}/${n}`)) taken.add(n.replace(/\.java$/i, '').toLowerCase());
    }
  }
  for (const c of o.scan.classes || []) {   // the agent's own classes may be regenerated
    if (c.type && own.has(c.file)) { taken.delete(c.type.name.toLowerCase()); taken.delete(path.basename(String(c.file), '.java').toLowerCase()); }
  }
  const freeName = (want) => { if (!taken.has(want.toLowerCase())) return want; const alt = want.replace(/(PageObj|PageObject|Page|Feature|Test)$/, 'Agent$1'); return alt !== want && !taken.has(alt.toLowerCase()) ? alt : `${want}Agent`; };
  const fqn = (simple) => (S.imports && S.imports[simple]) || (classes.has(simple) ? `${classes.get(simple).package}.${simple}` : null);

  const registry = S.registry ? readPropsMap(path.join(o.root, S.registry.file)) : new Map();
  const messages = S.messages ? readPropsMap(path.join(o.root, S.messages.file)) : new Map();
  const msgByValue = new Map(); for (const [k, v] of messages) if (!msgByValue.has(v)) msgByValue.set(v, k);
  const regAdd = {}; const msgAdd = {}; const dataAdd = {}; const caseOwned = [];
  const notes = [];
  // OTP after log-in (C58): the client has an OTP link and this framework has no OTP step of the agent's yet (a copy
  // has S.otp) → the agent's OtpFlow is added as a NEW class; the team's own OTP helpers (which may print the code)
  // are not used. The code is typed only when the OTP screen is recognised, and never logged.
  const otpPkg = (o.scan.classes || []).some((c) => c.package === 'utils') ? 'utils' : S.packages.features;
  const OTPF = S.otp ? { cls: S.otp.call.split('.')[0], fqn: S.otp.fqn, own: false }
    : (o.otp && o.otp.url && S.testData && S.driver ? { cls: 'OtpFlow', fqn: `${otpPkg}.OtpFlow`, own: true } : null);
  let otpUsed = false;
  const appPkg = IDS.appPackageOf(Object.values(db.elements || {}).flatMap((e) => (e.strategies || []).map((x) => x.value)));
  const nav = makeNavigator(db);   // recorded paths: how each screen is opened from Home
  const fingerprints = {};   // self-healing: the recorded description of each element the tests use, by name

  // new classes per module: page object + feature (+ test)
  const modules = new Map();
  const moduleFor = (name) => {
    const m = pascal(name || 'App');
    if (!modules.has(m)) {
      const pageCls = freeName(`${prefix}${m}${N.pageSuffix}`);
      const featCls = S.feature.extendsPage ? freeName(`${prefix}${m}${N.featureSuffix}`) : null;
      modules.set(m, { name: m, pageCls, featCls, fields: new Map(), byKey: new Map(), testCls: freeName(`${prefix}${m}${N.testSuffix}`), methods: [], holders: new Map(), names: new Set(), usedNew: false });
    }
    return modules.get(m);
  };
  const holderVar = (cls) => camel(cls.startsWith(prefix) ? cls.slice(prefix.length) : cls);

  const caseLinksAll = {}; const casesOut = []; const unresolved = [];
  let needsScreenText = false;
  const screenTextCls = freeName(`${prefix}AgentScreenText`);

  for (const a of o.analyses) {
    const mod = moduleFor(a.module);
    const reasons = [...(a.cannotAutomate ? [`cannot be automated: ${a.cannotAutomate}`] : []), ...a.questions.map((q) => q.text)];
    const required = [];   // test-data keys a person fills in later: the test skips while they are empty
    let lastName = null;   // element name of the latest step: helpers get it as the description, healing finds it by it
    let mobileExpr = null; let typedSecret = false;   // a log-in typed in this test (for the OTP step after it)
    const lines = []; const caseLinks = {};
    const note = (t) => lines.push(`// ${String(t).replace(/\n/g, ' ')}`);
    const idKey = (() => {
      const id = keySafe(a.id || a.key);
      const want = a.description || a.title || '';
      if (!registry.has(id) || registry.get(id) === want) return id;
      return keySafe(`${prefix}_${mod.name}_${a.id}`);
    })();
    regAdd[idKey] = a.description || a.title || a.id;

    /** element expression for a step target, e.g. acmeLoginFeature.getPinField() */
    const element = (target, forced = null) => {
      const linked = (links[a.key] || {})[target];
      let el = forced || (linked ? db.elements[linked] : null); let score = linked || forced ? 1 : 0;
      if (!el && o.resolve) { const b = (o.resolve(target, a.module) || [])[0]; if (b && b.score >= 0.8) { el = db.elements[b.key]; score = b.score; } }
      lastName = el ? el.name : target;
      if (el && el.fingerprint) fingerprints[el.name] = { ...el.fingerprint, repoKey: el.key };
      caseLinks[target] = el ? { elementKey: el.key, element: el.name, screen: el.screen, score, confirmed: !!linked, otherScreen: !!a.module && !sameScreen(el.screen, a.module) } : null;
      // a guess on ANOTHER screen is never used silently: the case stays DRAFT until a person confirms it
      // (an exact match on an element recorded from the app's real screens is not a guess: it is only reported)
      const recordedExact = el && score >= 0.95 && (el.strategies || []).some((s) => s.source === 'screen');
      if (el && !linked && caseLinks[target].otherScreen && o.strictScreens !== false && !recordedExact) reasons.push(`"${target}" was matched to "${el.name}" on the ${el.screen} screen — confirm or change the match`);
      // 1) reuse an element that already exists in the framework (through its feature/page object getter)
      if (el && el.field) {
        const [cls, field] = el.field.split('.');
        const c = classes.get(cls);
        const loc = c && (c.locators || []).find((l) => l.field === field);
        if (loc && (c.lombokGetter || loc.getter)) {
          const holder = featureOfPage.get(cls) || cls;
          const v = holderVar(holder); mod.holders.set(holder, v);
          return `${v}.get${cap(field)}()`;
        }
      }
      // 2) a new field in this module's new page object
      mod.usedNew = true;
      if (el && mod.byKey.has(el.key)) return mod.byKey.get(el.key);
      let fname = camel(el ? el.name : target); let i = 2;
      while (mod.fields.has(fname) && (mod.fields.get(fname).el || {}).key !== (el || {}).key) fname = `${camel(el ? el.name : target)}${i++}`;
      const ann = el ? annotationFor(S, el.strategies || [], appPkg) : null;
      if (!ann) { reasons.push(`no locator yet for "${target}"`); unresolved.push({ caseKey: a.key, target, screen: a.module || 'App' }); }
      if (!mod.fields.has(fname)) mod.fields.set(fname, { el, name: el ? el.name : target, ann });
      const holder = mod.featCls || mod.pageCls; const v = holderVar(holder); mod.holders.set(holder, v);
      const expr = `${v}.get${cap(fname)}()`;
      if (el) mod.byKey.set(el.key, expr);
      return expr;
    };
    const H = S.helpers;
    const call = (h, args) => `${h.name}(${args.join(', ')})`;
    // screen the test is on: 'HOME' right after login, null when not known (then nothing is added)
    let here = null;
    /** Before a step: when its element is on a screen not open yet, add the recorded taps that open it from Home. */
    const goTo = (target, chosen) => {
      if (!here || !target) return;
      const el = chosen || elementFor(a, target, links, o.resolve, db);
      if (!el) { here = null; return; }
      if (here === 'HOME') {
        if (nav.isHome(el.screen)) return;
        if (!openScreen(el.screen)) here = null;
      } else if (!sameScreen(here, el.screen)) here = null;
    };
    /** From Home, tap the recorded way into a screen. False when no complete recorded path exists. */
    function openScreen(screen) {
      const p = nav.pathTo(screen);
      if (!p || !H.tap) return false;
      p.forEach((pe, i) => {
        const ex = element(pe.name, pe);
        const why = p.length > 1 ? `to the ${screen} screen, tap ${i + 1} of ${p.length}` : `opens the ${screen} screen`;
        lines.push(`${call(H.tap, H.tap.params.length === 2 ? [ex, javaStr(pe.name)] : [ex])};   // ${why} (added by the agent, as recorded)`);
      });
      here = screen;
      return true;
    }
    /** "Navigate to the X screen": handled as a screen, not as an element called X. True when handled. */
    const screenStep = (s) => {
      // "the X screen", or "Navigate to / Go to / Open X" where X is a recorded screen
      const scr = screenTarget(s.target) || (/^\s*(navigate|go|move|open)\b/i.test(s.text || '') ? s.target : null);
      const known = scr && knownScreen(scr, db);
      if (!known) return false;
      if (here && sameScreen(here, known)) { note(`${s.text} — already on the ${known} screen.`); return true; }
      if (!here && /^(main\s+)?log ?in$/i.test(known)) { note(`${s.text} — the app starts on the ${known} screen.`); here = known; return true; }
      if (here === 'HOME') return openScreen(known);
      return false;
    };
    /** After a tap: the screen it opens, when recorded. */
    const tapped = (target, chosen) => {
      const el = chosen || elementFor(a, target, links, o.resolve, db);
      const to = el && nav.opens(el);
      here = to || (el && /^home\b/i.test(el.name) ? 'HOME' : (here && el && sameScreen(here, el.screen) && !nav.isHome(el.screen) ? here : null));
    };
    const visible = (el, t) => (H.visible ? call(H.visible, H.visible.params.length === 2 ? [el, t || H.visible.timeout || '10'] : [el]) : null);
    let checkNo = 0;
    const expectedRef = (value) => {
      if (S.messages) {
        let k = msgByValue.get(value);
        if (!k) { checkNo++; k = `${idKey}_Expected${checkNo}`; msgAdd[k] = value; msgByValue.set(value, k); }
        return `${S.messages.reader}(${javaStr(k)})`;
      }
      checkNo++; const k = `${idKey}_expected${checkNo}`; dataAdd[k] = value;
      return S.testData ? `${S.testData.reader}(${javaStr(k)})` : null;
    };
    const boolAssert = (bool, text) => {
      if (!S.assertions.bool) { reasons.push('no assertion style learned for visibility checks'); note(`CHECK NOT AUTOMATED YET: "${text}"`); return; }
      // the same check twice (e.g. a "Check the field" step and the expected result) is written once
      const stmt = `${S.assertions.bool.replace('{BOOL}', bool)};`;
      const at = lines.findIndex((l) => l.startsWith(`${stmt}   //`));
      if (at >= 0) { lines.splice(at + 1, 0, `// also: ${text}`); return; }
      lines.push(`${stmt}   // ${text}`);
    };

    const allSteps = [...a.preconditions, ...a.steps];
    if (needsImplicitLogin(a, links, o.resolve, db)) {
      // every test starts on a fresh app: a case that begins behind the login logs in first
      allSteps.unshift({ action: 'login', text: 'Log in first (added by the agent: the first step is on a screen behind login).' });
    }
    for (const s of allSteps) {
      if (s.action === 'launch') { note(`${s.text} — the app is started by ${S.test.baseClass} before each test.`); continue; }
      if (s.action === 'note') { note(`Precondition: ${s.text}`); continue; }
      if (s.action === 'login') {
        if (S.login) {
          // a login block (if (!afterLogin) { login(...) } else { ReloginWithPin(...) }) is written line by line
          const ll = S.login.statement.replace(/;\s*$/, '').split('\n');
          if (ll.length > 1) { lines.push(`// ${s.text} (the login your tests use — change it in the style settings if this case needs another user)`); ll.forEach((x, k) => lines.push(k === ll.length - 1 && !/[;}]\s*$/.test(x) ? `${x};` : x)); }
          else lines.push(`${ll[0]};   // ${s.text} (login call used by your tests — change it in the style settings if this case needs another user)`);
          here = 'HOME'; }
        else { reasons.push('no login call learned from your framework'); note(`NOT AUTOMATED YET: ${s.text}`); }
        continue;
      }
      if (s.action === 'none') { note(`No action needed: ${s.text}`); continue; }
      if (s.action === 'unknown') { note(`NOT AUTOMATED YET: "${s.text}" — answer the question in the agent to generate this step.`); continue; }
      if (s.action === 'verifyOutcome') { note(`CHECK NOT AUTOMATED YET: "${s.text}"`); continue; }
      if (s.action && s.action.startsWith('verify')) { emitCheck(s); continue; }
      if (s.action === 'enterKey') {
        if (S.driver) lines.push(`${S.driver.owner}.${S.driver.field}.switchTo().activeElement().sendKeys(org.openqa.selenium.Keys.ENTER);   // ${s.text}`);
        else { reasons.push('no driver field found for "press Enter"'); note(`NOT AUTOMATED YET: ${s.text}`); }
        continue;
      }
      if (s.action === 'back') {
        if (S.driver) lines.push(`${S.driver.owner}.${S.driver.field}.navigate().back();   // ${s.text}`);
        else { reasons.push('no driver field found for "go back"'); note(`NOT AUTOMATED YET: ${s.text}`); }
        continue;
      }
      if (s.action === 'swipe' || s.action === 'scrollTo') {
        const SC = H.scroll;
        // the framework's scroll() moves the content up (finger moves up) = "swipe up" / "scroll down"
        if (SC && s.action === 'swipe' && s.value === 'up') {
          if (SC.init) lines.push(`${SC.init}   // screen size for scrolling`);
          lines.push(`${SC.cls}.${SC.name}();   // ${s.text}`);
          continue;
        }
        if (SC && s.action === 'scrollTo' && H.visible) {
          goTo(s.target);
          const el = element(s.target);
          if (SC.init) lines.push(`${SC.init}   // screen size for scrolling`);
          lines.push(`for (int i = 0; i < 8 && !${visible(el, '2')}; i++) {`, `    ${SC.cls}.${SC.name}();   // ${s.text}`, '}');
          continue;
        }
        reasons.push(`"${s.text}": this kind of scrolling/swiping is not mapped to your framework's helpers yet`); note(`NOT AUTOMATED YET: ${s.text}`); continue;
      }
      if (s.action === 'tap' && screenStep(s)) continue;
      const chosen = s.action === 'tap' ? tapElementFor(a, s.target, links, o.resolve, db) : null;
      goTo(s.target, chosen);
      const el = element(s.target, chosen);
      switch (s.action) {
        case 'tap':
          if (!H.tap) { reasons.push('no tap helper learned'); note(`NOT AUTOMATED YET: ${s.text}`); break; }
          {
            // the log-in button after a mobile number and PIN: the app may ask for a one-time code next
            const login = OTPF && mobileExpr && typedSecret && /^(log ?in|sign ?in|next|continue|submit|proceed)$/i.test(String(s.target || '').trim());
            if (login) lines.push(`${OTPF.cls}.rememberCurrent(${mobileExpr});   // the code the OTP link gives now (a new one is expected after log-in)`);
            lines.push(`${call(H.tap, H.tap.params.length === 2 ? [el, javaStr(lastName || s.target)] : [el])};   // ${s.text}`); tapped(s.target, chosen);
            if (login) { lines.push(`${OTPF.cls}.enterIfAsked(${mobileExpr});   // only when the OTP screen is shown; the code is never logged`); otpUsed = true; typedSecret = false; }
          }
          break;
        case 'type': {
          if (!H.type) { reasons.push('no type helper learned'); note(`NOT AUTOMATED YET: ${s.text}`); break; }
          if (/\botp\b|one[- ]time/i.test(s.target || '') && S.otp) { lines.push(`${S.otp.call};   // ${s.text} (only when the OTP screen is shown)`); break; }
          if (SECRET.test(s.target || '') && /^env:[A-Za-z_]\w*$/.test(String(s.value || '')) && S.testData) {
            const key = keySafe(`${idKey}_${s.dataKey || camel(s.target)}`);
            dataAdd[key] = s.value;   // an env: reference, never the secret itself
            const val = `${S.testData.reader}(${javaStr(key)})`;
            lines.push(`${call(H.type, H.type.params.length === 3 ? [el, val, javaStr(lastName || s.target)] : [el, val])};   // ${s.text}`);
            typedSecret = true;
            break;
          }
          if (SECRET.test(s.target || '') && s.plainSecret && S.testData) {
            // 0.10.26: the PIN typed on the test case itself: it goes to the test-data file, never into the code
            const key = keySafe(`${idKey}_${s.dataKey || camel(s.target)}`);
            dataAdd[key] = s.value; caseOwned.push(key);
            const val = `${S.testData.reader}(${javaStr(key)})`;
            lines.push(`${call(H.type, H.type.params.length === 3 ? [el, val, javaStr(lastName || s.target)] : [el, val])};   // ${s.text}`);
            typedSecret = true;
            break;
          }
          if (SECRET.test(s.target || '')) {
            reasons.push(`"${s.target}" is a secret — take it from your framework's own data source (for example the login/credentials data), not from the test case`);
            note(`NOT AUTOMATED YET: ${s.text} (secret value)`); break;
          }
          const key = keySafe(`${idKey}_${s.dataKey || camel(s.target)}`);
          if (s.value === null || s.value === undefined) { reasons.push(`no value for "${s.target}"`); dataAdd[key] = dataAdd[key] || null; } else if (s.value === FILL_IN) { dataAdd[key] = fillIn(`${s.target} (${a.id})`); required.push(key); } else { dataAdd[key] = s.value; if (/^this test case's /.test(s.valueFrom || '')) caseOwned.push(key); }
          if (!S.testData) { reasons.push('no test-data reader learned'); note(`NOT AUTOMATED YET: ${s.text}`); break; }
          const val = `${S.testData.reader}(${javaStr(key)})`;
          lines.push(`${call(H.type, H.type.params.length === 3 ? [el, val, javaStr(lastName || s.target)] : [el, val])};   // ${s.text}`);
          if (/mobile|msisdn|phone|user ?name|login ?id|account ?id/i.test(s.target || '')) mobileExpr = val;
          break;
        }
        case 'clear': lines.push(`${el}.clear();   // ${s.text}`); break;
        case 'waitFor': if (H.visible) lines.push(`${visible(el, '30')};   // ${s.text}`); else note(`Step not generated: ${s.text}`); break;
        case 'check':
          if (!isToggle(elementFor(a, s.target, links, o.resolve, db), s.target)) { emitCheck({ action: 'verifyVisible', target: s.target, text: s.text }); break; }
          lines.push(`if (Boolean.parseBoolean(${el}.getAttribute("checked")) != ${s.value === 'on'}) {`);
          lines.push(`    ${H.tap ? call(H.tap, H.tap.params.length === 2 ? [el, javaStr(s.target)] : [el]) : `${el}.click()`};   // ${s.text}`);
          lines.push('}'); break;
        default: note(`Step not generated: ${s.text}`);
      }
    }
    function emitCheck(c) {
      if (c.action === 'verifyOutcome') { note(`CHECK NOT AUTOMATED YET: "${c.text}" — answer the question in the agent.`); return; }
      if (c.action === 'verifyText') {
        const ref = expectedRef(c.value);
        if (!ref) { reasons.push('nowhere to keep expected texts'); note(`CHECK NOT AUTOMATED YET: "${c.text}"`); return; }
        if (!S.driver) { reasons.push('no driver field found for text checks'); note(`CHECK NOT AUTOMATED YET: "${c.text}"`); return; }
        needsScreenText = true;
        boolAssert(`${screenTextCls}.isTextShown(${ref})`, c.text); return;
      }
      // "the X screen is displayed": proved by an element ON that screen (its title when recorded), never another screen's
      const scr = c.action === 'verifyScreen' ? (screenTarget(c.target) || c.target) : c.action === 'verifyVisible' && screenTarget(c.target);
      const known = scr && knownScreen(scr, db);   // not a recorded screen: matched as an element below (e.g. a dialog)
      if (known) {
        const proof = screenProof(known, c.target, db, o.resolve);
        if (!proof) { reasons.push(`Which element shows that the "${scr}" screen is open? None is recorded on that screen yet.`); note(`CHECK NOT AUTOMATED YET: "${c.text}"`); return; }
        if (H.visible) { boolAssert(visible(element(c.target, proof)), c.text); return; }
      }
      goTo(c.target);
      const el = element(c.target);
      if (c.action === 'verifyVisible' || c.action === 'verifyScreen') {
        if (!H.visible) { reasons.push('no is-visible helper learned'); note(`CHECK NOT AUTOMATED YET: "${c.text}"`); return; }
        boolAssert(visible(el), c.text);
      } else if (c.action === 'verifyGone') {
        boolAssert(`!${visible(el, '3')}`, c.text);
      } else if (c.action === 'verifyEnabled') {
        boolAssert(`${c.value === false ? '!' : ''}${el}.isEnabled()`, c.text);
      } else note(`CHECK NOT AUTOMATED YET: "${c.text}"`);
    }
    a.checks.forEach(emitCheck);
    if (!a.checks.length) note('NO CHECK: the test case has no expected result yet.');

    const uniqueReasons = [...new Set(reasons)];
    const draft = uniqueReasons.length > 0;
    let method = String(a.title || a.id).replace(/^\s*to\s+(?=verify|check|validate|ensure)/i, '');
    method = S.test.methodCase === 'pascal' ? pascal(method) : camel(method);
    if (method.length > 60) method = method.slice(0, 60);
    if (!/^[A-Za-z]/.test(method)) method = `Case${method}`;
    let m2 = method; let i = 2; while (mod.names.has(m2)) m2 = `${method}${i++}`; mod.names.add(m2);
    // the group comes from the sheet (Priority or Type, e.g. "Smoke" -> the team's "SMOKE"), else the team's default
    const sheetGroup = (v) => (S.test.groups || []).find((g) => g.toLowerCase() === String(v || '').trim().toLowerCase());
    const group = sheetGroup(a.priority) || sheetGroup(a.type) || S.test.defaultGroup;
    const attrs = [draft && 'enabled = false', S.test.priority && `priority = ${mod.methods.length + 1}`, group && `groups = {${javaStr(group)}}`].filter(Boolean).join(', ');
    const idLit = javaStr(idKey);
    const start = S.test.caseStart ? `${S.test.caseStart.replace('"{ID}"', idLit)};` : null;
    const body = [];
    if (required.length && S.testData) {
      body.push(`for (String key : new String[] {${[...new Set(required)].map(javaStr).join(', ')}}) {`);
      body.push(`    if (${S.testData.reader}(key) == null || ${S.testData.reader}(key).trim().isEmpty()) {`);
      body.push(`        throw new SkipException("Fill in " + key + " in ${S.testData.file.split('/').pop()}");`);
      body.push('    }', '}');
    }
    if (S.test.guardFlag) {
      body.push(`if (!${S.test.guardFlag}) {`);
      if (start) body.push(`    ${start}`);
      lines.forEach((l) => body.push(`    ${l}`));
      body.push('} else {');
      (S.test.elseBranch || '').split(';\n').filter(Boolean).forEach((st) => body.push(`    ${st.replace(/"\{ID\}"/g, idLit).replace(/;?\s*$/, ';')}`));
      body.push('}');
    } else {
      if (start) body.push(start);
      body.push(...lines);
    }
    mod.methods.push([
      '    /**',
      `     * ${a.id} - ${String(a.title || a.description || '').replace(/\*\//g, '* /')}`,
      ...(draft ? ['     * DRAFT (will not run until resolved):', ...uniqueReasons.map((r) => `     *  - ${r.replace(/\*\//g, '* /')}`)] : []),
      '     */',
      `    @Test(${attrs})`,
      `    public void ${m2}() {`,
      ...body.map((l) => `        ${l}`),
      '    }',
    ].join('\n'));
    caseLinksAll[a.key] = caseLinks;
    casesOut.push({ key: a.key, id: a.id, draft, reasons: uniqueReasons, testClass: `${S.packages.tests}.${mod.testCls}`, method: m2, links: caseLinks, idKey });
  }

  // ---------------------------------------------------------------- files
  const files = [];
  const ctor = (cls) => (S.page.constructorBody ? `\n    public ${cls}() {\n        ${S.page.constructorBody}\n    }\n` : '');
  const importsFor = (code, extra = []) => {
    const out = new Set(extra);
    const known = { FindBy: 'org.openqa.selenium.support.FindBy', AndroidFindBy: 'io.appium.java_client.pagefactory.AndroidFindBy', iOSXCUITFindBy: 'io.appium.java_client.pagefactory.iOSXCUITFindBy', WebElement: 'org.openqa.selenium.WebElement', Getter: 'lombok.Getter', Test: 'org.testng.annotations.Test', By: 'org.openqa.selenium.By' };
    const names = new Set((code.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').match(/\b[A-Z][A-Za-z0-9_]*\b/g)) || []);
    for (const n of names) {
      if (['String', 'Boolean', 'Override', 'Integer', 'Long', 'Object', 'System', 'Math'].includes(n)) continue;
      const f = known[n] || fqn(n);
      if (f && f.includes('.')) out.add(f);
    }
    return [...out].filter((x) => !x.startsWith('java.lang.')).sort().map((x) => `import ${x};`).join('\n');
  };
  const sameDirClasses = (pkg) => new Set([...classes.values()].filter((c) => c.package === pkg).map((c) => c.type.name));

  for (const mod of modules.values()) {
    if (mod.usedNew) {
      const fields = [...mod.fields.entries()].map(([fname, f]) => {
        const doc = `    /** "${f.name}"${f.ann ? '' : ' — NO LOCATOR YET: capture this screen or add a locator in the agent. Tests using it are DRAFT.'} */`;
        const g = S.page.getter === 'field' ? ['    @Getter'] : [];
        return [doc, ...g, ...(f.ann || []).map((x) => `    ${x}`), `    ${S.page.fieldModifiers} ${S.page.fieldType} ${fname};`].join('\n');
      });
      const getters = S.page.getter === 'none' ? [...mod.fields.keys()].map((fname) => `    public ${S.page.fieldType} get${cap(fname)}() {\n        return ${fname};\n    }`) : [];
      const code = `${S.page.getter === 'class' ? '@Getter\n' : ''}public class ${mod.pageCls} extends ${S.page.baseClass} {
${ctor(mod.pageCls)}
${fields.join('\n\n')}
${getters.length ? `\n${getters.join('\n\n')}\n` : ''}}
`;
      const head = `package ${S.packages.pageObjects};\n\n${importsFor(code + S.page.constructorBody, [fqn(S.page.baseClass)].filter(Boolean))}\n\n/** "${mod.name}" screen elements. Generated by Mobile Automation Agent in this project's style. */\n`;
      files.push({ path: pathOf(S.packages.pageObjects, mod.pageCls), content: head + code });
      if (mod.featCls) {
        const fcode = `public class ${mod.featCls} extends ${mod.pageCls} {\n    // Elements come from ${mod.pageCls}; steps are written in the test methods, as in this project's other features.\n}\n`;
        const imp = S.packages.features !== S.packages.pageObjects ? `import ${S.packages.pageObjects}.${mod.pageCls};\n\n` : '';
        files.push({ path: pathOf(S.packages.features, mod.featCls), content: `package ${S.packages.features};\n\n${imp}/** "${mod.name}" feature. Generated by Mobile Automation Agent. */\n${fcode}` });
      }
    }
    if (!mod.methods.length) continue;
    const holderFields = [...mod.holders.entries()].map(([cls, v]) => `    ${cls} ${v} = new ${cls}();`);
    const all = mod.methods.join('\n\n');
    const code = `public class ${mod.testCls} extends ${S.test.baseClass} {

${holderFields.join('\n')}

${all}
}
`;
    const extra = [];
    for (const cls of mod.holders.keys()) {
      if (cls === mod.featCls) extra.push(`${S.packages.features}.${cls}`);
      else if (cls === mod.pageCls) extra.push(`${S.packages.pageObjects}.${cls}`);
      else if (fqn(cls)) extra.push(fqn(cls));
    }
    if (/\bTest\(/.test(code)) extra.push('org.testng.annotations.Test');
    if (/\bSkipException\b/.test(code)) extra.push('org.testng.SkipException');
    if (S.otp && code.includes(S.otp.call.split('(')[0])) extra.push(S.otp.fqn);
    if (OTPF && new RegExp(`\\b${OTPF.cls}\\.`).test(code)) extra.push(OTPF.fqn);
    if (S.helpers.scroll && code.includes(`${S.helpers.scroll.cls}.`)) extra.push(S.helpers.scroll.fqn);
    if (needsScreenText && code.includes(screenTextCls)) extra.push(`${S.packages.features}.${screenTextCls}`);
    const statics = new Set();
    for (const h of Object.values(S.helpers)) if (h && code.includes(`${h.name}(`)) statics.add(`import static ${h.fqn}.*;`);
    if (S.login && S.login.staticImport && code.includes(`${S.login.callee || S.login.statement.split('(')[0]}(`)) statics.add(`import static ${S.login.staticImport};`);
    const sameDir = sameDirClasses(S.packages.tests); sameDir.add(mod.testCls);   // never import the class itself
    // classes of the test package itself need no import
    const imps = importsFor(code.replace(new RegExp(`\\b(${[...sameDir].join('|') || '$^'})\\b`, 'g'), ''), extra)
      .split('\n').filter((l) => !new RegExp(`^import ${S.packages.tests.replace(/\./g, '\\.')}\\.\\w+;$`).test(l)).join('\n');
    files.push({ path: pathOf(S.packages.tests, mod.testCls), content: `package ${S.packages.tests};\n\n${imps}\n${statics.size ? `\n${[...statics].sort().join('\n')}\n` : ''}\n/** "${mod.name}" test cases. Generated by Mobile Automation Agent in this project's style — descriptions copied exactly from the test-case file. */\n${code}` });
  }

  if (needsScreenText && S.driver) {
    files.push({ path: pathOf(S.packages.features, screenTextCls), content: `package ${S.packages.features};

import ${S.driver.ownerFqn};
import org.openqa.selenium.By;

/** Checks that a text (message, title...) is visible anywhere on the screen. Generated by Mobile Automation Agent. */
public final class ${screenTextCls} {

    private ${screenTextCls}() {
    }

    public static boolean isTextShown(String text) {
        String q = !text.contains("'") ? "'" + text + "'" : "concat('" + text.replace("'", "', \\"'\\", '") + "')";
        String xpath = "//*[contains(@text," + q + ") or contains(@content-desc," + q + ") or contains(@name," + q + ") or contains(@label," + q + ")]";
        return !${S.driver.owner}.${S.driver.field}.findElements(By.xpath(xpath)).isEmpty();
    }
}
` });
  }

  // suite with the generated test classes (a new file; existing suites are not touched)
  const testClasses = [...modules.values()].filter((m) => m.methods.length).map((m) => `${S.packages.tests}.${m.testCls}`);
  if (testClasses.length) {
    files.push({ path: `${S.suiteDir}/AGENT.Generated.xml`, content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE suite SYSTEM "http://testng.org/testng-1.0.dtd">
<!-- Generated by Mobile Automation Agent: the test classes it wrote. Existing suites are not changed. -->
<suite name="Agent generated tests" verbose="2" parallel="none">
    <test name="Agent generated tests">
        <classes>
${testClasses.map((c) => `            <class name="${c}"/>`).join('\n')}
        </classes>
    </test>
</suite>
` });
  }

  if (otpUsed && OTPF.own) {
    const { otpFlowJava } = require('./otpFlowJava');
    files.push({ path: pathOf(otpPkg, 'OtpFlow'), content: otpFlowJava('', { pkg: otpPkg, imports: [fqn('TestData') || 'propertyManagement.TestData', S.driver.ownerFqn].filter((x, i, a) => x && a.indexOf(x) === i && !x.startsWith(`${otpPkg}.`)),
      data: S.testData.reader, driver: `${S.driver.owner}.${S.driver.field}` }) });
    // where the code comes from: the test environment's OTP link (an address, no key or password)
    dataAdd['login.otpUrl'] = o.otp.url; dataAdd['login.otpField'] = o.otp.field || 'otp';
    notes.push(`OTP after log-in: tests that log in with a mobile number and PIN call ${OTPF.cls}.enterIfAsked(...) after the log-in tap — it types the code from the OTP link only when the OTP screen is shown, and never logs it (new class ${OTPF.fqn}; the team's own OTP helpers are not used).`);
  }
  const appends = [];
  if (S.registry && Object.keys(regAdd).length) appends.push({ file: S.registry.file, entries: regAdd, label: 'Test-case ids and descriptions' });
  if (S.messages && Object.keys(msgAdd).length) {
    appends.push({ file: S.messages.file, entries: msgAdd, label: 'Expected texts (copied from the test cases)' });
    if (S.messages.otherLanguages.length) notes.push(`New expected texts were added to ${S.messages.file} only. Translate them in ${S.messages.otherLanguages.join(', ')} before running in another language.`);
  }
  if (Object.keys(dataAdd).length) {
    if (S.testData) appends.push({ file: S.testData.file, entries: dataAdd, overwrite: caseOwned, label: 'Test data (copied from the test cases)' });
    else notes.push('No test-data file was found in this framework; values stay in the test-case file.');
  }
  if (S.login) notes.push(`Login steps use your framework's own call: ${S.login.statement}`);
  // framework rules (spec §14 step 9): register in the segment's suite — the team's suites are not edited by the agent
  if (testClasses.length) {
    const suites = (o.scan.suites || []).map((x) => String(x.file || '').replace(/\\/g, '/')).filter((f) => f && !/AGENT\.Generated\.xml$/.test(f));
    notes.push(`Suite registration: the ${testClasses.length} generated test class(es) are listed in ${S.suiteDir}/AGENT.Generated.xml (run it on its own). Your own suites are not changed — to run them with the rest, add those <class> lines to the suite of this segment${suites.length ? ` (found: ${suites.slice(0, 4).join(', ')})` : ''}.`);
  }
  // modules the team already has: the generated tests are in separate classes, existing team classes are never edited
  const parallel = [...modules.values()].filter((m) => m.methods.length && /Agent(Test|PageObj|PageObject|Page|Feature)?$/.test(m.testCls)).map((m) => m.testCls);
  if (parallel.length) notes.push(`Existing team classes kept unchanged; the generated tests for those modules are in: ${parallel.join(', ')}. Merging them into the team's classes is the team's decision.`);
  if (S.healing) notes.push('Self-healing: when an element is not found, the framework\'s tap/type helpers ask the agent\'s healer, using the recorded descriptions in src/test/resources/healing/fingerprints.json.');
  else notes.push('Self-healing while tests run is built into frameworks created by the agent. In this framework, failed locators are fixed through the Locator repository instead.');
  return { files, appends, cases: casesOut, unresolved, fingerprints: S.healing ? fingerprints : {}, notes };
}

module.exports = { generateStyled, annotationFor, readPropsMap };
