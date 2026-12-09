'use strict';
/**
 * Rule checks on generated code before it is written (chunk C27). Based on a team framework's rules, generalised:
 * no fixed sleeps, no secrets or test data in code, one assertion per line, drafts clearly disabled,
 * no element declared twice, no raw driver.findElement in tests.
 */
const { stripComments } = require('../core/javaParse');

function lint(files) {
  const issues = [];
  const add = (file, level, text) => issues.push({ file, level, text });
  for (const f of files.filter((x) => x.path.endsWith('.java'))) {
    const code = stripComments(f.content);
    if (/\bThread\.sleep\s*\(/.test(code)) add(f.path, 'error', 'Uses Thread.sleep — use a wait instead.');
    if (/\bputThreadSleep\s*\(/.test(code)) add(f.path, 'error', 'Uses Utils.putThreadSleep (a fixed sleep) — use a wait instead (framework spec §10).');
    if (/\.printStackTrace\s*\(\s*\)/.test(code)) add(f.path, 'warning', 'Uses printStackTrace() — log with the framework\'s logger instead (framework spec §7).');
    // marker-first (framework spec §3.5): the first statement inside the sessionErrors guard is the test-case marker
    for (const m of code.matchAll(/if\s*\(\s*!\s*sessionErrors\s*\)\s*\{\s*([^;]*;)/g)) {
      // the marker: ExtentManager.startTestFromProperty(...), MerchantPaymentFeature.startMerchantTest(...) …
      if (!/\bstart\w*Test\w*\s*\(/.test(m[1])) { add(f.path, 'error', 'The first statement inside if (!sessionErrors) must be the test-case marker (ExtentManager.startTest…), before login or navigation.'); break; }
    }
    if (/\/tests\//.test(f.path) && /\bdriver\.findElements?\s*\(/.test(code)) add(f.path, 'error', 'A test finds elements directly — use a page object.');
    for (const line of code.split('\n')) {
      if ((line.match(/\bAssert\.assert/g) || []).length > 1) add(f.path, 'error', 'More than one assertion on one line.');
      if (/Assert\.assert\w+\([^;]*(&&|\|\|)/.test(line)) add(f.path, 'error', 'Assertion combines several checks with && / || — one check per assertion.');
    }
    if (/\/tests\//.test(f.path) && /@Test\b/.test(code)) {
      // TestNG lifecycle (generator v5): the base test class starts and stops the app; run-wide hooks live there only
      if (/\bDriverManager\.(start|quit)\s*\(/.test(code) || /\bnew\s+(AndroidDriver|IOSDriver|AppiumDriver)\s*\(/.test(code)) add(f.path, 'error', 'A test class starts or stops the app itself — BaseTest does that in @BeforeMethod / @AfterMethod.');
      const suiteHook = /@(BeforeSuite|AfterSuite|BeforeTest|AfterTest)\b/.exec(code);
      if (suiteHook) add(f.path, 'warning', `@${suiteHook[1]} in a test class — run-wide set-up belongs in BaseTest.`);
      const hidden = /@(?:Before|After)(?:Method|Class)\b[^;{]*?\bvoid\s+(beforeSuite|beforeModule|beforeClass|startApp|stopApp|afterClass|afterModule|afterSuite)\s*\(/.exec(code);
      if (hidden && /\bextends\s+BaseTest\b/.test(code)) add(f.path, 'error', `${hidden[1]}() has the name of a BaseTest hook: it overrides that hook and switches it off. Give it another name.`);
    }
    if (/\/tests\//.test(f.path)) {
      // literal values passed to page actions are test data in code
      const m = code.match(/\.enter\w+\(\s*"[^"]*"\s*\)/g);
      if (m) add(f.path, 'error', `Test data written in code: ${m[0]} — use TestData.get(...).`);
      // a method that mentions NOT AUTOMATED / NO LOCATOR must be disabled
      for (const method of f.content.split(/\n(?=\s*\/\*\*)/)) {
        if (/(NOT AUTOMATED YET|CHECK NOT AUTOMATED|NO CHECK:)/.test(method) && /@Test\(/.test(method) && !/enabled = false/.test(method)) {
          add(f.path, 'error', 'A test with missing steps or checks is not marked as DRAFT (enabled = false).');
        }
      }
    }
    if (/\/pages\//.test(f.path)) {
      const names = [...code.matchAll(/Locator\s+(\w+)\s*=/g)].map((x) => x[1]);
      const dup = names.find((n, i) => names.indexOf(n) !== i);
      if (dup) add(f.path, 'error', `Element ${dup} declared twice.`);
      const values = [...code.matchAll(/AppiumBy\.\w+\(("(?:[^"\\]|\\.)*")\)/g)].map((x) => x[0]);
      const dupV = values.find((v, i) => values.indexOf(v) !== i);
      if (dupV) add(f.path, 'warning', `The same locator ${dupV} is used for two elements.`);
    }
    if (/\b(password|pin|otp)\s*=\s*"[^"]+"/i.test(code)) add(f.path, 'error', 'Looks like a secret written in code.');
  }
  return issues;
}

module.exports = { lint };
