'use strict';
/**
 * Running tests (chunks C29, C30): works for frameworks created by the agent AND existing team ones.
 * - Run options are discovered from the project itself: suite files, how the pom picks a suite (${suite},
 *   ${testSuiteXml}...), and the -D settings the code reads (System.getProperty("env") ...).
 * - Maven runs as a child process; output is streamed, kept in a log, and the run can be stopped.
 * - Results come from TestNG's own testng-results.xml (+ surefire), and artifacts (Extent/Allure reports,
 *   screenshots, healing records) created during the run are listed.
 * Nothing in the project is changed by running.
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { commandFor } = require('../env/doctor');

const SENSITIVE = /(pay|payment|transfer|withdraw|deposit|delete|remove|top-?up|recharge|purchase|buy|sendmoney|send_money|cash|loan|placement|lock)/i;
const IGNORE_PROPS = /^(user\.|java\.|os\.|file\.|line\.|path\.|sun\.|jdk\.|http\.|https\.|socksProxy|javax\.|awt\.|log4j|surefire\.|maven\.|webdriver\.|wdm\.)/;

function walk(dir, filter, out = [], depth = 0) {
  if (depth > 12) return out;
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (/^(\.git|node_modules|target|build|\.idea|\.gradle|out|bin)$/.test(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, filter, out, depth + 1); else if (filter(p)) out.push(p);
  }
  return out;
}
const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');

/**
 * What can be chosen before a run.
 * @returns {{ suites: [{file, classes}], suiteProp: {name, base}|null, props: [{name, default, hint}], generated }}
 */
function discoverRunOptions(root, scan, { generated = false } = {}) {
  const xmls = walk(root, (p) => p.endsWith('.xml') && !/pom\.xml$/i.test(p));
  const suites = [];
  for (const f of xmls) {
    let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (!/<suite\b/i.test(t)) continue;
    const live = t.replace(/<!--[\s\S]*?-->/g, '');
    const classes = [...live.matchAll(/<class\s+name="([^"]+)"/g)].map((m) => m[1])
      .concat([...live.matchAll(/<package\s+name="([^"]+)"/g)].map((m) => `${m[1].replace(/\.\*$/, '')}.* (all tests in this package)`));
    suites.push({ file: rel(root, f), classes, name: (/<suite[^>]*\bname="([^"]*)"/.exec(t) || [])[1] || path.basename(f), modules: suiteModules(t), suiteOfSuites: /<suite-files\b/i.test(live) });
  }
  // how the pom chooses the suite file: <suiteXmlFile>./src/test/resources/testngXml/${testSuiteXml}</suiteXmlFile>
  // (read from the pom itself when the saved scan does not say — e.g. agent-created projects)
  let suiteProp = null;
  let inBuild = (scan && scan.build && scan.build.suitesInBuild) || [];
  if (!inBuild.length) {
    try { inBuild = [...fs.readFileSync(path.join(root, 'pom.xml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '').matchAll(/<suiteXmlFile>\s*([^<]+?)\s*<\/suiteXmlFile>/g)].map((m) => m[1]); } catch { /* no pom */ }
  }
  for (const s of inBuild) {
    const m = /^(?:\$\{(?:basedir|project\.basedir)\}\/)?(.*?)\$\{([\w.-]+)\}(.*)$/.exec(s);
    if (m) { suiteProp = { name: m[2], base: m[1].replace(/^\.\//, ''), suffix: m[3] }; break; }
  }
  // D83: the pom names its suite file(s) directly — a suite given on the command line is then ignored by Maven
  const suiteFixed = !suiteProp && inBuild.length > 0;
  // -D settings the project reads (System.getProperty("name", "default"))
  const props = new Map();
  for (const f of walk(path.join(root, 'src'), (p) => p.endsWith('.java'))) {
    let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const m of t.matchAll(/System\.getProperty\(\s*"([\w.-]+)"\s*(?:,\s*("(?:[^"\\]|\\.)*"|[^)]*))?\)/g)) {
      const name = m[1]; if (IGNORE_PROPS.test(name) || (suiteProp && name === suiteProp.name)) continue;
      const def = m[2] && /^"/.test(m[2]) ? m[2].slice(1, -1) : '';
      const p = props.get(name) || { name, default: '', uses: 0 }; p.uses++; if (def && !p.default) p.default = def; props.set(name, p);
    }
  }
  if (generated) {
    // agent-created frameworks read any setting through Config.get(), so the useful ones are listed here
    for (const [name, hint] of [['env', 'environment (config/<env>.properties)'], ['platform', 'android or ios'], ['android.udid', 'which connected Android device'], ['ios.udid', 'which iOS device'], ['appium.url', 'Appium server address']]) {
      if (!props.has(name)) props.set(name, { name, default: '', uses: 0, hint });
      else props.get(name).hint = hint;
    }
    // framework v9: the languages whose switching steps are stored in config/*.properties (language.option.<name>)
    const langs = new Set();
    for (const f of walk(path.join(root, 'src', 'test', 'resources', 'config'), (p) => /\.properties$/.test(p))) {
      let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
      for (const m of t.matchAll(/^\s*language\.option\.((?:\\.|[^=:\s\\])+)\s*[=:]/gm)) langs.add(m[1].replace(/\\(.)/g, '$1'));
    }
    if (langs.size) {
      props.set('app.language', { name: 'app.language', default: '', uses: 99, options: [...langs], label: 'App language', emptyLabel: 'As the app opens',
        all: langs.size >= 2 ? 'All languages, one run after another' : undefined,
        hint: 'the app\'s language for this run: the app is switched on its first screen before every test (empty: as the app opens)' });
    }
    // framework v10: tests of different classes on several cloud phones at the same time (each its own session)
    let gv = 0; try { gv = Number(JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'framework.json'), 'utf8')).generatorVersion) || 0; } catch { /* not agent-made */ }
    if (gv >= 10) {
      props.set('maa.phones', { name: 'maa.phones', default: '', uses: 98, options: ['2', '3'], label: 'Phones at once', emptyLabel: '1 (tests one after another)',
        hint: 'cloud runs: test classes run side by side, each on its own cloud phone (your plan must allow that many sessions at once). A run on this computer uses 1.' });
    }
  }
  return { suites: suites.sort((a, b) => a.file.localeCompare(b.file)), suiteProp, suiteFixed, props: [...props.values()].sort((a, b) => b.uses - a.uses).slice(0, 25), generated };
}

const TEST_TAG = /<test(?=[\s>])([^>]*)>([\s\S]*?)<\/test>/g;
const attrOf = (attrs, name) => (new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(attrs) || [])[1];

/** D83: the modules of a TestNG suite (its <test> blocks) with the classes in each. */
function suiteModules(xml) {
  const live = String(xml).replace(/<!--[\s\S]*?-->/g, '');
  return [...live.matchAll(TEST_TAG)].map((m) => ({
    name: attrOf(m[1], 'name') || '', enabled: attrOf(m[1], 'enabled') !== 'false',
    classes: [...m[2].matchAll(/<class\s+name="([^"]+)"/g)].map((x) => x[1])
      .concat([...m[2].matchAll(/<package\s+name="([^"]+)"/g)].map((x) => `${x[1].replace(/\.\*$/, '')}.* (all tests in this package)`)),
  }));
}

/** D83: a copy of a suite with only the chosen modules; everything else (parameters, listeners) is kept. */
function filterSuite(xml, keepNames) {
  const keep = new Set(keepNames);
  return String(xml).replace(/<!--[\s\S]*?-->/g, '')
    .replace(/[ \t]*<test(?=[\s>])([^>]*)>[\s\S]*?<\/test>[ \t]*\r?\n?/g, (all, attrs) => (keep.has(attrOf(attrs, 'name') || '') ? all : ''));
}

/** D83: every @Test method in the project's code, by class: [{ cls, file, methods: [{ name, description, enabled }] }]. */
function discoverTests(root) {
  const out = [];
  for (const f of walk(path.join(root, 'src'), (p) => p.endsWith('.java'))) {
    let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (!/@Test\b/.test(t)) continue;
    const code = t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"\\])\/\/.*$/gm, '$1');
    if (/\babstract\s+class\b/.test(code)) continue;
    const pkg = (/^\s*package\s+([\w.]+)\s*;/m.exec(code) || [])[1] || '';
    const cls = (/\bclass\s+(\w+)/.exec(code) || [])[1]; if (!cls) continue;
    // why a generated test is a DRAFT: the "- …" lines of the Javadoc right above it
    const why = {};
    for (const j of t.matchAll(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*@Test\b[^]*?\bvoid\s+(\w+)\s*\(/g)) {
      if (!/\bDRAFT\b/.test(j[1])) continue;
      why[j[2]] = j[1].split(/\r?\n/).map((l) => /^\s*\*\s*-\s+(.+?)\s*$/.exec(l)).filter(Boolean).map((x) => x[1]);
    }
    const lineOf = (name) => { const i = t.search(new RegExp(`\\bvoid\\s+${name}\\s*\\(`)); return i < 0 ? 1 : t.slice(0, i).split('\n').length; };
    const methods = [];
    const re = /@Test\b(\s*\((?:[^()"]|"(?:[^"\\]|\\.)*"|\([^()]*\))*\))?((?:\s*@[\w.]+(?:\s*\((?:[^()"]|"(?:[^"\\]|\\.)*")*\))?)*)\s*(?:public\s+|protected\s+)?(?:final\s+)?void\s+(\w+)\s*\(/g;
    for (const m of code.matchAll(re)) {
      const a = m[1] || '';
      const description = (/description\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(a) || [])[1] || '';
      const enabled = !/enabled\s*=\s*false/.test(a);
      const draft = !enabled && (/^\s*DRAFT\b/.test(description) || !!why[m[3]]);
      methods.push({ name: m[3], description, enabled, draft, reasons: draft ? why[m[3]] || [] : [], line: lineOf(m[3]) });
    }
    if (methods.length) out.push({ cls: pkg ? `${pkg}.${cls}` : cls, file: rel(root, f), methods });
  }
  return out.sort((a, b) => a.cls.localeCompare(b.cls));
}

/** Maven arguments for a run. */
function buildArgs({ suiteFile = null, suiteProp = null, tests = [], props = {} }) {
  const args = ['-B', 'test'];
  if (tests.length) {
    // TestNG via surefire: Class#m1+m2,Other#m3 (overrides suite files)
    const by = new Map(); for (const t of tests) { const [c, m] = t.split('#'); if (!by.has(c)) by.set(c, []); if (m) by.get(c).push(m); }
    args.push(`-Dtest=${[...by.entries()].map(([c, ms]) => (ms.length ? `${c}#${ms.join('+')}` : c)).join(',')}`, '-Dsurefire.failIfNoSpecifiedTests=false');
  } else if (suiteFile) {
    const suf = (suiteProp && suiteProp.suffix) || '';
    if (suiteProp && suiteFile.startsWith(suiteProp.base) && suiteFile.endsWith(suf)) {
      args.push(`-D${suiteProp.name}=${suiteFile.slice(suiteProp.base.length, suiteFile.length - suf.length)}`);
    } else if (suiteProp && /(^|\/)$/.test(suiteProp.base) && !suiteProp.base.includes('${') && suiteFile.endsWith(suf)) {
      // D83: the pom builds the path from its own folder (…/testngXml/${suite}): go up from there to the file (the agent's copy in target/)
      args.push(`-D${suiteProp.name}=${path.posix.relative(suiteProp.base.replace(/\/$/, '') || '.', suiteFile.slice(0, suiteFile.length - suf.length))}`);
    } else args.push(`-Dsurefire.suiteXmlFiles=${suiteFile}`);
  }
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || String(v).trim() === '') continue;
    if (!/^[\w.:-]+$/.test(k)) throw new Error(`"${k}" is not a valid setting name.`);
    // " and line breaks break the command line; % is read by Windows as a variable (MAA-005)
    const bad = /[\r\n]/.test(String(v)) ? 'a line break' : String(v).includes('"') ? 'a double quote (")' : String(v).includes('%') ? 'a percent sign (%)' : null;
    if (bad) throw new Error(`The value of "${k}" contains ${bad}, which is not allowed.${bad.includes('%') ? ' Write the number only, e.g. 50 instead of 50%.' : ''}`);
    args.push(`-D${k}=${String(v).trim()}`);
  }
  return args;
}

/** "Class#method" of every failed test in a saved run (for "run the failed tests again"). */
function failedTests(run) {
  return [...new Set(((run && run.tests) || []).filter((t) => t.status === 'FAIL').map((t) => `${t.className}#${t.method}`))];
}

/** Words of a name: "AccountTopUpTest.verifyAmountIsAccepted" -> account top up test verify amount is accepted. */
const wordsOf = (s) => String(s || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9؀-ۿ]+/).filter(Boolean);
const RISKY_WORD = /^(pay|pays|paid|payment|payments|transfer\w*|withdraw\w*|deposit\w*|delete\w*|remove\w*|topup|recharge\w*|purchase\w*|buy|cash\w*|loan\w*|lock|unlock\w*|block\w*|deactivat\w*|beneficiar\w*|bill|bills|merchant\w*|refund\w*|placement|sendmoney)$/;
const RISKY_PHRASE = /\b(send money|top up|change pin|reset pin|new pin|pin change|forgot pin|forget pin|close account|delete account|request to pay|confirm payment)\b/;
/** True when a name or a text reads like it may move money, change a PIN or block/delete something. */
function isSensitiveText(s) {
  const w = wordsOf(s);
  return w.some((x) => RISKY_WORD.test(x)) || RISKY_PHRASE.test(w.join(' '));
}
/**
 * The selected tests that look like they may move money, change a PIN or delete data. The WHOLE name counts (package,
 * class and method), plus the test case's own text, plus every test behind a package wildcard ("com.x.tests.*").
 * A wildcard whose contents are unknown is treated as sensitive (ask rather than guess).
 * @param names       selected classes / Class.method / package wildcards
 * @param o.texts     { name: test case title + module } for the selected names
 * @param o.classesOf (pkg) -> ["pkg.Class", "pkg.Class.method", case texts...] the tests inside a package
 */
function sensitiveTests(names, { texts = {}, classesOf = null } = {}) {
  const out = new Set();
  for (const n of names || []) {
    const s = String(n);
    const pkg = /\*/.test(s) ? s.replace(/\s*\(.*$/, '').replace(/\.\*$/, '').trim() : null;
    const inside = pkg && classesOf ? classesOf(pkg) : [];
    if ([s, texts[s] || '', ...inside].some(isSensitiveText) || (pkg && !inside.length)) out.add(s);
  }
  return [...out];
}

// ---------------------------------------------------------------- results

const unxml = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&').trim();
const attr = (tag, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? unxml(m[1]) : ''; };

/** Parse TestNG's testng-results.xml (test methods only, configuration methods are left out unless they failed). */
function parseTestngResults(xml) {
  const tests = []; const config = [];
  for (const cm of String(xml).matchAll(/<class\s+name="([^"]+)"\s*>([\s\S]*?)<\/class>/g)) {
    const cls = cm[1];
    for (const tm of cm[2].matchAll(/<test-method\b([^>]*?)(?:\/>|>([\s\S]*?)<\/test-method>)/g)) {
      const a = tm[1]; const body = tm[2] || '';
      const ex = /<exception\s+class="([^"]+)"[^>]*>([\s\S]*?)<\/exception>/.exec(body);
      const r = {
        className: cls, method: attr(a, 'name'), status: attr(a, 'status'), durationMs: Number(attr(a, 'duration-ms')) || 0,
        startedAt: attr(a, 'started-at'), description: attr(a, 'description'),
        error: ex ? { type: ex[1], message: unxml((/<message>([\s\S]*?)<\/message>/.exec(ex[2]) || [])[1] || '').slice(0, 2000), stack: unxml((/<full-stacktrace>([\s\S]*?)<\/full-stacktrace>/.exec(ex[2]) || [])[1] || '').slice(0, 6000) } : null,
      };
      if (r.error) { const plain = explainFailure(r.error); if (plain) r.error.plain = plain; }   // 0.10.28
      if (/is-config="true"/.test(a)) { if (r.status === 'FAIL') config.push(r); continue; }
      tests.push(r);
    }
  }
  const totals = { total: tests.length, passed: tests.filter((t) => t.status === 'PASS').length, failed: tests.filter((t) => t.status === 'FAIL').length, skipped: tests.filter((t) => t.status === 'SKIP').length };
  return { tests, config, totals };
}

/** Reports, screenshots and healing records written by the run (files changed after `since`). */
function collectArtifacts(root, since) {
  const fresh = (p) => { try { return fs.statSync(p).mtimeMs >= since - 2000; } catch { return false; } };
  const all = (dir, filter) => { const out = []; const go = (d, depth) => { if (depth > 6) return; let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!/^(\.git|node_modules|classes|test-classes|generated-sources|generated-test-sources|maven-status|lib-repo)$/.test(e.name)) go(p, depth + 1); } else if (filter(p) && fresh(p)) out.push(p); } }; go(dir, 0); return out; };
  const html = all(root, (p) => /\.html?$/i.test(p) && !/[\\/](src|docs?)[\\/]/i.test(p)).map((p) => ({ file: rel(root, p), kind: /surefire-reports/.test(p) ? 'TestNG/Surefire' : /allure/i.test(p) ? 'Allure' : /extent|htmlReports|MobileApp/i.test(p) ? 'Extent' : 'HTML' }));
  const shots = all(root, (p) => /\.(png|jpe?g)$/i.test(p) && !/[\\/](src|surefire-reports|allure-report|testng-junit-results)[\\/]/.test(p)).slice(-60).map((p) => rel(root, p));
  const healing = all(path.join(root, 'target', 'healing'), (p) => p.endsWith('.json')).map((p) => rel(root, p));
  const allure = fs.existsSync(path.join(root, 'target', 'allure-results')) ? 'target/allure-results' : (fs.existsSync(path.join(root, 'allure-results')) ? 'allure-results' : null);
  return { html: html.slice(0, 30), screenshots: shots, healing, allureResults: allure };
}

// ---------------------------------------------------------------- running

/** Hide any value printed as accessKey / access_key / apiKey / password (with "=" or ":"), whoever prints it. */
function redactKeys(s) {
  return String(s).replace(/\b(access[_-]?key|api[_-]?key|secret[_-]?key|password|passwd)(["']?\s*[=:]\s*["']?)([^\s,;}"']+)/gi, (_m, k, sep) => `${k}${sep}****`);
}

class RunManager {
  constructor() { this.active = new Map(); }

  /**
   * @param o.mvn, o.cwd, o.args, o.env, o.logFile
   * @param o.redact   strings (e.g. a cloud access key) replaced by **** in the log and the live output
   * @param o.onLines  (lines[]) => void — streamed output (batched)
   * @returns {Promise<{code, cancelled}>}
   */
  start(id, o) {
    const c = commandFor(o.mvn, o.args);
    fs.mkdirSync(path.dirname(o.logFile), { recursive: true });
    const log = fs.createWriteStream(o.logFile);
    // Maven prints in UTF-8 (Java 18+ prints in the Windows code page by default: "Español" became "Espa?ol" in the
    // run log and in "The app showed: ..."); a person's own MAVEN_OPTS are kept
    const env = { ...(o.env || process.env) };
    const mo = String(env.MAVEN_OPTS || '');
    if (!/stdout\.encoding/.test(mo)) env.MAVEN_OPTS = `${mo} -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -Dsun.stdout.encoding=UTF-8 -Dsun.stderr.encoding=UTF-8`.trim();
    const child = spawn(c.file, c.args, { cwd: o.cwd, env, windowsHide: true, windowsVerbatimArguments: c.verbatim });
    const entry = { child, cancelled: false };
    this.active.set(id, entry);
    let buf = ''; let batch = []; let timer = null;
    const flush = () => { timer = null; if (batch.length && o.onLines) o.onLines(batch); batch = []; };
    // one decoder per stream: a letter split between two chunks of output (ñ, é, Arabic...) stays whole
    const { StringDecoder } = require('string_decoder');
    const decoders = new Map();
    const onDataOf = (name) => (d) => {
      if (!decoders.has(name)) decoders.set(name, new StringDecoder('utf8'));
      onData(decoders.get(name).write(d));
    };
    const onData = (d) => {
      let s = String(d);
      for (const x of o.redact || []) {
        if (!x) continue;
        s = s.split(x).join('****');
        // a framework may print the key shortened ("LT_abc123..." in Selenium's capabilities): its first part counts too
        if (x.length >= 12) s = s.replace(new RegExp(`${x.slice(0, 8).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\w-]*(\\.\\.\\.)?`, 'g'), '****');
      }
      s = redactKeys(s);
      log.write(s); buf += s;
      const parts = buf.split(/\r?\n/); buf = parts.pop();
      batch.push(...parts); if (!timer) timer = setTimeout(flush, 300);
    };
    child.stdout.on('data', onDataOf('out')); child.stderr.on('data', onDataOf('err'));
    return new Promise((resolve) => {
      const done = (code) => {
        if (buf) batch.push(buf); flush(); log.end();
        this.active.delete(id); resolve({ code, cancelled: entry.cancelled });
      };
      child.on('error', (e) => { log.write(`\n${e.message}\n`); done(-1); });
      child.on('close', (code) => done(code));
    });
  }

  /** Stop a run and everything it started (Maven, the JVM, ...). */
  cancel(id) {
    const e = this.active.get(id); if (!e) return false;
    e.cancelled = true;
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(e.child.pid), '/T', '/F'], () => {});
    else { try { process.kill(-e.child.pid, 'SIGTERM'); } catch { e.child.kill('SIGTERM'); } }
    return true;
  }

  isRunning(id) { return this.active.has(id); }
}

/**
 * 0.10.28: what a test failure means, in plain words, and whether it was the phone/cloud/network rather than the test
 * (infra: worth one automatic retry). Returns { text, hint, infra } or null when the error is not recognised.
 */
function explainFailure(error) {
  if (!error) return null;
  const all = `${error.type || ''} ${error.message || ''}`;
  const q = (/["'“]([^"'”]{1,60})["'”]/.exec(error.message || '') || [])[1];
  const secs = (/(\d+)\s*(?:s\b|sec|second)/i.exec(error.message || '') || [])[1];
  if (/SessionNotCreated|Could not start a new session|could not start the app|session not created/i.test(all)) {
    return { infra: true, noStepRan: true, text: 'The phone session could not start (no test step ran).', hint: 'Often the cloud phone was busy or the cloud had a hiccup: run again. If it repeats, check the phone and app on the Cloud devices page.' };
  }
  if (/UnknownHost|Connection refused|ECONNRESET|ETIMEDOUT|socket hang up|Connection reset|50[234]\b|Bad Gateway|Service Unavailable|NoSuchSession|session.*(terminated|not found|deleted)|invalid session id/i.test(all)) {
    return { infra: true, text: 'The connection to the phone was lost during the test.', hint: 'A network or cloud hiccup (or the VPN dropped). Run again; if it repeats, check the VPN and the tunnel.' };
  }
  if (/fill it in|is empty in testdata|test data .* empty/i.test(all)) {
    return { infra: false, text: `A test data value is still empty${q ? `: ${q}` : ''}.`, hint: 'Fill it in on the Test cases page (Test data file), then run again.' };
  }
  if (/environment variable/i.test(all) && /not set|missing|empty/i.test(all)) {
    return { infra: false, text: `An environment variable the test needs is not set${q ? `: ${q}` : ''}.`, hint: 'Set it as a Windows user environment variable and restart VS Code / IntelliJ.' };
  }
  if (/NoSuchElement|no such element|could not be located|not found on (the )?screen|was not found|element not found/i.test(all)) {
    return { infra: false, text: `The element ${q ? `"${q}" ` : ''}was not found on the screen.`, hint: 'The app may be on another screen than the test expects (look at the failure screenshot), or the element\'s locator changed: capture that screen again.' };
  }
  if (/TimeoutException|Expected condition failed|timed out|waiting for/i.test(all)) {
    return { infra: false, text: `Waited${secs ? ` ${secs} s` : ''} but ${q ? `"${q}"` : 'the expected element'} did not appear.`, hint: 'The app was slower than the wait, or showed another screen (see the screenshot). If the app is just slow, raise app.startSeconds / the wait in the config.' };
  }
  if (/StaleElementReference/i.test(all)) {
    return { infra: false, text: 'The screen changed while the test was using an element.', hint: 'Usually timing: run again. If it repeats, add a wait for the screen before that step.' };
  }
  if (/AssertionError|expected \[|but found/i.test(all)) {
    return { infra: false, text: `A check failed${q ? ` (${q})` : ''}: the app did not show what the test case expects.`, hint: 'Compare the failure screenshot with the expected result: either the app has a bug, or the expected text in the test case differs from the app.' };
  }
  return null;
}

/** 0.10.28: an offline Maven run (-o) that failed only because a library or plugin is not downloaded yet. */
function offlineMissing(log) {
  return /offline mode|has not been downloaded from it before|Cannot access \S+ in offline mode|in offline mode and the artifact/i.test(String(log || ''))
    && !/Tests run:\s*\d+/.test(String(log || ''));
}

/**
 * 0.10.28: servers the cloud phone's app could not reach through the LambdaTest tunnel (LT.exe logs "dial tcp HOST:PORT:
 * i/o timeout" / "connection refused" / "no such host"): this computer itself cannot reach them - usually the VPN is off.
 */
function tunnelUnreachable(log) {
  const hosts = new Map();
  for (const m of String(log || '').matchAll(/dial tcp ([^\s:]+:\d+): ?(i\/o timeout|connect: connection refused|connectex[^\t{]*|lookup [^\t{]*no such host)/gi)) {
    hosts.set(m[1], (hosts.get(m[1]) || 0) + 1);
  }
  return [...hosts].map(([host, count]) => ({ host, count }));
}

/** 0.10.28: requests the app sent through the tunnel that got no answer before the phone gave up ("context canceled"). */
function tunnelNoAnswer(log) {
  const hosts = new Map();
  for (const m of String(log || '').matchAll(/context canceled for http request from host ([^\s:]+:\d+)/gi)) hosts.set(m[1], (hosts.get(m[1]) || 0) + 1);
  return [...hosts].map(([host, count]) => ({ host, count }));
}

/**
 * 0.10.28: the app's own error message on the screen saved when a test failed ("Error", "Something went wrong",
 * "PIN incorrecto"...), so a person sees at once that the APP (or its server) said no - not the script.
 */
const APP_ERROR = /error|wrong|fail|fall[oó]|incorrect|invalid|inv[aá]lid|denied|blocked|bloque|locked|expired|caducad|try again|int[eé]ntelo|no (?:se )?pudo|unable|not available|no disponible|timeout|tiempo/i;
function appMessage(xml) {
  const texts = [];
  for (const m of String(xml || '').matchAll(/\b(?:text|label)="([^"]{2,200})"/g)) {
    const t = m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
    if (t && APP_ERROR.test(t) && !texts.includes(t)) texts.push(t);
  }
  return texts.length ? texts.slice(0, 3).join(' - ') : null;
}

/** 0.10.30: a suite run with its test classes side by side on n phones: parallel="classes" thread-count="n" on <suite>. */
function parallelSuite(xml, n) {
  return String(xml).replace(/<suite\b([^>]*)>/, (all, attrs) => {
    const rest = attrs.replace(/\s(parallel|thread-count)\s*=\s*"[^"]*"/g, '').replace(/\s*\/?$/, '');
    return `<suite${rest} parallel="classes" thread-count="${n}">`;
  });
}

module.exports = { parallelSuite, appMessage, tunnelNoAnswer, tunnelUnreachable, explainFailure, offlineMissing, suiteModules, filterSuite, discoverTests, redactKeys, isSensitiveText, discoverRunOptions, buildArgs, failedTests, sensitiveTests, parseTestngResults, collectArtifacts, RunManager, SENSITIVE };
