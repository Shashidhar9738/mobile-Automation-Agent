'use strict';
// 0.10.15: every test data key the tests read exists in testdata.properties (empty + NEEDED), ready to fill in
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../src/gen/codegen');
const G = require('../src/generator/standardFramework');

const OLD = `# Test data
TC_01.pin=env:APP_PIN
# login.user=   <- needed: answer the question in the agent
# TC_03.address=   <- needed: answer the question in the agent
# login.user=   <- needed: answer the question in the agent
# TC_03.address=   <- needed: answer the question in the agent
`;

test('old commented "needed" lines (repeated by each generation) become one real empty key each', () => {
  const m = C.mergeTestData(OLD, { 'login.user': null });
  assert.strictEqual((m.text.match(/^login\.user=$/gm) || []).length, 1);
  assert.strictEqual((m.text.match(/^TC_03\.address=$/gm) || []).length, 1);
  assert.ok(!/<- needed/.test(m.text));
  assert.match(m.text, /^TC_01\.pin=env:APP_PIN$/m);
  // running it again changes nothing
  assert.strictEqual(C.mergeTestData(m.text, { 'login.user': null }).text, m.text);
});

test('a value already filled in is kept; a filled-in key is not added again', () => {
  const m = C.mergeTestData('login.user=22233000000\n', { 'login.user': null, 'login.secret': null });
  assert.match(m.text, /^login\.user=22233000000$/m);
  assert.strictEqual((m.text.match(/^login\.user=/gm) || []).length, 1);
  assert.match(m.text, /# NEEDED \(secret\)[^\n]*\nlogin\.secret=$/m);
  assert.deepStrictEqual(m.added, ['login.secret']);
});

test('syncTestDataKeys: every TestData.get / RequiredData.require key of the project is in the file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-td-'));
  const dir = path.join(root, 'src/test/java/a/tests'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'XTest.java'), 'class XTest { void x() { LoginFlow.login(TestData.get("login.user"), TestData.get("login.secret")); RequiredData.require("TC_09.amount", "TC_09.account"); p.type(TestData.get("TC_01.pin")); } }');
  const td = path.join(root, 'src/test/resources/testdata'); fs.mkdirSync(td, { recursive: true });
  fs.writeFileSync(path.join(td, 'testdata.properties'), OLD);
  const r = C.syncTestDataKeys(root);
  const text = fs.readFileSync(r.file, 'utf8');
  for (const k of ['login.user', 'login.secret', 'TC_09.amount', 'TC_09.account', 'TC_03.address']) assert.match(text, new RegExp(`^${k.replace('.', '\\.')}=$`, 'm'), k);
  assert.match(text, /^TC_01\.pin=env:APP_PIN$/m);
  assert.strictEqual(C.syncTestDataKeys(root).changed, false, 'idempotent');
});

test('generated TestData: an empty value fails with "fill it in", not a blank typed into the app', () => {
  const j = G.testDataJava('com.acme');
  assert.match(j, /value\.trim\(\)\.isEmpty\(\)/);
  assert.match(j, /is empty in src\/test\/resources\//);
});
