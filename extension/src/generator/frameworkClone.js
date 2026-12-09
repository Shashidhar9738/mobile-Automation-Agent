'use strict';
/**
 * New client project as a copy of another client's framework (C44, D32): same base classes, utilities, reporting and
 * structure, with the packages renamed for the new client. The source client's own screens and tests are NOT copied
 * (they belong to another app); the new client gets its own CommonPageObj/CommonFeature with its login.
 *
 * Safety: the source project is only read. Secrets in the copy are replaced by env: references (settings) or
 * System.getenv lookups (code); nothing secret is written. A report lists every change.
 *
 * Additions to the copy (all listed in the report and in AGENT_CHANGES.md):
 *  - utils/AgentSupport.java: env: values in settings, PIN/OTP never written to logs, self-healing (mobile-agent-runtime)
 *  - clickOnElement / setText call the healer before giving up on an element (same rules as agent-created projects)
 *  - utils/OtpFlow.java: the one-time code is used only after the screen is recognised as the OTP screen
 */
const fs = require('fs');
const path = require('path');
const { CONFIG_RULE } = require('../core/secretScan');
const { otpFlowJava } = require('../gen/otpFlowJava');
const { RUNTIME } = require('./standardFramework');

const SKIP_DIRS = /^(\.git|\.idea|\.vscode|target|node_modules|reports|logs|CITReports|apps|jar_files|memories|idea|Docs|lib-repo|\.mobile-agent)$/i;
const ENV_NAME = (s) => String(s).replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase();
const caseLike = (sample, word) => (sample === sample.toUpperCase() ? word.toUpperCase() : sample === sample.toLowerCase() ? word.toLowerCase() : word);

/** Rename the source client in Java code (packages, env literal) and take secret literals out. */
function transformJava(text, m, report, file) {
  let t = text
    .replace(new RegExp(`\\bframework\\.${m.from.name}Framework\\b`, 'g'), `framework.${m.to.name}Framework`)
    .replace(new RegExp(`\\btests\\.${m.from.env}\\b`, 'g'), `tests.${m.to.env}`)
    .replace(new RegExp(`"${m.from.env}"`, 'g'), `"${m.to.env}"`);
  // enum constants / constants holding credentials: NAME("literal") or NAME = "literal"
  const SECRET_NAME = /(ACCESS_?KEY|USER_?ID|USER_?NAME|PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY)/i;
  t = t.replace(/\b([A-Z][A-Z0-9_]*)\(\s*"([^"]{4,})"\s*\)/g, (all, name, lit) => {
    if (!SECRET_NAME.test(name)) return all;
    const env = /LAMBDA/i.test(name) ? (/KEY/i.test(name) ? 'LT_ACCESS_KEY' : 'LT_USERNAME') : ENV_NAME(name);
    report.secrets.push({ file, what: name, now: `environment variable ${env}` });
    return `${name}(System.getenv().getOrDefault("${env}", ""))`;
  });
  // constants: [static] [final] String NAME = "literal"; (one-time codes and PINs too: they are the other client's)
  const CONST_NAME = /(ACCESS_?KEY|USER_?NAME|PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|OTP|PIN)$/i;
  t = t.replace(/\b(static\s+final\s+String|final\s+static\s+String)\s+([A-Za-z_]\w*)\s*=\s*"([^"]{4,})"\s*;/g, (all, decl, name, lit) => {
    if (!CONST_NAME.test(name) || /^env:/.test(lit)) return all;
    const env = ENV_NAME(name);
    report.secrets.push({ file, what: name, now: `environment variable ${env}` });
    return `${decl} ${name} = System.getenv().getOrDefault("${env}", "");`;
  });
  return t;
}

/** Settings file: rename the source client in keys/values, replace secrets by env:NAME, apply overrides. */
function transformProps(text, m, overrides, report, file) {
  const done = new Set();
  const out = text.split(/\r?\n/).map((line) => {
    const r = /^(\s*)([^#!\s][^=:]*?)(\s*[=:]\s*)(.*)$/.exec(line);
    if (!r) return line.replace(new RegExp(m.from.name, 'gi'), (w) => caseLike(w, m.to.name));
    let [, lead, key, sep, value] = r;
    key = key.replace(new RegExp(`^${m.from.env}\\.`, 'i'), `${m.to.env}.`);
    if (Object.prototype.hasOwnProperty.call(overrides, key)) { done.add(key); return `${lead}${key}${sep}${overrides[key]}`; }
    if (CONFIG_RULE.re.test(`${key}=${value}`) && !CONFIG_RULE.ok(CONFIG_RULE.re.exec(`${key}=${value}`))) {
      const env = /lambda/i.test(key) ? (/key/i.test(key) ? 'LT_ACCESS_KEY' : 'LT_USERNAME') : ENV_NAME(`${m.to.name}_${key}`);
      report.secrets.push({ file, what: key, now: `env:${env}` });
      return `${lead}${key}${sep}env:${env}`;
    }
    if (/lambda/i.test(key) && /user ?name/i.test(key) && value.trim()) {
      report.secrets.push({ file, what: key, now: 'env:LT_USERNAME' });
      return `${lead}${key}${sep}env:LT_USERNAME`;
    }
    // the source client's servers, users and ids are not the new client's: emptied (listed in the report)
    if (m.blankValue(key, value)) { report.blanked.push({ file, key }); return `${lead}${key}${sep}`; }
    return `${lead}${key}${sep}${value.replace(new RegExp(m.from.name, 'gi'), (w) => caseLike(w, m.to.name))}`;
  });
  const missing = Object.keys(overrides).filter((k) => !done.has(k));
  if (missing.length) out.push('', `# Added by Mobile Automation Agent for ${m.to.name}`, ...missing.map((k) => `${k} = ${overrides[k]}`));
  return out.join('\n');
}

/** Field declaration (annotations + field) of a page object, by field name. */
function fieldBlock(src, name) {
  const re = new RegExp(`((?:[ \\t]*@[^\\n]*\\n)+)([ \\t]*private static WebElement ${name};)`);
  const r = re.exec(src);
  return r ? `${r[1]}${r[2]}` : null;
}
const getterField = (g) => g.replace(/^get/, '');

/** XPath alternatives for a repository element, in the copied framework's @FindBy form. */
function xpathOf(el) {
  if (!el) return null;
  const lit = (v) => (v.includes('\'') ? `"${v}"` : `'${v}'`);
  const alts = [];
  for (const s of el.strategies || []) {
    if (s.broken) continue;
    if (s.strategy === 'accessibilityId') alts.push(`//*[@content-desc=${lit(s.value)}]`);
    else if (s.strategy === 'id') alts.push(`//*[@resource-id=${lit(s.value)}]`);
    else if (s.strategy === 'xpath') alts.push(s.value);
  }
  return alts.length ? [...new Set(alts)].join(' | ') : null;
}
const jstr = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The new client's CommonPageObj: what the copied base classes use from it, plus the login screen. */
function commonPageObj(m, sourceSrc, used, login, report) {
  const kept = [];
  for (const g of used.pageObj) {
    const f = getterField(g);
    const b = fieldBlock(sourceSrc, f) || fieldBlock(sourceSrc, f[0].toLowerCase() + f.slice(1));
    if (b) kept.push(`    @Getter\n${b.replace(/^\s*@Getter\s*\n/m, '')}`.replace(/@Getter\n(\s*)@Getter\n/, '@Getter\n$1'));
    else report.notes.push(`CommonPageObj.${g}() is used by the copied base classes but was not found in the source; it was not added.`);
  }
  const loginField = (name, el, what) => {
    const xp = xpathOf(el);
    if (!xp) { report.todo.push(`${what}: no locator recorded yet — record the Login screen, then create the project again or add it to CommonPageObj.`); return `    /** ${what} — NO LOCATOR YET */\n    @Getter\n    @FindBy(xpath = "//*[@content-desc='__not_recorded__']")\n    private static WebElement ${name};`; }
    return `    /** ${what} (recorded on the ${m.to.name} app: "${el.name}" on ${el.screen}) */\n    @Getter\n    @FindBy(xpath = ${jstr(xp)})\n    private static WebElement ${name};`;
  };
  return `package framework.${m.to.name}Framework.common.pageObject;

import initializers.AppPageInit;
import io.appium.java_client.pagefactory.AndroidFindBy;
import io.appium.java_client.pagefactory.AppiumFieldDecorator;
import io.appium.java_client.pagefactory.iOSXCUITFindBy;
import lombok.Getter;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.FindBy;
import org.openqa.selenium.support.PageFactory;

/**
 * Elements shared by all ${m.to.name} screens. Created by Mobile Automation Agent from the ${m.from.name} framework's
 * CommonPageObj: the elements the framework's own classes use are kept, the login elements are ${m.to.name}'s.
 */
public class CommonPageObj extends AppPageInit {

    public CommonPageObj() {
        PageFactory.initElements(new AppiumFieldDecorator(driver), this);
    }

    // ---- used by the framework's base classes (copied from ${m.from.name})
${kept.join('\n\n')}

    // ---- ${m.to.name} login
${loginField('mobileNumberField', login.user, 'Mobile number field')}

${loginField('pinField', login.secret, 'PIN field')}

${loginField('signInButton', login.submit, 'Sign in button')}

${loginField('homeScreen', login.home, 'An element only the Home screen shows (login succeeded)')}
}
`;
}

/** The new client's CommonFeature: fields the base classes use + the login with OTP. */
function commonFeature(m, sourceSrc, used, report) {
  const fields = [];
  for (const f of used.feature) {
    const r = new RegExp(`^\\s*public static [^;(]*\\b${f}\\b\\s*=[^;]*;.*$`, 'm').exec(sourceSrc);
    if (r) fields.push(r[0].replace(/^\s*/, '    '));
    else report.notes.push(`CommonFeature.${f} is used by the copied base classes but is not a simple field in the source; it was not added.`);
  }
  return `package framework.${m.to.name}Framework.common.features;

import framework.${m.to.name}Framework.common.pageObject.CommonPageObj;
import initializers.TestInit;
import propertyManagement.EnvironmentConfig;
import utils.CommonUtils;
import utils.OtpFlow;

import static utils.MobileDriverUtility.*;

/**
 * Business steps shared by all ${m.to.name} tests. Created by Mobile Automation Agent in the ${m.from.name} framework's style.
 */
public class CommonFeature extends CommonPageObj {

${fields.join('\n')}

    /**
     * Logs in with the mobile number and PIN. A one-time code is entered only when the screen after "Sign in" is
     * recognised as the OTP screen; the code is never written to the log or the report.
     *
     * @param msisdn mobile number of the test user
     * @param pin    PIN of the test user (from TestData: an env: reference, never the value itself)
     */
    public static void Consumerlogin(String msisdn, String pin) {
        try {
            if (isDisplayed(getHomeScreen(), 3)) {
                TestInit.afterLogin = true;
                return;
            }
            setText(getMobileNumberField(), msisdn, "Mobile number");
            setText(getPinField(), pin, "PIN");
            hideKeyboard();
            OtpFlow.rememberCurrent(msisdn);
            clickOnElement(getSignInButton(), "Sign in");
            OtpFlow.enterIfAsked(msisdn);
            if (isDisplayed(getHomeScreen(), 30)) {
                System.out.println("Logged in successfully");
                TestInit.afterLogin = true;
                TestInit.MobileNumber = msisdn;
            } else {
                CommonUtils.captureScreenMobile(TestInit.pNode, "Login did not reach the Home screen");
                TestInit.sessionErrors = true;
            }
        } catch (Exception e) {
            e.printStackTrace();
            TestInit.sessionErrors = true;
        }
    }
}
`;
}

const AGENT_SUPPORT = `package utils;

import com.mobileagent.runtime.healing.LiveHealer;
import io.appium.java_client.AppiumBy;
import io.appium.java_client.AppiumDriver;
import java.time.Duration;
import java.util.regex.Pattern;
import org.openqa.selenium.By;
import org.openqa.selenium.OutputType;
import org.openqa.selenium.WebDriverException;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.WebDriverWait;
import org.testng.ITestResult;
import org.testng.Reporter;

/**
 * Added by Mobile Automation Agent:
 *  - resolve(): settings may hold "env:NAME" instead of a secret; the value is read from that environment variable
 *  - mask(): PINs, passwords and one-time codes are never written to the log or the report
 *  - heal*(): when an element is not found, the agent's self-healing looks for it on the current screen. Only a
 *    confident match on a non-sensitive element is used (never pay/confirm/OTP); every attempt is recorded under
 *    target/healing for a person to approve or reject. Phase 2: off unless -Dhealing.enabled=true.
 */
public final class AgentSupport {

    private static final Pattern SECRET = Pattern.compile("pin|password|passcode|otp|cvv|secret", Pattern.CASE_INSENSITIVE);

    private AgentSupport() {
    }

    public static String resolve(String value) {
        if (value != null && value.startsWith("env:")) {
            String v = System.getenv(value.substring(4).trim());
            return v == null ? "" : v;
        }
        return value;
    }

    public static String mask(String text, String fieldDescription) {
        return fieldDescription != null && SECRET.matcher(fieldDescription).find() ? "******" : text;
    }

    /** Tap the element named like the step, found again by self-healing. True when it was healed and tapped. */
    public static boolean healTap(String name, Exception cause) {
        WebElement e = heal(name, "tap", cause);
        if (e == null) {
            return false;
        }
        e.click();
        return true;
    }

    /** Type into the field named like the step, found again by self-healing. True when it was healed. */
    public static boolean healType(String name, String text, Exception cause) {
        WebElement e = heal(name, "type", cause);
        if (e == null) {
            return false;
        }
        e.click();
        e.clear();
        e.sendKeys(text);
        return true;
    }

    private static WebElement heal(String name, String action, Exception cause) {
        if ("false".equalsIgnoreCase(System.getProperty("healing.enabled", "false")) || name == null) {
            return null;
        }
        AppiumDriver driver = MobileDriverUtility.getActiveDriver();
        if (driver == null) {
            return null;
        }
        try {
            String source = driver.getPageSource();
            byte[] shot = null;
            try {
                shot = driver.getScreenshotAs(OutputType.BYTES);
            } catch (WebDriverException e) {
                shot = null;
            }
            ITestResult r = Reporter.getCurrentTestResult();
            LiveHealer.Outcome o = LiveHealer.attempt(name, action, source, shot, cause.getClass().getSimpleName(), "",
                r == null ? "" : r.getMethod().getMethodName());
            if (!o.healed()) {
                System.out.println("[HEALING] not healed '" + name + "': " + o.explanation + " (record: " + o.record + ")");
                return null;
            }
            By by = toBy(o.strategy, o.value);
            WebElement e = new WebDriverWait(driver, Duration.ofSeconds(5)).until(d -> d.findElements(by).stream().filter(WebElement::isDisplayed).findFirst().orElse(null));
            System.out.println("[HEALING] SELF-HEALED '" + name + "' with " + by + " (confidence " + Math.round(o.confidence * 100)
                + "%). Review it in the agent's Self-healing page (record: " + o.record + ")");
            return e;
        } catch (RuntimeException e) {
            System.out.println("[HEALING] skipped for '" + name + "': " + e.getMessage());
            return null;
        }
    }

    private static By toBy(String strategy, String value) {
        switch (strategy) {
            case "accessibilityId": return AppiumBy.accessibilityId(value);
            case "id": return AppiumBy.id(value);
            case "androidUiAutomator": return AppiumBy.androidUIAutomator(value);
            default: return AppiumBy.xpath(value);
        }
    }
}
`;

/** Hooks added to the copied element utilities. Each returns the changed text, or null when its anchor is missing. */
/**
 * Add a healing call to a helper method, recognised by its STRUCTURE (any parameter names): the method
 * `public static void <name>(WebElement a, String b[, String c])`; the call goes into the LAST catch inside it that
 * catches NoSuchElementException — after the framework's own retries have failed. Returns null when not found.
 * @param call (params, exVar) => Java statement text, e.g. AgentSupport.healTap(elementName, e)
 */
function hookHelper(t, name, arity, call) {
  const sig = new RegExp(`public\\s+static\\s+void\\s+${name}\\s*\\(\\s*WebElement\\s+(\\w+)\\s*,\\s*String\\s+(\\w+)${arity === 3 ? '\\s*,\\s*String\\s+(\\w+)' : ''}\\s*\\)\\s*\\{`);
  const m = sig.exec(t); if (!m) return null;
  const params = m.slice(1, arity + 1);
  // the method body: from its "{" to the matching "}"
  let depth = 0; let end = -1;
  for (let k = m.index + m[0].length - 1; k < t.length; k++) { if (t[k] === '{') depth++; else if (t[k] === '}') { depth--; if (!depth) { end = k; break; } } }
  if (end < 0) return null;
  const body = t.slice(m.index, end);
  const catches = [...body.matchAll(/catch\s*\(([^)]*\bNoSuchElementException\b[^)]*?)\s+(\w+)\s*\)\s*\{/g)];
  if (!catches.length) return null;
  const last = catches[catches.length - 1];
  const at = m.index + last.index + last[0].length;
  return `${t.slice(0, at)}\n            if (${call(params, last[2])}) {\n                return;\n            }${t.slice(at)}`;
}

const PATCHES = [
  { file: 'utils/MobileDriverUtility.java', what: 'self-healing when a tap finds no element (clickOnElement)', marker: 'AgentSupport.healTap(',
    apply: (t) => hookHelper(t, 'clickOnElement', 2, ([, desc], ex) => `AgentSupport.healTap(${desc}, ${ex})`) },
  { file: 'utils/MobileDriverUtility.java', what: 'self-healing when typing finds no field (setText)', marker: 'AgentSupport.healType(',
    apply: (t) => hookHelper(t, 'setText', 3, ([, text, desc], ex) => `AgentSupport.healType(${desc}, ${text}, ${ex})`) },
  { file: 'utils/MobileDriverUtility.java', what: 'PIN/OTP values are not written to the log or report (setText)', marker: 'AgentSupport.mask(',
    apply: (t) => {
      // inside setText(WebElement x, String text, String desc): every log/report line that prints `text` prints it masked
      const m = /public\s+static\s+void\s+setText\s*\(\s*WebElement\s+\w+\s*,\s*String\s+(\w+)\s*,\s*String\s+(\w+)\s*\)\s*\{/.exec(t);
      if (!m) return null;
      let depth = 0; let end = -1;
      for (let k = m.index + m[0].length - 1; k < t.length; k++) { if (t[k] === '{') depth++; else if (t[k] === '}') { depth--; if (!depth) { end = k; break; } } }
      if (end < 0) return null;
      const [, text, desc] = m; let n = 0;
      const body = t.slice(m.index, end).split('\n').map((line) => (/(println|print|info|log|debug|pass|warn)\s*\(/.test(line)
        ? line.replace(new RegExp(`\\+\\s*${text}\\s*\\+`, 'g'), () => { n++; return `+ AgentSupport.mask(${text}, ${desc}) +`; }) : line)).join('\n');
      return n ? t.slice(0, m.index) + body + t.slice(end) : null;
    } },
  { file: 'utils/OtpApiClient.java', what: 'the one-time code is not printed', marker: 'OTP fetched from API");',
    apply: (t) => (/System\.out\.println\("OTP fetched from API: " \+ otp\);/.test(t) ? t.replace(/System\.out\.println\("OTP fetched from API: " \+ otp\);/, 'System.out.println("OTP fetched from API");') : null) },
  ...['TestData', 'MobileProperties', 'ProjectProperties'].map((c) => ({ file: `propertyManagement/${c}.java`, what: `env:NAME values in settings are read from the environment (${c})`, marker: 'AgentSupport.resolve(',
    apply: (t) => (/return properties\.getProperty\((\w+)\);/.test(t) ? t.replace(/return properties\.getProperty\((\w+)\);/g, 'return utils.AgentSupport.resolve(properties.getProperty($1));') : null) })),
];

/**
 * @param o.sourceRoot  the framework to copy (read only)
 * @param o.from        { name: 'Acme', env: 'acme' }     (name as in framework.<name>Framework, env as in tests.<env>)
 * @param o.to          { name: 'Globex', env: 'globex' }
 * @param o.product     build/product key of the app (e.g. 'consumer')
 * @param o.app         { package, activity, appId, deviceName, deviceVersion }
 * @param o.otp         { url, field } or null
 * @param o.login       { user, secret, submit, home } repository elements, and o.loginData { msisdn, pin (env:NAME) }
 * @returns {{ files: [{path, content}|{path, copy}], report }}
 */
function cloneFramework(o) {
  const src = o.sourceRoot; const m = { from: o.from, to: o.to };
  const report = { copied: 0, skipped: [], secrets: [], blanked: [], patched: [], notes: [], todo: [] };
  const files = [];
  const javaRoot = 'src/test/java';
  const fwDir = `${javaRoot}/framework`;
  const isSourceAppCode = (rel) => rel.startsWith(`${javaRoot}/tests/`) || rel.startsWith(`${fwDir}/`);
  const hostLike = (v) => /https?:\/\/|\b\d{1,3}(\.\d{1,3}){3}\b|\.xlsx\b|\.apk\b|^lt:\/\//i.test(v);
  m.blankValue = (key, value) => !!value.trim() && (new RegExp(m.from.name, 'i').test(value) || hostLike(value.trim()) || /tenant|device ?id|udid|serviceName|db\.username|excel/i.test(key));

  const resources = 'src/test/resources';
  const keepRes = (rel) => {
    const r = rel.slice(resources.length + 1);
    if (/^(AppData|TestCases|Testcases_Excel)\//i.test(r) || /\.DS_Store$/.test(r) || /^testngXml\//.test(r)) return false;
    if (/^Config\/ProjectProperty\//.test(r)) return new RegExp(`^Config/ProjectProperty/${m.from.env}\\.project\\.properties$`, 'i').test(r);
    if (/^Config\/(TestCases|TestData)\.properties$/.test(r)) return false;
    if (/^messages_/.test(r)) return false;
    return true;
  };

  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(src, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) walk(rel); continue; }
      if (!dir) { if (e.name === 'pom.xml') files.push({ path: rel, content: pom(fs.readFileSync(path.join(src, rel), 'utf8')) }); else report.skipped.push(rel); continue; }
      if (rel.startsWith(`${javaRoot}/`)) {
        if (isSourceAppCode(rel)) continue;
        if (!/\.java$/.test(rel)) continue;
        files.push({ path: rel, content: transformJava(fs.readFileSync(path.join(src, rel), 'utf8'), m, report, rel) }); report.copied++;
      } else if (rel.startsWith(`${resources}/`)) {
        if (!keepRes(rel)) { report.skipped.push(rel); continue; }
        let out = rel.replace(new RegExp(`/${m.from.env}\\.project\\.properties$`, 'i'), `/${m.to.env}.project.properties`);
        if (/\.properties$/i.test(rel)) {
          const ov = /MobileProperty\/android/.test(rel) ? mobileOverrides(o, m) : /\.project\.properties$/.test(rel) ? projectOverrides(o) : /test-config/.test(rel) ? { env: m.to.env } : {};
          files.push({ path: out, content: transformProps(fs.readFileSync(path.join(src, rel), 'utf8'), m, ov, report, out) });
        } else files.push({ path: out, copy: path.join(src, rel) });
        report.copied++;
      } else report.skipped.push(rel);
    }
  };
  walk('');

  // what the copied base classes use from CommonPageObj / CommonFeature
  const used = { pageObj: new Set(), feature: new Set() };
  for (const f of files) {
    if (!f.content || !f.path.endsWith('.java')) continue;
    const code = f.content.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const r of code.matchAll(/CommonPageObj\.(get\w+)\(/g)) used.pageObj.add(r[1]);
    for (const r of code.matchAll(/CommonFeature\.(\w+)\b(?!\s*\()/g)) used.feature.add(r[1]);
    for (const r of code.matchAll(/import static framework\.\w+\.common\.features\.CommonFeature\.(\w+);/g)) used.feature.add(r[1]);
  }
  const srcCommon = (p) => { try { return fs.readFileSync(path.join(src, fwDir, `${m.from.name}Framework`, 'common', p), 'utf8'); } catch { return ''; } };
  const base = `${fwDir}/${m.to.name}Framework/common`;
  files.push({ path: `${base}/pageObject/CommonPageObj.java`, content: commonPageObj(m, srcCommon('pageObject/CommonPageObj.java'), used, o.login || {}, report) });
  files.push({ path: `${base}/features/CommonFeature.java`, content: commonFeature(m, srcCommon('features/CommonFeature.java'), used, report) });
  // folders the generator writes into
  files.push({ path: `${fwDir}/${m.to.name}Framework/pageObjects/package-info.java`, content: `/** ${m.to.name} screen elements (one class per screen). */\npackage framework.${m.to.name}Framework.pageObjects;\n` });
  files.push({ path: `${fwDir}/${m.to.name}Framework/features/package-info.java`, content: `/** ${m.to.name} business steps (one class per screen). */\npackage framework.${m.to.name}Framework.features;\n` });

  // additions: AgentSupport, OtpFlow, patches
  files.push({ path: `${javaRoot}/utils/AgentSupport.java`, content: AGENT_SUPPORT });
  files.push({ path: `${javaRoot}/utils/OtpFlow.java`, content: otpFlowJava('', { pkg: 'utils', imports: ['propertyManagement.TestData'], data: 'TestData.getProperty', driver: 'MobileDriverUtility.getActiveDriver()' }) });
  for (const p of PATCHES) {
    const f = files.find((x) => x.path === `${javaRoot}/${p.file}`);
    const changed = f && f.content ? p.apply(f.content) : null;
    if (changed) { f.content = changed; report.patched.push(`${p.file}: ${p.what}`); } else report.notes.push(`Not added (the expected code was not found in ${p.file}): ${p.what}`);
  }

  // new client's own data files
  const L = o.loginData || {};
  files.push({ path: `${resources}/Config/TestCases.properties`, content: `# ${m.to.name} test-case ids and their descriptions (copied exactly from the test-case file by Mobile Automation Agent)\n` });
  files.push({ path: `${resources}/Config/TestData.properties`, content: [`# ${m.to.name} test data. Secrets are env:NAME references (the value is read from that environment variable).`,
    `login.msisdn = ${L.msisdn || ''}`, `login.pin = ${L.pin || ''}`, `login.otpUrl = ${(o.otp && o.otp.url) || ''}`, `login.otpField = ${(o.otp && o.otp.field) || 'otp'}`, ''].join('\n') });
  files.push({ path: `${resources}/messages_en_QA.properties`, content: 'True = True\nFalse = False\n' });
  files.push({ path: `${resources}/testngXml/ALL.${m.to.name}.Consumer.xml`, content: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE suite SYSTEM "http://testng.org/testng-1.0.dtd">\n<!-- ${m.to.name}: the generated tests are listed in AGENT.Generated.xml -->\n<suite name="${m.to.name} Consumer" verbose="2" parallel="none">\n    <suite-files>\n        <suite-file path="AGENT.Generated.xml"/>\n    </suite-files>\n</suite>\n` });
  files.push({ path: 'AGENT_CHANGES.md', content: changesMd(m, report, o) });
  files.push({ path: '.gitignore', content: 'target/\nreports/\nlogs/\n*.log\n' });
  return { files, report };
}

function pom(text) {
  let t = text;
  if (!t.includes(RUNTIME.artifactId)) {
    t = t.replace(/<\/dependencies>/, `    <!-- self-healing from Mobile Automation Agent (kept in lib-repo/ inside this project) -->\n        <dependency><groupId>${RUNTIME.groupId}</groupId><artifactId>${RUNTIME.artifactId}</artifactId><version>${RUNTIME.version}</version></dependency>\n    </dependencies>`);
    const repo = `<repository><id>project-lib</id><name>Libraries kept inside this project</name><url>file:///\${project.basedir}/lib-repo</url></repository>`;
    t = /<repositories>/.test(t) ? t.replace(/<repositories>/, `<repositories>\n        ${repo}`) : t.replace(/<dependencies>/, `<repositories>\n        ${repo}\n    </repositories>\n\n    <dependencies>`);
  }
  return t;
}

function mobileOverrides(o, m) {
  const a = o.app || {}; const p = `${m.to.env}.${o.product || 'consumer'}`;
  return { 'device.name': a.deviceName || '', 'device.version': a.deviceVersion || '', lambdaTest: 'true', 'project.name': m.to.name,
    [`${p}.app.package`]: a.package || '', [`${p}.app.activity`]: a.activity || '', [`${p}.application.name`]: '', [`${p}.lambdaTest.app`]: a.appId || '',
    'lambdaTest.username': 'env:LT_USERNAME', 'lambdaTest.accessKey': 'env:LT_ACCESS_KEY' };
}
function projectOverrides(o) {
  const u = (o.otp && o.otp.url) || '';
  return { 'otp.api.baseUrl': u.replace(/\/?\{mobile\}.*$/, '') };
}

function changesMd(m, r, o) {
  return `# ${m.to.name} project — created from the ${m.from.name} framework

Created by Mobile Automation Agent from \`${o.sourceRoot}\` (read only, not changed).

- Same base classes, utilities and reporting as ${m.from.name}; packages \`framework.${m.from.name}Framework\` → \`framework.${m.to.name}Framework\`, \`tests.${m.from.env}\` → \`tests.${m.to.env}\`.
- ${m.from.name}'s own screens, features and tests are not copied (they are another app). ${m.to.name}'s are generated into \`framework/${m.to.name}Framework/pageObjects\`, \`features\` and \`tests/${m.to.env}\`.
- \`CommonPageObj\` / \`CommonFeature\` are ${m.to.name}'s: the elements the base classes use are kept, the login is ${m.to.name}'s (one-time code only on the OTP screen).

## Added
${r.patched.map((x) => `- ${x}`).join('\n') || '- none'}
- \`utils/AgentSupport.java\` (env: settings, masking of PIN/OTP in logs, self-healing) and \`utils/OtpFlow.java\`.

## Secrets taken out (set these environment variables)
${r.secrets.map((x) => `- \`${x.file}\` ${x.what} → ${x.now}`).join('\n') || '- none'}

## ${m.from.name} values emptied (fill in ${m.to.name}'s when needed)
${r.blanked.map((x) => `- \`${x.file}\` ${x.key}`).join('\n') || '- none'}

## To do
${r.todo.map((x) => `- ${x}`).join('\n') || '- nothing'}
${r.notes.length ? `\n## Notes\n${r.notes.map((x) => `- ${x}`).join('\n')}\n` : ''}`;
}

/**
 * Opt-in: add the same self-healing / masking / env: hooks to an EXISTING framework in place (a person asked for it).
 * Each changed file keeps a one-time copy as <file>.agent-backup. Hooks whose expected code is not found are skipped
 * and reported — nothing is guessed.
 * @returns {{ patched: string[], skipped: string[], added: string[], backups: string[] }}
 */
function addHealing(root) {
  const javaRoot = path.join(root, 'src', 'test', 'java');
  const out = { patched: [], skipped: [], added: [], backups: [] };
  const write = (file, text) => {
    const backup = `${file}.agent-backup`;
    if (fs.existsSync(file) && !fs.existsSync(backup)) { fs.copyFileSync(file, backup); out.backups.push(path.relative(root, backup)); }
    fs.writeFileSync(file, text);
  };
  const support = path.join(javaRoot, 'utils', 'AgentSupport.java');
  for (const p of PATCHES.filter((x) => !/OtpApiClient/.test(x.file))) {
    const file = path.join(javaRoot, ...p.file.split('/'));
    if (!fs.existsSync(file)) { out.skipped.push(`${p.file}: ${p.what} (file not found)`); continue; }
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(p.marker)) { out.patched.push(`${p.file}: ${p.what} (already there)`); continue; }
    const changed = p.apply(text);
    if (!changed) { out.skipped.push(`${p.file}: ${p.what} (the expected code was not found)`); continue; }
    write(file, changed); out.patched.push(`${p.file}: ${p.what}`);
  }
  if (out.patched.length && !fs.existsSync(support)) { fs.mkdirSync(path.dirname(support), { recursive: true }); fs.writeFileSync(support, AGENT_SUPPORT); out.added.push('src/test/java/utils/AgentSupport.java'); }
  const pomFile = path.join(root, 'pom.xml');
  if (out.patched.length && fs.existsSync(pomFile)) {
    const t = fs.readFileSync(pomFile, 'utf8'); const n = pom(t);
    if (n !== t) { write(pomFile, n); out.patched.push('pom.xml: the agent\'s self-healing library (lib-repo/ inside the project)'); }
  }
  return out;
}

/**
 * 0.10.4: copy a framework that is NOT laid out as framework/<Name>Framework (no src/test/java/framework/<Name>Framework/common). Nothing is
 * renamed (the agent cannot know which names belong to the old client); the base classes, utilities, settings and build
 * file are copied, the other client's test classes (any class with @Test), TestNG suites, apps and test-data workbooks
 * are left out, and secrets/hosts in settings are taken out the same way as the full copy. The agent then reads the copy
 * like any team framework and writes the new client's tests in its style. Self-healing is not added (phase 2).
 * @param o.sourceRoot the framework to copy (read only)
 * @param o.from { name }  the source client
 * @param o.to   { name }  the new client
 */
function copyFrameworkAsIs(o) {
  const src = o.sourceRoot;
  const low = (n) => String(n).toLowerCase().replace(/[^a-z0-9]/g, '');
  const m = { from: { name: String(o.from.name).replace(/[^\w]/g, ''), env: low(o.from.name) }, to: { name: String(o.to.name).replace(/[^\w]/g, ''), env: low(o.to.name) } };
  const hostLike = (v) => /https?:\/\/|\b\d{1,3}(\.\d{1,3}){3}\b|\.xlsx\b|\.apk\b|^lt:\/\//i.test(v);
  m.blankValue = (key, value) => !!value.trim() && ((m.from.name && new RegExp(m.from.name, 'i').test(value)) || hostLike(value.trim()) || /tenant|device ?id|udid|serviceName|db\.username|excel/i.test(key));
  const NO_RENAME = { from: { name: "\u0000", env: "\u0000" }, to: m.to };   // code: only secrets are taken out
  const report = { copied: 0, skipped: [], secrets: [], blanked: [], patched: [], notes: [], todo: [], leftOutTests: [] };
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(src, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name) || e.name === 'lib-repo') walk(rel); continue; }
      const abs = path.join(src, rel);
      if (/\.(apk|aab|ipa|xlsx?|csv|log|agent-backup)$/i.test(e.name) || e.name === '.DS_Store') { report.skipped.push(rel); continue; }
      if (/\.java$/.test(e.name)) {
        const t = fs.readFileSync(abs, 'utf8');
        if (/@Test\b/.test(t)) { report.leftOutTests.push(rel); continue; }
        files.push({ path: rel, content: transformJava(t, NO_RENAME, report, rel) }); report.copied++; continue;
      }
      if (/\.xml$/i.test(e.name) && /<suite\b/.test(fs.readFileSync(abs, 'utf8').slice(0, 4000))) { report.skipped.push(rel); continue; }
      if (/\.properties$/i.test(e.name)) { files.push({ path: rel, content: transformProps(fs.readFileSync(abs, 'utf8'), m, {}, report, rel) }); report.copied++; continue; }
      files.push({ path: rel, copy: abs }); report.copied++;
    }
  };
  walk('');
  // a test class that the framework code itself uses (an import of it, or of its package) is kept, or the copy would
  // not compile; repeated until stable, because a kept test class may use other test classes
  const fqcn = (rel, text) => { const p = /^\s*package\s+([\w.]+)\s*;/m.exec(text); return `${p ? `${p[1]}.` : ''}${path.basename(rel, '.java')}`; };
  const importsOf = (text) => [...text.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+?)(?:\.\*)?\s*;/gm)].map((r) => r[1]);
  const out = report.leftOutTests.map((rel) => { const text = fs.readFileSync(path.join(src, rel), 'utf8'); return { rel, text, name: fqcn(rel, text) }; });
  report.keptTests = [];
  for (let changed = true; changed;) {
    changed = false;
    const used = new Set(files.filter((x) => x.content && x.path.endsWith('.java')).flatMap((x) => importsOf(x.content)));
    for (let i = out.length - 1; i >= 0; i--) {
      const g = out[i].name; const pkg = g.replace(/\.\w+$/, '');
      if (![...used].some((u) => u === g || u.startsWith(`${g}.`) || u === pkg)) continue;
      files.push({ path: out[i].rel, content: transformJava(out[i].text, NO_RENAME, report, out[i].rel) });
      report.keptTests.push(out[i].rel); report.copied++; out.splice(i, 1); changed = true;
    }
  }
  report.leftOutTests = out.map((x) => x.rel);
  if (!files.some((x) => x.path === 'pom.xml' || /^build\.gradle(\.kts)?$/.test(x.path))) throw new Error(`${o.from.name}'s project has no pom.xml or build.gradle at the top, so it cannot be copied as a project. Choose the folder that holds the build file.`);
  report.todo.push(`Fill in ${o.to.name}'s app, device and server values in the emptied settings (listed in AGENT_CHANGES.md).`);
  if (report.leftOutTests.length) report.todo.push(`${report.leftOutTests.length} test class(es) of ${o.from.name} were left out; ${o.to.name}'s tests are generated by the agent in the same style.`);
  const list = (a, fmt, none) => (a.length ? a.map(fmt).join('\n') : none);
  files.push({ path: 'AGENT_CHANGES.md', content: [
    `# ${o.to.name} project — copied from the ${o.from.name} framework`, '',
    `Created by Mobile Automation Agent from \`${src}\` (read only, not changed). This framework has no framework/<Name>Framework folder,`,
    'so it was copied as it is: same folders, packages, base classes, utilities and settings. Nothing was renamed.', '',
    `## Left out (they belong to ${o.from.name}'s app)`,
    list(report.leftOutTests, (x) => `- \`${x}\` (test class)`, '- no test classes'),
    '', '## Kept although they hold tests (the framework code uses them)',
    list(report.keptTests, (x) => `- \`${x}\``, '- none'),
    list(report.skipped, (x) => `- \`${x}\``, ''), '',
    '## Secrets taken out (set these environment variables)',
    list(report.secrets, (x) => `- \`${x.file}\` ${x.what} → ${x.now}`, '- none'), '',
    `## ${o.from.name} values emptied (fill in ${o.to.name}'s)`,
    list(report.blanked, (x) => `- \`${x.file}\` ${x.key}`, '- none'), ''].join('\n') });
  return { files, report };
}

/** Write the copy into a new or empty folder (never overwrites). */
function writeClone(targetDir, result) {
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length) throw new Error(`The folder ${targetDir} is not empty. Choose an empty folder — the agent never overwrites existing files.`);
  for (const f of result.files) {
    const p = path.join(targetDir, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (f.copy) fs.copyFileSync(f.copy, p, fs.constants.COPYFILE_EXCL); else fs.writeFileSync(p, f.content, { flag: 'wx' });
  }
  return result.files.length;
}

/** The source framework's learned style, for the copy (same shapes; packages, prefix and login are the new client's). */
function inheritStyle(style, m, loginStatement) {
  const s = JSON.parse(JSON.stringify(style)
    .replace(new RegExp(`framework\\.${m.from.name}Framework`, 'g'), `framework.${m.to.name}Framework`)
    .replace(new RegExp(`tests\\.${m.from.env}\\b`, 'g'), `tests.${m.to.env}`));
  s.source = 'inherited'; s.inheritedFrom = m.from.name;
  if (s.naming && s.naming.prefix === m.from.name) s.naming.prefix = m.to.name;
  // the source client's own classes are not in the copy
  s.imports = Object.fromEntries(Object.entries(s.imports || {}).filter(([k, v]) => !new RegExp(`^${m.from.name}`).test(k) && !/\.(pageObjects|features)\./.test(v)));
  if (s.messages) s.messages.otherLanguages = [];
  s.login = { statement: loginStatement, staticImport: `framework.${m.to.name}Framework.common.features.CommonFeature.*`, inherited: true };
  // added to the copy: OTP entry only on the OTP screen (utils/OtpFlow) and self-healing in the tap/type helpers
  s.otp = { fqn: 'utils.OtpFlow', call: 'OtpFlow.enterIfAsked(TestData.getProperty("login.msisdn"))' };
  s.healing = true;
  if (s.imports && !s.imports.TestData && s.testData) s.imports.TestData = 'propertyManagement.TestData';
  return s;
}

module.exports = { addHealing, cloneFramework, copyFrameworkAsIs, writeClone, inheritStyle, transformJava, transformProps, PATCHES };
