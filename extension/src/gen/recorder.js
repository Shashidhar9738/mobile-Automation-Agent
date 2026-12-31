'use strict';
/**
 * 0.10.17 (D89): record a test case's steps in the Screen analyzer. While recording, each action a person makes on the
 * device from the analyzer (tap an element, type, Back, Enter, scroll) becomes a step of the chosen test case, worded
 * so the agent's step reader understands it ('Tap "Login"', 'Enter a value in "Mobile number"', 'Press Back'). The
 * element of each step is saved to the locator repository and linked to the step, so generation uses exactly it.
 * Typed values: a plain value becomes the case's answer for that field; a value for a PIN/password/OTP field is kept
 * only when it is an env:NAME reference - otherwise the agent asks for env:NAME, the value itself is never stored.
 */
const SECRET = /\b(pin|password|passcode|otp|one[- ]time|cvv|secret|token|mpin)\b/i;
const ENV_REF = /^env:[A-Za-z_][A-Za-z0-9_]*$/;

/** A readable name for a captured element: its text/label, a name the person gave, else its resource id. */
function elementName(el, given) {
  const g = String(given || '').trim(); if (g) return g.slice(0, 60);
  const t = String((el && (el.label || el.text || el.accessibilityId)) || '').replace(/\s+/g, ' ').trim();
  if (t) return t.slice(0, 60);
  const id = String((el && el.resourceId) || ((el && el.locators) || []).map((l) => (l.strategy === 'id' ? l.value : '')).find(Boolean) || '');
  const tail = id.replace(/^.*[:/]/, '').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  if (tail) return tail.charAt(0).toUpperCase() + tail.slice(1);
  return el && el.kind ? `${el.kind} element` : '';
}

const quote = (s) => String(s || '').replace(/"/g, "'");

/** The step text a recorded action becomes ('' = nothing to record). */
function stepText(s) {
  switch (s.kind) {
    case 'tap': return s.name ? `Tap "${quote(s.name)}"` : '';
    case 'type': return s.name ? `Enter a value in "${quote(s.name)}"` : 'Enter a value';
    case 'check': return s.name ? `Check that "${quote(s.name)}" is shown` : '';   // 0.10.29
    case 'back': return 'Press Back';
    case 'enter': return 'Press Enter';
    case 'scrollDown': return 'Scroll down';
    case 'scrollUp': return 'Scroll up';
    default: return '';
  }
}

/**
 * A recorded step for one action. el: the element acted on (a tap) or the field typed into (the last tapped one).
 * Returns null when the action cannot be a step (a tap on a point with no element under it).
 */
function recordStep({ kind, el, name, screen, text }) {
  if (kind === 'tap' && !el) return { kind: 'tapPoint', skipped: true, note: 'A tap on a point with no element under it cannot be a test step - tap the element in the list instead.' };
  const s = { kind, screen: String(screen || '').trim() || 'App' };
  if (el) {
    s.name = elementName(el, name);
    s.locators = (el.locators || []).filter((l) => l.unique).map((l) => ({ strategy: l.strategy, value: l.value }));
    s.index = el.index;
  }
  if (kind === 'type') {
    const t = String(text || '');
    const secret = SECRET.test(`${s.name || ''}`) || (/^\d{4,6}$/.test(t) && !s.name);
    if (ENV_REF.test(t.trim())) s.value = t.trim();
    else if (!secret && t) s.value = t;
    else s.secretAsked = true;   // the value is not kept: the agent asks for env:NAME
  }
  s.text = stepText(s);
  return s;
}

module.exports = { elementName, stepText, recordStep, SECRET, ENV_REF };
