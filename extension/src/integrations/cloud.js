'use strict';
/**
 * Cloud device services (LambdaTest, BrowserStack, Sauce Labs) — chunk C42.
 * - Logins: the username is kept in client.json, the access key ONLY in VS Code's secret storage
 *   (Windows Credential Manager / macOS Keychain). It is handed to a test run as environment variables,
 *   never written to a file or put on the Maven command line.
 * - Check a login, upload the app (APK/IPA) and list devices through each provider's public REST API.
 * - For a run: environment variables + -D settings that point an agent-created framework at the cloud.
 * Pure Node (fetch injectable) so it is unit-testable.
 */
const fs = require('fs');
const path = require('path');
const { httpFetch } = require('../core/http');

const SAUCE_REGIONS = ['us-west-1', 'us-east-4', 'eu-central-1'];

const PROVIDERS = {
  lambdatest: {
    id: 'lambdatest', name: 'LambdaTest',
    env: { user: 'LT_USERNAME', key: 'LT_ACCESS_KEY' },
    hub: () => 'https://mobile-hub.lambdatest.com/wd/hub',
    check: () => 'https://api.lambdatest.com/automation/api/v1/builds?limit=1',
    upload: () => ({ url: 'https://manual-api.lambdatest.com/app/upload/realDevice', field: 'appFile' }),
    appIdFrom: (j) => j.app_url || (j.app_id ? (String(j.app_id).startsWith('lt://') ? j.app_id : `lt://${j.app_id}`) : null),
    // Real-device list for the account (needs the login). Region 'us' lists the same models as the others.
    devices: () => 'https://mobile-api.lambdatest.com/mobile-automation/api/v1/list?region=us',
    parseDevices: (j) => (Array.isArray(j) ? j : []).map((d) => ({ name: d.deviceName, platform: /ios/i.test(d.platformName) ? 'ios' : 'android', version: String(d.platformVersion || ''), real: true })),
    dashboard: 'https://appautomation.lambdatest.com/build',
    keyHelp: 'LambdaTest → your profile picture (top right) → Account Settings → Password & Security → Access Key.',
    deviceHelp: 'Press "Load the device list" to pick one, or type the exact name LambdaTest shows (e.g. Galaxy S23).',
    vendorKey: 'lt:options',
  },
  browserstack: {
    id: 'browserstack', name: 'BrowserStack',
    env: { user: 'BROWSERSTACK_USERNAME', key: 'BROWSERSTACK_ACCESS_KEY' },
    hub: () => 'https://hub-cloud.browserstack.com/wd/hub',
    check: () => 'https://api-cloud.browserstack.com/app-automate/plan.json',
    upload: () => ({ url: 'https://api-cloud.browserstack.com/app-automate/upload', field: 'file' }),
    appIdFrom: (j) => j.app_url || null,
    devices: () => 'https://api-cloud.browserstack.com/app-automate/devices.json',
    parseDevices: (j) => (Array.isArray(j) ? j : []).map((d) => ({ name: d.device, platform: /ios/i.test(d.os) ? 'ios' : 'android', version: String(d.os_version || ''), real: d.realMobile !== false })),
    dashboard: 'https://app-automate.browserstack.com/dashboard',
    keyHelp: 'BrowserStack → App Automate → "Access Key" button at the top of the dashboard.',
    deviceHelp: 'Press "Load the device list" to pick one.',
    vendorKey: 'bstack:options',
  },
  saucelabs: {
    id: 'saucelabs', name: 'Sauce Labs',
    env: { user: 'SAUCE_USERNAME', key: 'SAUCE_ACCESS_KEY' },
    hub: (region) => `https://ondemand.${region}.saucelabs.com/wd/hub`,
    check: (region) => `https://api.${region}.saucelabs.com/v1/storage/files?per_page=1`,
    upload: (region) => ({ url: `https://api.${region}.saucelabs.com/v1/storage/upload`, field: 'payload' }),
    appIdFrom: (j) => (j.item && j.item.id ? `storage:${j.item.id}` : null),
    devices: (region) => `https://api.${region}.saucelabs.com/v1/rdc/devices`,
    parseDevices: (j) => (Array.isArray(j) ? j : []).map((d) => ({ name: d.name || d.descriptorId, platform: /ios/i.test(d.os) ? 'ios' : 'android', version: String(d.osVersion || ''), real: true })),
    dashboard: 'https://app.saucelabs.com/dashboard/tests',
    keyHelp: 'Sauce Labs → your account menu (top right) → User Settings → Access Key.',
    deviceHelp: 'Press "Load the device list" to pick one.',
    vendorKey: 'sauce:options',
  },
};

const COMMON_ANDROID = ['Galaxy S24', 'Galaxy S23', 'Galaxy S22', 'Galaxy A54', 'Pixel 8', 'Pixel 7', 'Pixel 6', 'OnePlus 11'];
const COMMON_IOS = ['iPhone 15', 'iPhone 14', 'iPhone 13', 'iPhone 12', 'iPad 10'];

function provider(id) {
  const p = PROVIDERS[id];
  if (!p) throw new Error(`Unknown cloud service "${id}". Choose LambdaTest, BrowserStack or Sauce Labs.`);
  return p;
}
const regionOf = (cfg) => (SAUCE_REGIONS.includes(cfg && cfg.region) ? cfg.region : SAUCE_REGIONS[0]);
const secretKey = (clientId, providerId) => `mobileAgent.cloud.${clientId}.${providerId}`;
const basic = (user, key) => `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}`;

/** Plain-language message for network failures (office VPN / proxy are the usual causes). */
function friendlyError(name, e) {
  const code = (e && e.cause && e.cause.code) || (e && e.code) || '';
  if (e && e.name === 'AbortError') return `${name} did not answer in time. Check your internet connection (the office proxy or VPN may block it).`;
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `${name} could not be found on the internet from this computer. Check your connection or proxy.`;
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return `The connection to ${name} was blocked by a security certificate problem — usually the office proxy (SSL inspection). Ask IT to allow ${name}, or try another network.`;
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/.test(code)) return `Could not reach ${name}. Check your internet connection, proxy or VPN.`;
  return `Could not reach ${name}: ${(e && e.message) || e}`;
}

async function cloudFetch(p, url, init, { timeoutMs = 15000, fetchImpl = httpFetch } = {}) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: ctl.signal });
  } catch (e) {
    throw new Error(friendlyError(p.name, e));
  } finally { clearTimeout(timer); }
}

function needLogin(cfg, key) {
  if (!cfg || !cfg.username) throw new Error('Enter your cloud username first.');
  if (!key) throw new Error('Enter your access key first (it is saved in VS Code\'s secure storage, not in a file).');
}

/** @returns {Promise<{ok, message}>} */
async function checkLogin(cfg, key, opts = {}) {
  const p = provider(cfg.provider);
  try { needLogin(cfg, key); } catch (e) { return { ok: false, message: e.message }; }
  try {
    const res = await cloudFetch(p, p.check(regionOf(cfg)), { headers: { Authorization: basic(cfg.username, key), Accept: 'application/json' } }, opts);
    if (res.status === 401 || res.status === 403) return { ok: false, message: `${p.name} did not accept this username and access key. ${p.keyHelp}` };
    if (!res.ok) return { ok: false, message: `${p.name} answered with an error (HTTP ${res.status}). Try again in a minute.` };
    return { ok: true, message: `Connected to ${p.name} as ${cfg.username}.` };
  } catch (e) { return { ok: false, message: e.message }; }
}

/** Upload an app build; returns the id to use as the "app" setting (lt://…, bs://…, storage:…). */
async function uploadApp(cfg, key, filePath, opts = {}) {
  const p = provider(cfg.provider); needLogin(cfg, key);
  const { url, field } = p.upload(regionOf(cfg));
  const form = new FormData();
  form.append(field, new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  form.append('name', path.basename(filePath));
  const res = await cloudFetch(p, url, { method: 'POST', headers: { Authorization: basic(cfg.username, key) }, body: form }, { timeoutMs: 15 * 60000, ...opts });
  let body = null; try { body = await res.json(); } catch { /* not json */ }
  if (res.status === 401 || res.status === 403) throw new Error(`${p.name} did not accept your username and access key.`);
  if (!res.ok) throw new Error(`${p.name} refused the upload (HTTP ${res.status})${body && (body.message || body.error) ? `: ${body.message || body.error}` : ''}.`);
  const appId = body && p.appIdFrom(body);
  if (!appId) throw new Error(`${p.name} accepted the file but did not return an app id. Check its app list on the website.`);
  return { appId, file: path.basename(filePath), platform: /\.ipa$/i.test(filePath) ? 'ios' : 'android', at: new Date().toISOString() };
}

/** Device list where the provider offers one; otherwise common names to choose from. */
/**
 * Whether the saved phone exists in the provider's list: { ok } or { ok:false, message, near } in plain words.
 * Emulators (real:false) and an empty list are not checked. Names compare without case; a version must match
 * when one is set.
 */
function matchDevice(devices, dev, providerName = 'The cloud service') {
  if (!dev || !dev.name || dev.real === false) return { ok: true };
  const plat = dev.platform === 'ios' ? 'ios' : 'android';
  const mine = (devices || []).filter((d) => d.platform === plat);
  if (!mine.length) return { ok: true };
  const norm = (x) => String(x || '').toLowerCase().replace(/\b(samsung|google|apple)\b/g, '').replace(/[^a-z0-9+]/g, '');
  const want = norm(dev.name); const ver = String(dev.version || '').trim();
  const same = mine.filter((d) => norm(d.name) === want);
  if (same.length && (!ver || same.some((d) => d.version === ver || d.version.split('.')[0] === ver.split('.')[0]))) {
    const exact = same.find((d) => d.name === dev.name);
    return exact ? { ok: true } : { ok: false, fix: { name: same[0].name }, message: `${providerName} calls this phone "${same[0].name}", not "${dev.name}".`, near: same };
  }
  const near = same.length ? same : mine.filter((d) => want && (norm(d.name).includes(want) || want.includes(norm(d.name).replace(/^galaxy/, ''))));
  const list = (near.length ? near : []).slice(0, 6).map((d) => `${d.name} (${plat === 'ios' ? 'iOS' : 'Android'} ${d.version})`).join(', ');
  const what = same.length ? `${same[0].name} is not offered with ${plat === 'ios' ? 'iOS' : 'Android'} ${ver}` : `${providerName} has no phone called "${dev.name}"${ver ? ` with ${plat === 'ios' ? 'iOS' : 'Android'} ${ver}` : ''}`;
  return { ok: false, near, message: `${what}.${list ? ` Choose one of: ${list}.` : ' Press "Load the device list" on the Cloud devices page and pick one.'}` };
}

async function listDevices(cfg, key, opts = {}) {
  const p = provider(cfg.provider);
  if (!p.devices) {
    return { live: false, devices: [...COMMON_ANDROID.map((name) => ({ name, platform: 'android', version: '', real: true })), ...COMMON_IOS.map((name) => ({ name, platform: 'ios', version: '', real: true }))], note: p.deviceHelp };
  }
  needLogin(cfg, key);
  const res = await cloudFetch(p, p.devices(regionOf(cfg)), { headers: { Authorization: basic(cfg.username, key), Accept: 'application/json' } }, opts);
  if (res.status === 401 || res.status === 403) throw new Error(`${p.name} did not accept your username and access key.`);
  if (!res.ok) throw new Error(`${p.name} could not list devices (HTTP ${res.status}).`);
  const seen = new Set();
  const devices = p.parseDevices(await res.json()).filter((d) => d.name && !seen.has(`${d.platform}|${d.name}|${d.version}`) && seen.add(`${d.platform}|${d.name}|${d.version}`))
    .sort((a, b) => a.platform.localeCompare(b.platform) || a.name.localeCompare(b.name) || b.version.localeCompare(a.version, undefined, { numeric: true }));
  return { live: true, devices };
}

/**
 * What a cloud run needs.
 * - env: provider-standard variables (LT_USERNAME…) that existing frameworks usually read, plus MA_CLOUD_URL
 *   (hub address with the login inside) for agent-created frameworks.
 * - props: -D settings for agent-created frameworks. Secret values are "env:NAME" references, resolved in Java.
 * - redact: strings to hide in the run log.
 */
function runSetup(cfg, key, { generated, teamMobile, runName, platform } = {}) {
  const p = provider(cfg.provider); needLogin(cfg, key);
  const dev = cfg.device || {};
  if (!dev.name) throw new Error(`Choose a ${p.name} device first (Cloud devices page).`);
  const plat = dev.platform === 'ios' || platform === 'ios' ? 'ios' : 'android';
  const app = ((cfg.apps || {})[plat] || {}).appId;
  const hub = new URL(p.hub(regionOf(cfg)));
  hub.username = encodeURIComponent(cfg.username); hub.password = encodeURIComponent(key);
  const env = { [p.env.user]: cfg.username, [p.env.key]: key, MA_CLOUD_URL: hub.toString(), MA_CLOUD_PROVIDER: p.id };
  const props = {};
  if (generated) {
    if (!app) throw new Error(`Upload the ${plat === 'ios' ? 'iPhone (IPA)' : 'Android (APK)'} app to ${p.name} first (Cloud devices page).`);
    const v = p.vendorKey; const c = (n) => `capability.${v}.${n}`;
    Object.assign(props, { 'appium.url': 'env:MA_CLOUD_URL', platform: plat, [`${plat}.deviceName`]: dev.name, [`${plat}.app`]: app });
    if (plat === 'ios' && dev.version) props['ios.platformVersion'] = dev.version;
    if (plat === 'android' && dev.version) props['capability.platformVersion'] = dev.version;
    const build = cfg.build || 'Mobile Automation Agent';
    if (p.id === 'lambdatest') {
      Object.assign(props, { [c('deviceName')]: dev.name, [c('platformName')]: plat, [c('isRealMobile')]: dev.real === false ? 'false' : 'true', [c('app')]: app, [c('build')]: build, [c('name')]: runName || 'Test run', [c('w3c')]: 'true', [c('username')]: `env:${p.env.user}`, [c('accessKey')]: `env:${p.env.key}` });
      // LambdaTest reads this inside lt:options only: without it Android asks "Allow … notifications?" over the app
      if (plat === 'android') props[c('autoGrantPermissions')] = 'true';
      if (dev.version) props[c('platformVersion')] = dev.version;
    } else if (p.id === 'browserstack') {
      Object.assign(props, { [c('deviceName')]: dev.name, [c('buildName')]: build, [c('sessionName')]: runName || 'Test run', [c('projectName')]: cfg.project || 'Mobile tests', [c('userName')]: `env:${p.env.user}`, [c('accessKey')]: `env:${p.env.key}` });
      if (dev.version) props[c('osVersion')] = dev.version;
    } else {
      Object.assign(props, { [c('build')]: build, [c('name')]: runName || 'Test run', [c('username')]: `env:${p.env.user}`, [c('accessKey')]: `env:${p.env.key}` });
    }
  }
  // D60: a team framework the agent prepared (MobileProperties reads -Dmobile.<key>): switch it to the cloud for this
  // run only, without changing its mobile.properties. Login values stay env: references.
  if (!generated && teamMobile && p.id === 'lambdatest') {
    if (!app) throw new Error(`Upload the ${plat === 'ios' ? 'iPhone (IPA)' : 'Android (APK)'} app to ${p.name} first (Cloud devices page).`);
    Object.assign(props, { 'mobile.lambdaTest': 'true', 'mobile.lambdaTest.username': `env:${p.env.user}`, 'mobile.lambdaTest.accessKey': `env:${p.env.key}`,
      'mobile.lambdaTest.app': app, 'mobile.device.name': dev.name, 'mobile.device.platform': plat });
    if (dev.version) props['mobile.device.version'] = dev.version;
  }
  return { env, props, redact: [key, encodeURIComponent(key)].filter((s) => s && s.length >= 4), hub: p.hub(regionOf(cfg)), app, platform: plat, device: dev };
}

/**
 * W3C capabilities for a live session on the chosen cloud phone (used by the app explorer, C43).
 * The access key goes only into the Authorization header (WebDriver), never into these capabilities.
 */
function sessionCapabilities(cfg, { name = 'App explorer' } = {}) {
  const p = provider(cfg.provider);
  const dev = cfg.device || {};
  if (!dev.name) throw new Error(`Choose a ${p.name} phone first (Cloud devices page).`);
  const plat = dev.platform === 'ios' ? 'ios' : 'android';
  const app = ((cfg.apps || {})[plat] || {}).appId;
  if (!app) throw new Error(`Upload the app to ${p.name} first, or enter its app id (Cloud devices page).`);
  const build = cfg.build || 'Mobile Automation Agent';
  const caps = { platformName: plat, 'appium:automationName': plat === 'ios' ? 'XCUITest' : 'UiAutomator2', 'appium:app': app };
  if (p.id === 'lambdatest') {
    caps['lt:options'] = { deviceName: dev.name, platformName: plat, isRealMobile: dev.real !== false, app, build, name, w3c: true, autoGrantPermissions: true, idleTimeout: 300, ...(dev.version ? { platformVersion: dev.version } : {}) };
  } else if (p.id === 'browserstack') {
    caps['appium:deviceName'] = dev.name; if (dev.version) caps['appium:platformVersion'] = dev.version;
    caps['bstack:options'] = { buildName: build, sessionName: name, projectName: cfg.project || 'Mobile tests', ...(dev.version ? { osVersion: dev.version } : {}) };
  } else {
    caps['appium:deviceName'] = dev.name; if (dev.version) caps['appium:platformVersion'] = dev.version;
    caps['sauce:options'] = { build, name };
  }
  return { hub: p.hub(regionOf(cfg)), capabilities: caps, platform: plat };
}

/**
 * The agent's key file (chosen by the user instead of secure storage): <agent home>/secrets.json, outside every
 * project and git repository, readable only by the Windows user. Shape:
 *   { "lambdatest": { "accessKey": "…" },                       <- for every client
 *     "clients": { "acme": { "lambdatest": { "accessKey": "…" } } } }   <- or for one client (wins)
 * Returns the key or null; an unreadable file is ignored (never crashes the panel, never logs content).
 */
const KEY_FILE = 'secrets.json';
function keyFromFile(home, clientId, providerId) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(home, KEY_FILE), 'utf8')); } catch { return null; }
  const pick = (o) => (o && o[providerId] && typeof o[providerId].accessKey === 'string' && o[providerId].accessKey.trim()) || null;
  return pick(j && j.clients && j.clients[clientId]) || pick(j);
}

/** Hide secrets in a line of output. */
function redact(line, secrets) {
  let s = String(line);
  for (const x of secrets || []) if (x) s = s.split(x).join('****');
  return s;
}

module.exports = { PROVIDERS, SAUCE_REGIONS, provider, secretKey, checkLogin, uploadApp, listDevices, matchDevice, runSetup, sessionCapabilities, keyFromFile, KEY_FILE, redact, friendlyError };
