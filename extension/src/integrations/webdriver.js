'use strict';
/**
 * Minimal W3C WebDriver / Appium client (C43): one implementation used for cloud devices
 * (LambdaTest, BrowserStack, Sauce Labs) and a local Appium server. No secrets are logged.
 */
const { request } = require('../core/http');

/** Our locator strategies -> W3C "using" values. */
const USING = {
  accessibilityId: 'accessibility id', id: 'id', xpath: 'xpath', className: 'class name',
  androidUiAutomator: '-android uiautomator', iosPredicate: '-ios predicate string', iosClassChain: '-ios class chain',
};

class WebDriver {
  /**
   * @param {string} hub   e.g. https://mobile-hub.lambdatest.com/wd/hub  or http://127.0.0.1:4723
   * @param {{user?:string,key?:string,http?:Function}} o
   */
  constructor(hub, { user = null, key = null, http = request } = {}) {
    this.hub = hub.replace(/\/+$/, '');
    this.http = http;
    this.headers = user && key ? { Authorization: 'Basic ' + Buffer.from(`${user}:${key}`).toString('base64') } : {};
    this.id = null;
  }

  async call(method, p, body, timeoutMs = 120000) {
    const r = await this.http(method, this.hub + p, { headers: this.headers, body, timeoutMs });
    const v = r.json ? r.json.value : null;
    if (r.status >= 400 || (v && v.error)) {
      const err = new Error((v && (v.message || v.error)) ? String(v.message || v.error).split('\n')[0] : `HTTP ${r.status}`);
      err.status = r.status; err.code = v && v.error; throw err;
    }
    return v;
  }
  s(p) { if (!this.id) throw new Error('No device session is open.'); return `/session/${this.id}${p}`; }

  async start(capabilities) {
    const r = await this.http('POST', `${this.hub}/session`, { headers: this.headers, body: { capabilities: { alwaysMatch: capabilities, firstMatch: [{}] } }, timeoutMs: 600000 });
    const v = r.json && r.json.value;
    this.id = (v && v.sessionId) || (r.json && r.json.sessionId);
    if (r.status !== 200 || !this.id) throw new Error(`The device session could not start: ${(v && v.message) ? String(v.message).split('\n')[0] : `HTTP ${r.status}`}`);
    return this.id;
  }
  async quit() { if (!this.id) return; try { await this.call('DELETE', this.s('')); } finally { this.id = null; } }
  /** Appium driver settings, e.g. { enableMultiWindows: true } so pop-up windows (dropdown lists) are in the page source. */
  async updateSettings(settings) { await this.call('POST', this.s('/appium/settings'), { settings }); }

  static elementId(v) { return v ? v[Object.keys(v)[0]] : null; }
  async findAll(strategy, value) {
    const v = await this.call('POST', this.s('/elements'), { using: USING[strategy] || strategy, value });
    return (v || []).map(WebDriver.elementId);
  }
  async find(strategy, value) { return (await this.findAll(strategy, value))[0] || null; }
  async click(el) { await this.call('POST', this.s(`/element/${el}/click`), {}); }
  async type(el, text) { await this.call('POST', this.s(`/element/${el}/value`), { text: String(text) }); }
  async back() { await this.call('POST', this.s('/back'), {}); }
  async source() { return this.call('GET', this.s('/source')); }
  async screenshot() { return Buffer.from(await this.call('GET', this.s('/screenshot')), 'base64'); }
  async hideKeyboard() { try { await this.call('POST', this.s('/appium/device/hide_keyboard'), {}); } catch { /* no keyboard open */ } }
  /** Swipe the screen to show more content: 'down' shows what is below (finger moves up), 'up' the reverse. */
  /** One tap at a screen point (pixels of the page source / screenshot). */
  async tapAt(x, y) {
    await this.call('POST', this.s('/actions'), { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }] }] });
    await this.call('DELETE', this.s('/actions')).catch(() => {});
  }
  /** Android key (66 = Enter). */
  async pressKey(keycode) { await this.call('POST', this.s('/appium/device/press_keycode'), { keycode }); }
  /** The element that has the keyboard focus, or null. */
  async focused() {
    try { const v = await this.call('GET', this.s('/element/active')); if (WebDriver.elementId(v)) return WebDriver.elementId(v); } catch { /* not supported */ }
    const el = await this.find('xpath', '//*[@focused="true"]'); return el;
  }
  /** { currentPackage, currentActivity } on Android; empty where the driver does not tell. */
  async currentApp() {
    const get = async (p) => { try { return String(await this.call('GET', this.s(p))); } catch { return ''; } };
    return { currentPackage: await get('/appium/device/current_package'), currentActivity: await get('/appium/device/current_activity') };
  }

  /** 0.10.29: a driver or provider command (e.g. "mobile: backgroundApp", LambdaTest hooks). */
  async execute(script, args = []) { return this.call('POST', this.s('/execute/sync'), { script, args: Array.isArray(args) ? args : [args] }); }
  /** 'PORTRAIT' | 'LANDSCAPE' */
  async rotate(orientation) { await this.call('POST', this.s('/orientation'), { orientation }); }
  async orientation() { try { return String(await this.call('GET', this.s('/orientation'))); } catch { return ''; } }
  /** Send the app to the background for some seconds, then it comes back (Appium's mobile: backgroundApp). */
  async background(seconds = 3) { await this.execute('mobile: backgroundApp', [{ seconds }]); }
  /** Bring an app to the front (opens it again after a crash or after Back left it). */
  async activate(appId) { await this.execute('mobile: activateApp', [{ appId, bundleId: appId }]); }
  /** Close the app (and, with clear, wipe its data so it starts like a new install: Android only). */
  async restartApp(appId, { clear = false } = {}) {
    await this.execute('mobile: terminateApp', [{ appId, bundleId: appId }]).catch(() => {});
    if (clear) await this.execute('mobile: clearApp', [{ appId }]).catch(() => {});
    await this.activate(appId);
  }

  async scroll(direction = 'down') {
    const r = await this.call('GET', this.s('/window/rect'));
    const x = Math.round(r.width / 2); const top = Math.round(r.height * 0.3); const bottom = Math.round(r.height * 0.75);
    const [from, to] = direction === 'up' ? [top, bottom] : [bottom, top];
    await this.call('POST', this.s('/actions'), { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [
      { type: 'pointerMove', duration: 0, x, y: from }, { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 150 },
      { type: 'pointerMove', duration: 600, x, y: to }, { type: 'pointerUp', button: 0 }] }] });
    await this.call('DELETE', this.s('/actions')).catch(() => {});
  }
}

module.exports = { WebDriver, USING };
