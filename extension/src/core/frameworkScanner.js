'use strict';
/**
 * Existing automation framework scanner (chunks C05, C06, C07).
 *
 * READ-ONLY: never writes inside the scanned folder.
 * Input: a folder that contains an existing Java test-automation project.
 * Output: a scan report (what exists, what's missing, conventions, locators, duplicates) plus a
 * Framework Profile the code generator will follow later.
 */
const fs = require('fs');
const path = require('path');
const { parseJava, callsIn, locatorsFromAnnotation } = require('./javaParse');

const IGNORE_DIRS = new Set(['.git', '.mobile-agent', 'target', 'build', 'out', 'node_modules', '.idea', '.vscode', '.gradle',
  'allure-results', 'allure-report', 'test-output', 'reports', 'screenshots', 'logs', 'bin', '.settings']);
const MAX_FILES = 20000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

// ---------------------------------------------------------------- file walk

function walk(root) {
  const files = []; const stack = [root]; let truncated = false;
  while (stack.length) {
    const dir = stack.pop(); let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!IGNORE_DIRS.has(e.name)) stack.push(p); continue; }
      if (files.length >= MAX_FILES) { truncated = true; break; }
      files.push(p);
    }
  }
  return { files, truncated };
}

const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');
function readSmall(p) { try { const s = fs.statSync(p); if (s.size > MAX_FILE_BYTES) return null; return fs.readFileSync(p, 'utf8'); } catch { return null; } }

// ---------------------------------------------------------------- build files

function parsePom(xml) {
  const props = {}; const pm = /<properties>([\s\S]*?)<\/properties>/.exec(xml);
  if (pm) { const re = /<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g; let m; while ((m = re.exec(pm[1]))) props[m[1]] = m[2]; }
  const resolve = (v) => String(v || '').replace(/\$\{([^}]+)\}/g, (_, k) => props[k] !== undefined ? props[k] : `\${${k}}`);
  const deps = []; const dre = /<dependency>([\s\S]*?)<\/dependency>/g; let m;
  while ((m = dre.exec(xml))) {
    const tag = (t) => resolve((new RegExp(`<${t}>\\s*([^<]*?)\\s*</${t}>`).exec(m[1]) || [])[1]);
    deps.push({ groupId: tag('groupId'), artifactId: tag('artifactId'), version: tag('version'), scope: tag('scope') });
  }
  const javaVersion = resolve(props['maven.compiler.release'] || props['maven.compiler.source'] || props['java.version']
    || (/<release>\s*([^<]+)<\/release>/.exec(xml) || [])[1] || (/<source>\s*([^<]+)<\/source>/.exec(xml) || [])[1] || '');
  const surefireSuites = []; const sre = /<suiteXmlFile>\s*([^<]+?)\s*<\/suiteXmlFile>/g;
  while ((m = sre.exec(xml))) surefireSuites.push(resolve(m[1]));
  return { deps, javaVersion, surefireSuites, artifactId: (/<artifactId>\s*([^<]+)<\/artifactId>/.exec(xml.replace(/<parent>[\s\S]*?<\/parent>/, '')) || [])[1] || '' };
}

function parseGradle(text) {
  const deps = []; const re = /(?:implementation|testImplementation|api|compile|testCompile)\s*\(?\s*['"]([\w.-]+):([\w.-]+):([^'"]+)['"]/g; let m;
  while ((m = re.exec(text))) deps.push({ groupId: m[1], artifactId: m[2], version: m[3] });
  const jv = (/sourceCompatibility\s*=\s*['"]?(?:JavaVersion\.VERSION_)?([\d_.]+)/.exec(text) || /languageVersion\s*(?:=|\.set\()\s*JavaLanguageVersion\.of\((\d+)\)/.exec(text) || [])[1] || '';
  return { deps, javaVersion: jv.replace(/_/g, '.'), surefireSuites: [] };
}

const KNOWN_LIBS = [
  { key: 'appium', label: 'Appium Java client', match: (d) => d.groupId === 'io.appium' && d.artifactId === 'java-client' },
  { key: 'selenium', label: 'Selenium', match: (d) => d.groupId === 'org.seleniumhq.selenium' },
  { key: 'testng', label: 'TestNG', match: (d) => d.artifactId === 'testng' },
  { key: 'junit', label: 'JUnit', match: (d) => /^junit(-jupiter.*)?$/.test(d.artifactId) },
  { key: 'cucumber', label: 'Cucumber (BDD)', match: (d) => /^cucumber-/.test(d.artifactId) },
  { key: 'extent', label: 'ExtentReports', match: (d) => /extentreports/i.test(d.artifactId) },
  { key: 'allure', label: 'Allure', match: (d) => /^allure-/.test(d.artifactId) },
  { key: 'lombok', label: 'Lombok', match: (d) => d.artifactId === 'lombok' },
  { key: 'log4j', label: 'Log4j', match: (d) => /log4j/.test(d.artifactId) },
  { key: 'slf4j', label: 'SLF4J/Logback', match: (d) => /slf4j|logback/.test(d.artifactId) },
  { key: 'poi', label: 'Apache POI (Excel)', match: (d) => /^poi/.test(d.artifactId) },
  { key: 'jackson', label: 'Jackson (JSON)', match: (d) => /jackson/.test(d.artifactId) },
  { key: 'restassured', label: 'REST Assured', match: (d) => /rest-assured/.test(d.artifactId) },
];

// ---------------------------------------------------------------- class roles

const ROLE_INFO = {
  test: { label: 'Test classes', explain: 'Classes with @Test methods — the actual automated test cases.' },
  pageObject: { label: 'Page objects', explain: 'Classes that describe one app screen: where each button/field is (its "locator") and simple actions on it.' },
  feature: { label: 'Business-flow classes', explain: 'Reusable multi-step actions such as "log in" or "make a transfer", built from page objects.' },
  baseClass: { label: 'Base classes', explain: 'Parent classes other classes build on — usually start the app and prepare each test.' },
  driver: { label: 'Driver management', explain: 'Code that starts and stops the Appium connection to the phone or emulator.' },
  utility: { label: 'Utilities', explain: 'Shared helper methods (click, type, wait, scroll, read files...).' },
  assertion: { label: 'Assertion helpers', explain: 'Code that checks the app shows what the test case expects.' },
  reporting: { label: 'Reporting', explain: 'Code that produces the test result report.' },
  data: { label: 'Test-data readers', explain: 'Code that reads test inputs (users, amounts...) from files instead of hard-coding them.' },
  listener: { label: 'TestNG listeners', explain: 'Hooks that run on test start/finish/failure (screenshots, reports, retries).' },
};

const CAPABILITY_INFO = {
  waits: { label: 'Waits', explain: 'Waiting until an element appears instead of fixed sleeps.', re: /\b(WebDriverWait|FluentWait|ExpectedConditions)\b/ },
  gestures: { label: 'Gestures (swipe/scroll)', explain: 'Swiping, scrolling, long-press on the phone screen.', re: /\b(PointerInput|TouchAction|Sequence|mobile:\s*(swipe|scroll|longClick|drag)Gesture|swipeGesture|scrollGesture|UiScrollable)\b/ },
  screenshots: { label: 'Screenshots', explain: 'Capturing the screen, e.g. when a test fails.', re: /getScreenshotAs\s*\(/ },
  threadSleep: { label: 'Fixed sleeps (Thread.sleep)', explain: 'Fixed pauses make tests slow and flaky. Found here — the generator will not copy this pattern.', re: /\bThread\.sleep\s*\(|putThreadSleep\s*\(/ },
  logging: { label: 'Logging', explain: 'Writing step-by-step logs.', re: /\b(LogManager|LoggerFactory|Logger\.getLogger|log\.info|logger\.info)\b/ },
  webview: { label: 'WebView / hybrid support', explain: 'Switching into web content shown inside the app.', re: /\b(getContextHandles|context\s*\(\s*"WEBVIEW|SupportsContextSwitching)\b/ },
  permissions: { label: 'Permission/alert handling', explain: 'Accepting Android/iOS pop-ups such as "Allow location".', re: /\b(autoGrantPermissions|autoAcceptAlerts|switchTo\(\)\.alert)\b/ },
};

function classify(cls, extendedCount) {
  const n = cls.type.name; const roles = new Set(); const body = cls.raw;
  if (cls.testMethods > 0) roles.add('test');
  if (cls.locators.length > 0 || /(Page|PageObj|PageObject|Screen)$/.test(n)) roles.add('pageObject');
  if (/(Feature|Flow|Flows|Steps|Actions|Workflow|Workflows|Business)$/.test(n) && !roles.has('test')) roles.add('feature');
  if ((extendedCount[n] || 0) >= 2 || /^Base|Init$|^Abstract/.test(n)) roles.add('baseClass');
  if (/^(\w*Driver(Factory|Manager|Provider|Setup|Init)|Driver|MobileDriver|AppiumDriverManager)$/.test(n) || /new\s+(AndroidDriver|IOSDriver|AppiumDriver)\s*[<(]/.test(body)) roles.add('driver');
  if (/(Util|Utils|Utility|Utilities|Helper|Helpers|Commons?)$/.test(n)) roles.add('utility');
  if (/Assert/.test(n)) roles.add('assertion');
  if (/(Report|Reporter|Extent|ExtentManager|Allure)/.test(n)) roles.add('reporting');
  if (/(Data|DataDriven|Reader|Excel|Propert(y|ies)|Config)/.test(n) && !roles.has('test')) roles.add('data');
  if ((cls.type.implements || []).some((i) => /^I(Test|Suite|Invoked|Retry)\w*Listener$|^ITestListener$|^IRetryAnalyzer$|Listener$/.test(i))) roles.add('listener');
  if (!roles.size && cls.staticMethods >= 3) roles.add('utility');
  return [...roles];
}

// ---------------------------------------------------------------- helpers

function topN(counts, n = 15) { return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count })); }
function mostCommon(arr) { const c = {}; arr.filter(Boolean).forEach((x) => { c[x] = (c[x] || 0) + 1; }); const t = topN(c, 1)[0]; return t ? t.name : null; }
function addCounts(into, from) { for (const [k, v] of Object.entries(from)) into[k] = (into[k] || 0) + v; }

/** Most common value; when the top values tie, returns them joined ("PageObject/PageObj") so mixed naming is visible. */
function commonOrMixed(arr) {
  const c = {}; arr.filter(Boolean).forEach((x) => { c[x] = (c[x] || 0) + 1; });
  const ranked = Object.entries(c).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;
  const ties = ranked.filter(([, n]) => n === ranked[0][1]).map(([k]) => k);
  const others = ranked.filter(([, n]) => n !== ranked[0][1]).map(([k]) => k);
  return ties.join('/') + (others.length ? ` (also ${others.join(', ')})` : '');
}

function commonPackagePrefix(pkgs) {
  const list = pkgs.filter(Boolean).map((p) => p.split('.'));
  if (!list.length) return '';
  const out = [];
  for (let i = 0; i < list[0].length; i++) { const s = list[0][i]; if (list.every((p) => p[i] === s)) out.push(s); else break; }
  return out.join('.');
}

/** First word of a class name ("AcmeAccountTopupTest" -> Acme, "AcmeTopupTest" -> Acme) if most classes share it. */
function classPrefix(classes) {
  const first = classes.map((c) => (/^([A-Z]{2,}(?=[A-Z][a-z])|[A-Z][a-z0-9]+)/.exec(c.type.name) || [])[1]).filter(Boolean);
  const top = mostCommon(first);
  if (!top || /^(Common|Base|Shared|Test|Page|Home|Login)$/.test(top)) return null;
  return first.filter((x) => x === top).length >= Math.max(2, classes.length * 0.5) ? top : null;
}

function suffixOf(name) { const m = /(PageObject|PageObj|Page|Screen|Feature|Flow|Steps|Actions|Test|Tests)$/.exec(name); return m ? m[1] : null; }

const AGENT_FILE_RE = /(^|\/)(\.github\/copilot-instructions\.md|\.github\/(agents|prompts|instructions)\/[^/]+\.md|[^/]+\.(agent|prompt|instructions)\.md|AGENTS\.md|CLAUDE\.md|[^/]*(SPEC|spec|Spec)[^/]*\.md|[^/]*copilot[^/]*\.md)$/;
const CI_RE = /(^|\/)(Jenkinsfile[^/]*|\.github\/workflows\/[^/]+\.ya?ml|azure-pipelines[^/]*\.ya?ml|\.gitlab-ci\.ya?ml|bitbucket-pipelines\.ya?ml|\.circleci\/config\.ya?ml)$/;

// ---------------------------------------------------------------- main

function scanFramework(root, opts = {}) {
  const started = Date.now();
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`Folder not found: ${root}`);
  const { files, truncated } = walk(root);
  const report = {
    scannedAt: new Date().toISOString(), root, fileCount: files.length, truncated,
    build: { tool: null, file: null, javaVersion: '', dependencies: [], libraries: {}, suitesInBuild: [] },
    classes: [], roles: {}, capabilities: {}, suites: [], properties: [], dataFiles: [], featureFiles: [],
    agentFiles: [], ci: [], parseErrors: [],
  };

  // build file (prefer the shallowest pom / gradle)
  const builds = files.filter((f) => /(^|[\\/])(pom\.xml|build\.gradle(\.kts)?)$/.test(f)).sort((a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length);
  if (builds.length) {
    const f = builds[0]; const txt = readSmall(f) || '';
    const b = /pom\.xml$/.test(f) ? parsePom(txt) : parseGradle(txt);
    report.build = { tool: /pom\.xml$/.test(f) ? 'Maven' : 'Gradle', file: rel(root, f), javaVersion: b.javaVersion, dependencies: b.deps, libraries: {}, suitesInBuild: b.surefireSuites, otherBuildFiles: builds.slice(1).map((x) => rel(root, x)) };
    for (const lib of KNOWN_LIBS) {
      const d = b.deps.find(lib.match);
      if (d) report.build.libraries[lib.key] = { label: lib.label, version: d.version || '(managed)' };
    }
  }

  // java sources
  const extendedCount = {}; const parsed = [];
  for (const f of files.filter((x) => x.endsWith('.java'))) {
    const src = readSmall(f); if (src === null) continue;
    try {
      const j = parseJava(src);
      if (!j.type) continue;
      if (j.type.extends) extendedCount[j.type.extends] = (extendedCount[j.type.extends] || 0) + 1;
      parsed.push({ file: rel(root, f), src, j });
    } catch (e) { report.parseErrors.push({ file: rel(root, f), error: e.message }); }
  }

  const testCalls = {}; const locatorRows = [];
  for (const { file, src, j } of parsed) {
    const locators = [];
    for (const fld of j.fields) {
      const entries = fld.annotations.flatMap(locatorsFromAnnotation);
      if (entries.length) locators.push({ field: fld.name, static: fld.static, getter: fld.annotations.some((a) => a.name === 'Getter'), entries });
    }
    for (const b of j.byLocators) locators.push({ field: b.field, static: false, getter: false, entries: [{ platform: 'any', strategy: b.strategy, value: b.value }] });
    const testMethods = j.methods.filter((m) => m.annotations.some((a) => a.name === 'Test'));
    for (const m of testMethods) addCounts(testCalls, callsIn(m.body));
    const cls = {
      file, package: j.package, type: j.type, imports: j.imports, staticImports: j.staticImports,
      locators, testMethods: testMethods.length,
      testMethodNames: testMethods.map((m) => m.name),
      longestTestLines: testMethods.reduce((a, m) => Math.max(a, m.lines), 0),
      publicMethods: j.methods.filter((m) => m.visibility === 'public' && !m.constructor).map((m) => ({ name: m.name, static: m.static, params: m.params })),
      staticMethods: j.methods.filter((m) => m.static).length,
      lombokGetter: /@Getter\b/.test(src) || j.imports.some((i) => i === 'lombok.Getter'),
      raw: src,
    };
    cls.roles = classify(cls, extendedCount);
    for (const [key, info] of Object.entries(CAPABILITY_INFO)) if (info.re.test(src)) (report.capabilities[key] = report.capabilities[key] || { ...info, re: undefined, files: [] }).files.push(file);
    for (const l of locators) for (const e of l.entries) locatorRows.push({ class: j.type.name, file, field: l.field, ...e });
    report.classes.push(cls);
  }
  for (const c of report.classes) {
    for (const r of c.roles) (report.roles[r] = report.roles[r] || { ...ROLE_INFO[r], classes: [] }).classes.push(c.type.name);
    delete c.raw;
  }

  // resources
  for (const f of files) {
    const r = rel(root, f);
    if (/\.xml$/i.test(f) && !/pom\.xml$/.test(f)) { const t = readSmall(f); if (t && /<suite[\s>]/.test(t)) report.suites.push({ file: r, name: (/<suite[^>]*\bname\s*=\s*"([^"]*)"/.exec(t) || [])[1] || '', classes: (t.match(/<class\s+name\s*=\s*"[^"]+"/g) || []).length, parallel: (/<suite[^>]*\bparallel\s*=\s*"([^"]*)"/.exec(t) || [])[1] || '' }); }
    else if (/\.properties$/i.test(f)) { const t = readSmall(f) || ''; report.properties.push({ file: r, keys: t.split(/\r?\n/).filter((l) => /^\s*[^#!\s][^=:]*[=:]/.test(l)).length }); }
    else if (/\.(xlsx|xls|ods|csv|json|ya?ml)$/i.test(f) && /(data|testdata|test-data|resources)/i.test(r) && !CI_RE.test(r)) report.dataFiles.push(r);
    else if (/\.feature$/i.test(f)) report.featureFiles.push(r);
    if (AGENT_FILE_RE.test(r)) report.agentFiles.push(r);
    if (CI_RE.test(r)) report.ci.push(r);
  }

  report.locators = summariseLocators(locatorRows);
  report.conventions = inferConventions(report, testCalls);
  // a framework generated by this agent declares its own layout: trust it over guesses
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'framework.json'), 'utf8'));
    if (marker.generator === 'mobile-automation-agent' && marker.basePackage) {
      report.generatedBy = marker;
      Object.assign(report.conventions, {
        testPackage: `${marker.basePackage}.tests`, pageObjectPackage: `${marker.basePackage}.pages`, featurePackage: `${marker.basePackage}.flows`,
        testBaseClass: 'BaseTest', pageBaseClass: 'BasePage', locatorApi: 'Locator',
      });
    }
  } catch { /* not generated by the agent */ }
  report.assessment = assess(report);
  report.profile = buildProfile(report);
  report.durationMs = Date.now() - started;
  if (opts.includeClasses === false) delete report.classes;
  return report;
}

// ---------------------------------------------------------------- locators (C07)

function summariseLocators(rows) {
  const byStrategy = {}; const byPlatform = {};
  rows.forEach((r) => { byStrategy[r.strategy] = (byStrategy[r.strategy] || 0) + 1; byPlatform[r.platform] = (byPlatform[r.platform] || 0) + 1; });
  // same field name differing only in case, inside one class (e.g. Amount / amount)
  const caseDupes = []; const byClass = {};
  rows.forEach((r) => { (byClass[r.class] = byClass[r.class] || new Set()).add(r.field); });
  for (const [cls, set] of Object.entries(byClass)) {
    const groups = {}; [...set].forEach((f) => { (groups[f.toLowerCase()] = groups[f.toLowerCase()] || []).push(f); });
    Object.values(groups).filter((g) => g.length > 1).forEach((g) => caseDupes.push({ class: cls, fields: g }));
  }
  // same locator value declared in more than one place
  const byValue = {};
  rows.forEach((r) => { const k = `${r.platform}|${r.strategy}|${r.value}`; (byValue[k] = byValue[k] || []).push(`${r.class}.${r.field}`); });
  const valueDupes = Object.entries(byValue).map(([k, where]) => ({ key: k, where: [...new Set(where)] })).filter((d) => d.where.length > 1)
    .map((d) => { const [platform, strategy, ...v] = d.key.split('|'); return { platform, strategy, value: v.join('|'), where: d.where }; })
    .sort((a, b) => b.where.length - a.where.length);
  const fields = new Set(rows.map((r) => `${r.class}.${r.field}`));
  const xpathShare = rows.length ? Math.round(((byStrategy.xpath || 0) / rows.length) * 100) : 0;
  return { total: rows.length, elements: fields.size, byStrategy, byPlatform, xpathShare, caseDuplicates: caseDupes, valueDuplicates: valueDupes.slice(0, 200), rows };
}

// ---------------------------------------------------------------- conventions (C06)

function inferConventions(report, testCalls) {
  const cls = report.classes; const has = (c, r) => c.roles.includes(r);
  const tests = cls.filter((c) => has(c, 'test')); const pages = cls.filter((c) => has(c, 'pageObject') && !has(c, 'test'));
  const features = cls.filter((c) => has(c, 'feature'));
  const assertionCalls = topN(Object.fromEntries(Object.entries(testCalls).filter(([k]) => /assert|verify/i.test(k))), 8);
  const reportingCalls = topN(Object.fromEntries(Object.entries(testCalls).filter(([k]) => /^(Extent|Allure|Report|Log|ExtentManager)\w*\./.test(k) || /startTest|logStep|step\b/i.test(k))), 6);
  const annStyle = {};
  pages.forEach((p) => p.locators.forEach((l) => {
    const plats = [...new Set(l.entries.map((e) => e.platform))].sort().join('+');
    annStyle[plats] = (annStyle[plats] || 0) + 1;
  }));
  return {
    testPackage: commonPackagePrefix(tests.map((c) => c.package)),
    // module classes go where most of them already live (shared Common* classes often sit elsewhere)
    pageObjectPackage: mostCommon(pages.filter((c) => !/^Common|^Shared|^Base/.test(c.type.name)).map((c) => c.package)) || commonPackagePrefix(pages.map((c) => c.package)),
    featurePackage: mostCommon(features.filter((c) => !/^Common|^Shared|^Base/.test(c.type.name)).map((c) => c.package)) || commonPackagePrefix(features.map((c) => c.package)),
    testBaseClass: mostCommon(tests.map((c) => c.type.extends)),
    pageBaseClass: mostCommon(pages.map((c) => c.type.extends)),
    featureBaseStyle: features.length ? (features.filter((f) => pages.some((p) => p.type.name === f.type.extends)).length >= features.length / 2 ? 'extends its page object' : 'separate') : null,
    naming: {
      pageObjectSuffix: commonOrMixed(pages.map((c) => suffixOf(c.type.name))),
      featureSuffix: commonOrMixed(features.map((c) => suffixOf(c.type.name))),
      testSuffix: commonOrMixed(tests.map((c) => suffixOf(c.type.name))),
      classPrefix: classPrefix(tests.concat(pages)),
    },
    locatorStyle: { platformCombos: annStyle, lombokGetter: pages.length ? pages.filter((p) => p.lombokGetter).length >= pages.length / 2 : false },
    testStaticImports: topN(tests.reduce((acc, t) => { new Set(t.staticImports).forEach((s) => { acc[s] = (acc[s] || 0) + 1; }); return acc; }, {}), 8),
    assertionCalls, reportingCalls,
    frequentTestCalls: topN(testCalls, 20),
    longestTestMethodLines: tests.reduce((a, t) => Math.max(a, t.longestTestLines), 0),
    testMethodCount: tests.reduce((a, t) => a + t.testMethods, 0),
  };
}

// ---------------------------------------------------------------- assessment (Scenario A/B/C)

const COMPONENTS = [
  ['build', 'Build file (Maven/Gradle)', 'Needed to download libraries and run the tests with one command.', (r) => !!r.build.tool],
  ['appium', 'Appium client library', 'The library Java uses to control the phone.', (r) => !!r.build.libraries.appium],
  ['runner', 'Test runner (TestNG/JUnit)', 'Runs the test methods and records pass/fail.', (r) => !!(r.build.libraries.testng || r.build.libraries.junit)],
  ['driver', 'Driver management', ROLE_INFO.driver.explain, (r) => !!r.roles.driver],
  ['baseTest', 'Base test class', 'One shared place that starts the app before each test.', (r) => !!r.conventions.testBaseClass],
  ['pageObjects', 'Page objects', ROLE_INFO.pageObject.explain, (r) => !!r.roles.pageObject],
  ['waits', 'Explicit waits', CAPABILITY_INFO.waits.explain, (r) => !!r.capabilities.waits],
  ['testData', 'External test data', ROLE_INFO.data.explain, (r) => !!r.roles.data || r.properties.length > 0 || r.dataFiles.length > 0],
  ['reporting', 'Reporting', ROLE_INFO.reporting.explain, (r) => !!(r.roles.reporting || r.build.libraries.extent || r.build.libraries.allure)],
  ['suites', 'Suite files (testng.xml)', 'Lists which tests run together.', (r) => r.suites.length > 0 || !!r.build.libraries.junit],
];

function assess(r) {
  const present = []; const missing = [];
  for (const [key, label, explain, test] of COMPONENTS) (test(r) ? present : missing).push({ key, label, explain });
  const score = present.length;
  // a working Maven/Gradle + Appium + runner setup is never thrown away: at least Scenario B
  const runnable = ['build', 'appium', 'runner'].every((k) => present.some((p) => p.key === k));
  const scenario = score >= 8 && r.roles.pageObject ? 'A' : score >= 4 || runnable ? 'B' : 'C';
  const scenarioText = {
    A: 'Well-structured framework. New tests will be generated in this framework\'s own style, reusing its classes.',
    B: 'Partly structured framework. It will be reused; the missing pieces below can be added without replacing what works.',
    C: 'No usable framework found. A standard Java + Appium framework will be created for this client.',
  }[scenario];
  const recs = [];
  if (r.capabilities.threadSleep) recs.push(`Fixed sleeps (Thread.sleep) found in ${r.capabilities.threadSleep.files.length} file(s). They slow tests down and cause random failures; generated code will use waits instead.`);
  if (r.locators.xpathShare >= 60) recs.push(`${r.locators.xpathShare}% of locators are XPath. Accessibility ids or resource ids are faster and break less often when the app changes.`);
  if (r.locators.caseDuplicates.length) recs.push(`${r.locators.caseDuplicates.length} element name(s) are declared twice with different capital letters (e.g. ${r.locators.caseDuplicates[0].fields.join(' / ')}). The generator will reuse one and never add a third.`);
  if (r.locators.valueDuplicates.length) recs.push(`${r.locators.valueDuplicates.length} locator value(s) are declared in more than one class. The generator will reuse the existing one.`);
  if (!r.build.libraries.allure) recs.push('Allure reporting is not set up. It can be added next to the existing reports without removing them.');
  if (r.conventions.longestTestMethodLines > 80) recs.push(`The longest @Test method is ${r.conventions.longestTestMethodLines} lines. Long tests are hard to debug; generated tests are kept shorter.`);
  if (!r.capabilities.screenshots) recs.push('No screenshot-on-failure code was found. Screenshots make failures much easier to understand.');
  if (!r.ci.length) recs.push('No CI pipeline file found (Jenkins, GitHub Actions, Azure...). Tests can only be run by hand for now.');
  if (r.build.javaVersion && /^(1\.)?[0-8]$/.test(r.build.javaVersion)) recs.push(`Java ${r.build.javaVersion} is old. Current Appium/Selenium libraries need Java 11 or newer.`);
  if (r.agentFiles.length) recs.push(`Existing AI agent instruction files were found (${r.agentFiles.length}). They are kept unchanged and their rules are respected.`);
  return { scenario, scenarioText, score, outOf: COMPONENTS.length, present, missing, recommendations: recs };
}

// ---------------------------------------------------------------- framework profile (for the generator)

function buildProfile(r) {
  const c = r.conventions;
  return {
    schemaVersion: 1,
    source: r.generatedBy ? 'generated' : 'detected',
    generator: r.generatedBy || null,
    scenario: r.assessment.scenario,
    javaVersion: r.build.javaVersion || null,
    buildTool: r.build.tool,
    runner: r.build.libraries.testng ? 'testng' : r.build.libraries.junit ? 'junit' : null,
    packages: { tests: c.testPackage, pageObjects: c.pageObjectPackage, features: c.featurePackage },
    baseClasses: { test: c.testBaseClass, page: c.pageBaseClass },
    naming: c.naming,
    featureLayer: c.featureBaseStyle,
    locators: { style: c.locatorStyle, preferredOrder: ['accessibilityId', 'id', 'androidUiAutomator', 'iosPredicate', 'iosClassChain', 'xpath'] },
    reusable: {
      sharedPageObjects: (r.roles.pageObject ? r.roles.pageObject.classes : []).filter((n) => /^Common|Shared|Base/.test(n)),
      sharedFlows: (r.roles.feature ? r.roles.feature.classes : []).filter((n) => /^Common|Shared/.test(n)),
      utilities: r.roles.utility ? r.roles.utility.classes : [],
      assertionCalls: c.assertionCalls.map((x) => x.name),
      reportingCalls: c.reportingCalls.map((x) => x.name),
      testStaticImports: c.testStaticImports.map((x) => x.name),
    },
    suites: r.suites.map((s) => s.file),
    reporting: { existing: Object.keys(r.build.libraries).filter((k) => k === 'extent' || k === 'allure'), addAllure: false },
    agentInstructionFiles: r.agentFiles,
    rules: { exceptionHandling: 'log-and-rethrow', noThreadSleep: true, oneAssertionPerLine: true, verbatimDescriptions: true, draftUntilPlaceholdersResolved: true },
  };
}

module.exports = { scanFramework, parsePom, parseGradle, summariseLocators, ROLE_INFO, CAPABILITY_INFO };
