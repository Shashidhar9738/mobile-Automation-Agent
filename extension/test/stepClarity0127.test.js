// 0.10.27: unclear steps are asked about instead of guessed (real step wording from imported test cases)
const test = require('node:test');
const assert = require('node:assert');
const U = require('../src/gen/understand');

const act = (t) => U.parseAction(t, {});
const parts = (t) => U.splitCompound(t).map((p) => { const a = act(p); return `${a.action}:${a.target || ''}`; });

test('a vague tap is asked about, never guessed', () => {
  for (const t of ['Tap on it', 'Click the button', 'Select the required option', 'Tap on the respective field',
    'Click on Register, enter mobile number', 'Open notification inbox, open / mark read / delete',
    'Open Hamburger menu and observe profile card (Active status, last login, version)', 'Tap Yes/No',
    'Tap Transaction and download / share receipt', 'Tap Language change and re-login']) {
    const a = act(t);
    assert.equal(a.action, 'unknown', t);
    assert.equal(a.category, U.CATEGORY.CONFIRM, t);
    assert.match(a.question, /not clear enough to automate/, t);
  }
});

test('a clear tap still taps; where the element is and "again" are not part of its name', () => {
  assert.deepEqual([act('Tap Login').target, act('Tap Login').category], ['Login', U.CATEGORY.EXPLICIT]);
  assert.equal(act('Click on Send Money option available on the home screen').target, 'Send Money');
  assert.equal(act('Tap Login (top right)').target, 'Login');
  assert.equal(act('Tap Wallets again').target, 'Wallets');
  assert.equal(act('Tap Save and Register').target, 'Save and Register', 'a button may have "and" in its label');
  assert.equal(act('Tap Next button').target, 'Next');
});

test('"A > B > enter ..." paths become taps, then the last action', () => {
  assert.deepEqual(parts('Settings > Change PIN.'), ['tap:Settings', 'tap:Change PIN']);
  assert.deepEqual(parts('Hamburger menu > Help & support.'), ['tap:Hamburger', 'tap:Help & support']);
  assert.deepEqual(U.splitCompound('Send money > enter receiver mobile number, amount and remarks.').slice(0, 1), ['Tap Send money']);
  assert.equal(U.splitCompound('Send money > enter receiver mobile number, amount and remarks.')[1].toLowerCase().startsWith('enter'), true);
  assert.deepEqual(parts('Withdraw cash > Agent > Confirm').slice(0, 2), ['tap:Withdraw cash', 'tap:Agent']);
});

test('a step done by another person or phone says why it cannot be automated here', () => {
  for (const t of ['Admin approves and customer logs in.', 'Payer clicks on Approve and enters PIN.', 'Receiver approves from Pending transactions.',
    'Device 1: Hamburger menu > Log out of all devices and confirm.', 'Try to use app on device 2.', 'Chairperson: Transaction requests > Approve first and Reject second.']) {
    assert.equal(U.splitCompound(t).length, 1, `not split: ${t}`);
    const a = act(t);
    assert.equal(a.action, 'unknown', t);
    assert.match(a.question, /One test runs on one phone as one user/, t);
  }
});

test('"User taps X" / "Clicks on X" are read like "Tap X"', () => {
  assert.deepEqual([act('User taps on Login').action, act('User taps on Login').target], ['tap', 'Login']);
  assert.deepEqual([act('Clicks on Reject.').action, act('Clicks on Reject.').target], ['tap', 'Reject']);
  assert.equal(act('The user enters amount as 500').action, 'type');
});

test('"Check X" looks at X; a real switch is still switched; a vague check is asked about', () => {
  const look = act('Check the Full Name field.');
  assert.deepEqual([look.action, look.target], ['verifyVisible', 'Full Name']);
  assert.equal(act('Check the Notifications switch').action, 'check');
  assert.equal(act('Check the terms and conditions').action, 'check');
  for (const t of ['Check notifications and history.', 'Check overall limits, dropdowns and detailed thresholds']) {
    const a = act(t);
    assert.equal(a.action, 'verifyOutcome', t);
    assert.equal(a.category, U.CATEGORY.CONFIRM, t);
  }
});

test('waiting for a situation, or a vague "is displayed", is asked about', () => {
  assert.equal(act('Wait for execution with sufficient balance').action, 'unknown');
  assert.equal(act('Wait for the Home screen').action, 'waitFor');
  for (const t of ['Details are displayed', 'All fields are displayed', 'It is displayed']) {
    const c = U.parseCheck(t);
    assert.equal(c.category, U.CATEGORY.CONFIRM, t);
    assert.match(c.question, /not clear enough/, t);
  }
  assert.deepEqual([U.parseCheck('Login button is displayed').action, U.parseCheck('Login button is displayed').target], ['verifyVisible', 'Login']);
});

test('a case with an unclear step is not ready (generated as a disabled draft), and its answer makes it ready', () => {
  const tc = { key: 'k', id: 'T1', fields: { title: 't', steps: 'Tap Login\nTap on it', expected: '"Welcome" text is shown' } };
  const a = U.analyzeCase(tc, { client: {}, case: {} }, {});
  assert.equal(a.ready, false);
  assert.equal(a.questions.length, 1);
  const b = U.analyzeCase(tc, { client: {}, case: { 'step:2': 'Tap Send money' } }, {});
  assert.equal(b.ready, true);
  assert.equal(b.steps[1].target, 'Send money');
});
