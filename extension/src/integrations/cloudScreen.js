'use strict';
/**
 * Screen analyzer on a cloud phone (0.10.5): a person opens the client's uploaded app on a LambdaTest (or other
 * cloud) phone, moves through it from the panel (tap on the screenshot, type, Back, Enter, scroll) and captures the
 * screen they want, exactly like on the local emulator. One session at a time; it is closed by the person, or after
 * IDLE_MS without any action, so cloud minutes are not wasted.
 *
 * Safety: the agent never acts on its own here (every action is a person's click); taps on elements that look like
 * they confirm, pay or send ask first (same rule as the local device). Typed "env:NAME" values are typed from the
 * environment and blanked in every saved screen; typed text is never logged.
 */
const fs = require('fs');
const path = require('path');
const DEVACT = require('../env/deviceActions');

const IDLE_MS = 5 * 60 * 1000;   // LambdaTest ends a session after 300 s without a command (idleTimeout)

class CloudScreen {
  /**
   * @param o.wd       a started WebDriver session
   * @param o.analyze  async (xmlFile) -> screen analysis (the Java runtime's)
   * @param o.dir      folder for the saved screens
   * @param o.device   { name, version, platform } of the cloud phone
   * @param o.provider display name, e.g. LambdaTest
   * @param o.idleMs   closes the session after this long without an action
   * @param o.onClose  called once when the session ends (reason)
   */
  constructor({ wd, analyze, dir, device = {}, provider = 'Cloud', idleMs = IDLE_MS, onClose = () => {}, env = process.env }) {
    Object.assign(this, { wd, analyze, dir, device, provider, idleMs, onClose, env });
    this.redact = [];
    this.startedAt = Date.now();
    this.closed = false;
    this.touch();
  }

  touch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.close('idle').catch(() => {}); }, this.idleMs);
    if (this.timer.unref) this.timer.unref();
  }

  info() {
    return { active: !this.closed, provider: this.provider, device: this.device, startedAt: new Date(this.startedAt).toISOString(), idleMinutes: Math.round(this.idleMs / 60000) };
  }

  hide(text) { return this.redact.filter((x) => x && x.length >= 4).reduce((t, x) => t.split(x).join('******'), String(text)); }

  /** Same result shape as the local capture (analysis + device + files + screenshot data URL), marked cloud: true. */
  async capture() {
    if (this.closed) throw new Error(`The ${this.provider} phone was closed. Start it again.`);
    this.touch();
    fs.mkdirSync(this.dir, { recursive: true });
    const name = `cloud-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    const xmlFile = path.join(this.dir, `${name}.xml`); const pngFile = path.join(this.dir, `${name}.png`);
    fs.writeFileSync(xmlFile, this.hide(await this.wd.source()));
    const png = await this.wd.screenshot();
    fs.writeFileSync(pngFile, png);
    const res = await this.analyze(xmlFile);
    const app = await this.wd.currentApp();
    res.device = { deviceName: this.device.name || '', deviceModel: `${this.device.name || 'Cloud phone'} (${this.provider})`, platformVersion: this.device.version || '', ...app, cloud: true };
    res.sourceFile = xmlFile; res.screenshotFile = pngFile; res.cloud = true;
    res.screenshot = `data:image/png;base64,${png.toString('base64')}`;
    return res;
  }

  /**
   * One action a person asked for. cap = the last capture (to find the element under a tap).
   * confirm(el) -> Promise<boolean> is asked before tapping something that confirms, pays or sends.
   */
  async act({ kind, index, x, y, text }, cap, confirm = async () => true) {
    if (this.closed) throw new Error(`The ${this.provider} phone was closed. Start it again.`);
    this.touch();
    let el = null;
    switch (kind) {
      case 'tap': {
        let px = Number(x); let py = Number(y);
        if (index !== undefined && index !== null) {
          el = cap && (cap.elements || []).find((e) => e.index === Number(index));
          if (!el || !el.bounds) throw new Error('That element is not on the last capture. Capture the screen again.');
          [px, py] = DEVACT.centre(el);
        } else el = cap ? DEVACT.elementAt(cap.elements, px, py) : null;
        const w = (cap && cap.width) || Infinity; const h = (cap && cap.height) || Infinity;
        if (!(px >= 0 && py >= 0 && px <= w && py <= h)) throw new Error('That point is outside the screen.');
        if (DEVACT.needsConfirm(el) && !(await confirm(el))) return { cancelled: true };
        await this.wd.tapAt(px, py);
        break;
      }
      case 'type': {
        const m = DEVACT.ENV_REF.exec(String(text || '').trim());
        let value = String(text || '');
        if (!value) throw new Error('Type something first.');
        if (m) { value = this.env[m[1]]; if (!value) throw new Error(`The environment variable ${m[1]} is not set on this computer.`); this.redact.push(value); }
        const target = await this.wd.focused();
        if (!target) throw new Error('No field is selected on the phone. Tap the field first, then type.');
        await this.wd.type(target, value);
        break;
      }
      case 'back': await this.wd.back(); break;
      case 'enter': await this.wd.pressKey(66); break;
      case 'scrollDown': await this.wd.scroll('down'); break;
      case 'scrollUp': await this.wd.scroll('up'); break;
      default: throw new Error(`Unknown action: ${kind}`);
    }
    return { done: kind, on: el ? (el.label || el.text || el.kind) : null, device: `${this.device.name || 'cloud phone'} (${this.provider})` };
  }

  async close(reason = 'closed') {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.timer);
    try { await this.wd.quit(); } catch { /* already gone at the provider */ }
    try { this.onClose(reason); } catch { /* UI only */ }
  }
}

module.exports = { CloudScreen, IDLE_MS };
