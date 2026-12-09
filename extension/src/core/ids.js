'use strict';
// Android ids are shown and written the way the teams write them: "buttonCancel", not "com.globex.wallet:id/buttonCancel".
// UiAutomator2 adds the app's own package to an id without one, so the short form finds the same element — but only
// for the app's own package: ids of other packages (android:id/…, a permission dialog's package) keep their full form.
// XPath (@resource-id) always needs the full form, so the repository keeps it and only shows / exports the short one.

const RE = /^([\w.]+):id\/(.+)$/;

// packages of the phone itself (dialogs, pickers, permission pop-ups): never "the app"
const SYSTEM = /^(android$|com\.android\.|com\.google\.android\.|com\.samsung\.|com\.miui\.|com\.sec\.)/;

/** The app's own package: the one most of the client's locators use (ids and the resource-ids inside XPaths). */
function appPackageOf(values) {
  const n = new Map();
  for (const v of values || []) for (const m of String(v || '').matchAll(/([A-Za-z][\w.]*):id\//g)) if (!SYSTEM.test(m[1])) n.set(m[1], (n.get(m[1]) || 0) + 1);
  let best = null; let c = 0; for (const [k, v] of n) if (v > c) { best = k; c = v; }
  return best;
}

/** "pkg:id/name" -> "name" when pkg is the app's own package; anything else unchanged. */
function shortId(value, pkg) {
  const m = RE.exec(String(value || ''));
  return m && pkg && m[1] === pkg ? m[2] : String(value || '');
}

/** The value as written in code / shown to a person, for one strategy. */
function display(strategy, value, pkg) { return strategy === 'id' ? shortId(value, pkg) : String(value || ''); }

module.exports = { appPackageOf, shortId, display };
