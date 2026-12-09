'use strict';
/** D56: a message described by its kind is asked for, never turned into invented text. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCheck } = require('../src/gen/understand');

test('exact message names are checked as text', () => {
  assert.deepEqual([parseCheck('Invalid PIN message is displayed').value, parseCheck('The Insufficient balance message is displayed').value], ['Invalid PIN', 'Insufficient balance']);
});
test('described messages and two checks in one sentence are asked, not invented', () => {
  for (const s of ['an invalid mobile number message is displayed', 'A proper error message is shown.', 'User stays on the login screen and an invalid mobile number message is displayed.']) {
    const r = parseCheck(s);
    assert.equal(r.action, 'verifyOutcome', s); assert.equal(r.category, 'needs-confirmation', s); assert.match(r.question, /exact message/);
  }
});

test('D57: a one-word value in the step is typed as written, never replaced by the saved login', () => {
  const { parseAction, analyzeCase } = require('../src/gen/understand');
  assert.equal(parseAction('Enter abcd in the mobile number field.', {}).value, 'abcd');
  assert.equal(parseAction('Enter John in the name field.', {}).value, 'John');
  assert.equal(parseAction('Enter amount in the amount field.', {}).value, null, 'a describing word is asked');
  assert.equal(parseAction('Enter abcd in the PIN field.', {}).value, null, 'secrets never as literals');
  assert.equal(parseAction('Enter the registered mobile number.', {}).value, null);
});

test('D58: generated pages go next to the project\'s framework classes (new: src/test/java, older: src/main/java)', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { javaRootFor } = require('../src/gen/codegen');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jr-'));
  assert.equal(javaRootFor(root, 'com.mobileagent.acme'), 'src/test/java');
  fs.mkdirSync(path.join(root, 'src', 'main', 'java', 'com', 'mobileagent', 'acme', 'core'), { recursive: true });
  assert.equal(javaRootFor(root, 'com.mobileagent.acme'), 'src/main/java', 'a project made before keeps its layout');
  fs.rmSync(root, { recursive: true, force: true });
});

test('D59: "leave … empty" and the answer "nothing" are steps without an action', () => {
  const { parseAction } = require('../src/gen/understand');
  assert.equal(parseAction('Leave the mobile number and PIN empty.', {}).action, 'none');
  assert.equal(parseAction('nothing', {}).action, 'none');
  assert.notEqual(parseAction('Leave the app', {}).action, 'none');
});

test('D60: a team framework that takes -Dmobile.<key> is switched to LambdaTest for the run only; login stays env: references', () => {
  const { runSetup } = require('../src/integrations/cloud');
  const cfg = { provider: 'lambdatest', username: 'u', device: { name: 'Pixel 10 Pro XL', version: '16', platform: 'android' }, apps: { android: { appId: 'lt://APP1' } } };
  const r = runSetup(cfg, 'secretkey123', { generated: false, teamMobile: true });
  assert.equal(r.props['mobile.lambdaTest'], 'true');
  assert.equal(r.props['mobile.lambdaTest.app'], 'lt://APP1');
  assert.equal(r.props['mobile.device.name'], 'Pixel 10 Pro XL');
  assert.match(r.props['mobile.lambdaTest.accessKey'], /^env:/);
  assert.ok(!JSON.stringify(r.props).includes('secretkey123'));
  assert.equal(Object.keys(runSetup(cfg, 'secretkey123', { generated: false }).props).length, 0, 'other team frameworks: unchanged');
});
