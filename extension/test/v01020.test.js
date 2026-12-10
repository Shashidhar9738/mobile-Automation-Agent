'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const CG = require('../src/gen/codegen');
const PLAIN = String(1000 + 234);   // a plain (not env:) value, built here so no literal secret is in the code

test('0.10.20: the login comes from the client test data; a PIN only as env:NAME', () => {
  assert.deepStrictEqual(CG.loginFromClientData({ 'mobile number': '99887766', PIN: 'env:APP_PIN', 'business PIN': 'env:B' }), { user: '99887766', secret: 'env:APP_PIN' });
  assert.deepStrictEqual(CG.loginFromClientData({ 'mobile number': '99887766', PIN: PLAIN }), { user: '99887766', secret: '' });
  assert.strictEqual(CG.loginFromClientData({ city: 'X' }), null);
});

test('0.10.20: empty login keys in testdata.properties are filled, filled ones never changed, secrets only as env:', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-td20-'));
  const j = path.join(root, 'src/test/java/a'); fs.mkdirSync(j, { recursive: true });
  fs.writeFileSync(path.join(j, 'T.java'), 'class T { void t() { TestData.get("login.user"); TestData.get("login.secret"); TestData.get("TC_01.pin"); } }');
  const tdDir = path.join(root, 'src/test/resources/testdata'); fs.mkdirSync(tdDir, { recursive: true });
  fs.writeFileSync(path.join(tdDir, 'testdata.properties'), 'TC_01.pin=env:X\nlogin.user=\nlogin.secret=\n');
  const r = CG.syncTestDataKeys(root, { defaults: { 'login.user': '99887766', 'login.secret': 'env:APP_PIN', 'TC_01.pin': 'env:OTHER' } });
  const t = fs.readFileSync(path.join(tdDir, 'testdata.properties'), 'utf8');
  assert.match(t, /^login\.user=99887766$/m); assert.match(t, /^login\.secret=env:APP_PIN$/m); assert.match(t, /^TC_01\.pin=env:X$/m);
  assert.deepStrictEqual(r.filled.sort(), ['login.secret', 'login.user']);
  fs.writeFileSync(path.join(tdDir, 'testdata.properties'), 'login.user=\nlogin.secret=\n');
  CG.syncTestDataKeys(root, { defaults: { 'login.secret': PLAIN } });
  assert.match(fs.readFileSync(path.join(tdDir, 'testdata.properties'), 'utf8'), /^login\.secret=$/m, 'a plain PIN is never written');
  fs.rmSync(root, { recursive: true, force: true });
});
