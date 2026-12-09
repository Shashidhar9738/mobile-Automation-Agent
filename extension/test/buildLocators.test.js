'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocatorRepo } = require('../src/gen/locatorRepo');

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-loc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = new LocatorRepo(dir); return { r, db: r.load() };
}
const put = (r, db, screen, name, value, source, strategy = 'accessibilityId') => r.add(db, { screen, name, strategy, value, source });

test('a build-only element never replaces a known element', (t) => {
  const { r, db } = repo(t);
  put(r, db, 'Login', 'Login', 'Login Button', 'user');
  put(r, db, 'Forgot pin set pin', 'Ok', 'Login', 'apk');
  assert.equal(r.match('Login', { screen: 'Forgot pin', db })[0].key, 'login.login');
});

test('a build-only element on another screen is only a suggestion; on the same screen it is chosen', (t) => {
  const { r, db } = repo(t);
  put(r, db, 'Air time topup confirmation', 'Recharge', 'transaction', 'apk');
  const other = r.match('transaction', { screen: 'Pending requests', db })[0];
  assert.equal(other.key, 'air-time-topup-confirmation.recharge');
  assert.ok(other.score < 0.8, 'below the score the generator uses by itself');
  put(r, db, 'Change pin', 'New PIN', 'New PIN', 'apk');
  assert.ok(r.match('New PIN', { screen: 'Change PIN', db })[0].score >= 0.8);
});

test('an untried build locator comes after the locators already known, until a device proves it', (t) => {
  const { r, db } = repo(t);
  put(r, db, 'Login', 'Login', "//*[@text='Login']", 'user', 'xpath');
  put(r, db, 'Login', 'Login', 'Login Button', 'apk');
  assert.deepEqual(db.elements['login.login'].strategies.map((s) => s.source), ['user', 'apk']);
});
