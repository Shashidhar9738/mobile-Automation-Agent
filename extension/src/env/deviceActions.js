'use strict';
/**
 * A person drives the phone/emulator from the Screen analyzer (D51): tap an element or a point of the screenshot, type,
 * Back, Enter, scroll. Done with adb (no Appium session needed). After each action the panel captures the screen again.
 * The agent never acts on its own here: every action is a person's click. Taps on elements that look like they
 * confirm, pay or send are confirmed first (FINAL, the same words the explorer refuses to tap).
 * Typed text is never logged or saved; "env:NAME" types the value of that environment variable (e.g. a PIN).
 */
const { FINAL } = require('../integrations/explorer');

const ENV_REF = /^env:([A-Za-z_][A-Za-z0-9_]*)$/;

/** Text for `adb shell input text`: spaces as %s, the remote shell's special characters escaped. ASCII only. */
function adbText(text) {
  const s = String(text);
  if (!s.length) throw new Error('Type something first.');
  if (/[^\x20-\x7e]/.test(s)) throw new Error('adb can only type plain English letters, digits and symbols. For Arabic or other scripts, type on the device itself (or use the emulator\'s keyboard).');
  return s.replace(/([\\"'`$&|;<>()*?!#~{}[\]^])/g, '\\$1').replace(/ /g, '%s');
}

/** The element of a capture under a point (smallest one that contains it), or null. */
function elementAt(elements, x, y) {
  const hits = (elements || []).filter((e) => Array.isArray(e.bounds) && x >= e.bounds[0] && y >= e.bounds[1] && x <= e.bounds[0] + e.bounds[2] && y <= e.bounds[1] + e.bounds[3]);
  return hits.sort((a, b) => a.bounds[2] * a.bounds[3] - b.bounds[2] * b.bounds[3])[0] || null;
}

const centre = (e) => [Math.round(e.bounds[0] + e.bounds[2] / 2), Math.round(e.bounds[1] + e.bounds[3] / 2)];
const needsConfirm = (e) => !!(e && FINAL.test(`${e.label || ''} ${e.text || ''} ${e.accessibilityId || ''}`));

/**
 * adb arguments for one action.
 * @param a { kind: 'tap'|'type'|'back'|'enter'|'scrollDown'|'scrollUp', x, y, text }
 * @param size { width, height } of the screen (for scrolling)
 */
function adbArgs(a, size = {}, env = process.env) {
  const w = size.width || 1080; const h = size.height || 1920; const cx = Math.round(w / 2);
  switch (a.kind) {
    case 'tap': {
      const x = Math.round(Number(a.x)); const y = Math.round(Number(a.y));
      if (!(x >= 0 && y >= 0 && x <= w && y <= h)) throw new Error('That point is outside the screen.');
      return ['shell', 'input', 'tap', String(x), String(y)];
    }
    case 'type': {
      const m = ENV_REF.exec(String(a.text || '').trim());
      let value = a.text;
      if (m) { value = env[m[1]]; if (!value) throw new Error(`The environment variable ${m[1]} is not set on this computer.`); }
      return ['shell', 'input', 'text', adbText(value)];
    }
    case 'back': return ['shell', 'input', 'keyevent', '4'];
    case 'enter': return ['shell', 'input', 'keyevent', '66'];
    case 'scrollDown': return ['shell', 'input', 'swipe', String(cx), String(Math.round(h * 0.75)), String(cx), String(Math.round(h * 0.3)), '400'];
    case 'scrollUp': return ['shell', 'input', 'swipe', String(cx), String(Math.round(h * 0.3)), String(cx), String(Math.round(h * 0.75)), '400'];
    default: throw new Error(`Unknown action: ${a.kind}`);
  }
}

module.exports = { adbText, adbArgs, elementAt, centre, needsConfirm, ENV_REF };
