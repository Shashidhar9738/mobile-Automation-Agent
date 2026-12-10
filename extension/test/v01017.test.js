'use strict';
const test = require('node:test');
const assert = require('node:assert');
const REC = require('../src/gen/recorder');
const U = require('../src/gen/understand');

const field = { index: 3, kind: 'EditText', label: 'Mobile number', locators: [{ strategy: 'id', value: 'com.a:id/mobile', unique: true }, { strategy: 'xpath', value: '//x', unique: false }] };
const pin = { index: 4, kind: 'EditText', label: 'Enter PIN', locators: [{ strategy: 'id', value: 'com.a:id/pin', unique: true }] };
const login = { index: 5, kind: 'Button', label: 'Login', locators: [{ strategy: 'accessibilityId', value: 'Login', unique: true }] };

test('0.10.17: recorded actions become steps the step reader understands', () => {
  const steps = [
    REC.recordStep({ kind: 'tap', el: field, screen: 'Login' }),
    REC.recordStep({ kind: 'type', el: field, screen: 'Login', text: '9876543210' }),
    REC.recordStep({ kind: 'type', el: pin, screen: 'Login', text: '1234' }),
    REC.recordStep({ kind: 'type', el: pin, screen: 'Login', text: 'env:GETESA_PIN' }),
    REC.recordStep({ kind: 'tap', el: login, screen: 'Login' }),
    REC.recordStep({ kind: 'back' }), REC.recordStep({ kind: 'scrollDown' }),
  ];
  assert.deepStrictEqual(steps.map((s) => s.text), ['Tap "Mobile number"', 'Enter a value in "Mobile number"', 'Enter a value in "Enter PIN"', 'Enter a value in "Enter PIN"', 'Tap "Login"', 'Press Back', 'Scroll down']);
  assert.strictEqual(steps[1].value, '9876543210');
  assert.ok(steps[2].secretAsked && steps[2].value === undefined, 'a PIN is never kept');
  assert.strictEqual(steps[3].value, 'env:GETESA_PIN', 'an env: reference is kept');
  assert.deepStrictEqual(steps[0].locators, [{ strategy: 'id', value: 'com.a:id/mobile' }], 'only unique locators');
  assert.ok(REC.recordStep({ kind: 'tap', el: null }).skipped);
  const tc = { key: 'k', id: 'TC_01', fields: { steps: 'Something vague', expected: 'Home is shown' } };
  const a = U.analyzeCase(tc, { case: { recorded: steps.map((s) => s.text) } }, {});
  assert.strictEqual(a.recordedSteps, 7);
  assert.deepStrictEqual(a.steps.map((s) => s.action), ['tap', 'type', 'type', 'type', 'tap', 'back', 'swipe']);
  assert.strictEqual(a.steps[4].target, 'Login');
});

test('0.10.17: an element without text gets a name from its resource id', () => {
  assert.strictEqual(REC.elementName({ kind: 'ImageView', locators: [{ strategy: 'id', value: 'com.a:id/btn_back_arrow' }] }), 'Btn back arrow');
  assert.strictEqual(REC.elementName({ label: '' , kind: 'ImageView' }, 'Back button'), 'Back button');
});

test('0.10.17: recording through the panel saves locators, links them and generates the case with exactly those elements', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path'); const Module = require('module');
  const vscodeMock = { workspace: { getConfiguration: () => ({ get: (k, d) => d }) }, window: { showInformationMessage: async () => null, showWarningMessage: async () => null }, Uri: { file: (p) => ({ fsPath: p }) } };
  const orig = Module._load; Module._load = function (r, ...rest) { return r === 'vscode' ? vscodeMock : orig.call(this, r, ...rest); };
  const { Panel } = require('../src/panel'); Module._load = orig;
  const { LocatorRepo } = require('../src/gen/locatorRepo'); const CG = require('../src/gen/codegen');
  const H = Panel.prototype.handlers;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-rec-'));
  let links = {}; let answers = { client: {}, cases: {} };
  const cases = { k1: { key: 'k1', id: 'TC_01', status: 'draft', fields: { title: 'Login', module: 'Login', steps: 'Log in with valid details', expected: 'Home screen is shown' } } };
  const repo = new LocatorRepo(dir);
  const panel = { genCtx: () => ({ id: 'demo', dir, cases: { load: () => ({ cases }) }, repo, get links() { return JSON.parse(JSON.stringify(links)); }, saveLinks: (l) => { links = l; },
    get answers() { return JSON.parse(JSON.stringify(answers)); }, saveAnswers: (a) => { answers = a; } }), recordingView: Panel.prototype.recordingView,
    lastCapture: { elements: [field, pin, login] } };
  const run = H.screenActionRun; H.screenActionRun = async () => ({ done: true });
  try {
    await H.recordStart.call(panel, { caseKey: 'k1', cloud: true });
    await H.screenAction.call(panel, { kind: 'tap', index: 3, screen: 'Login', name: 'Mobile number' });
    await H.screenAction.call(panel, { kind: 'type', text: '9876543210', screen: 'Login' });
    await H.screenAction.call(panel, { kind: 'tap', index: 4, screen: 'Login', name: 'Enter PIN' });
    const v = await H.screenAction.call(panel, { kind: 'type', text: '2580', screen: 'Login' });
    assert.ok(!JSON.stringify(v).includes('2580') && !JSON.stringify(v).includes('9876543210'), 'typed values never go back to the page');
    await H.screenAction.call(panel, { kind: 'tap', index: 5, screen: 'Login', name: 'Login' });
    const r = H.recordSave.call(panel);
    assert.strictEqual(r.steps, 3, 'the taps on the fields are part of typing');
    assert.deepStrictEqual(r.secretsToAnswer, ['Enter PIN']);
    assert.deepStrictEqual(answers.cases.k1.recorded, ['Enter a value in "Mobile number"', 'Enter a value in "Enter PIN"', 'Tap "Login"']);
    assert.ok(!JSON.stringify(answers).includes('2580'), 'the PIN is not stored: ' + JSON.stringify(answers));
    assert.ok(Object.values(answers.cases.k1).includes('9876543210'));
    const db = repo.load();
    assert.ok(links.k1.Login && db.elements[links.k1.Login].strategies.some((s) => s.value === 'Login'));
    const a = U.analyzeCase(cases.k1, { case: answers.cases.k1 }, {});
    const gen = CG.generateScripts({ basePackage: 'com.x.demo', javaRoot: 'src/test/java/com/x/demo', analyses: [a], repo: db, links, resolve: (p, sc) => repo.match(p, { screen: sc, db }) });
    const code = gen.files.map((f) => f.content).join('\n');
    assert.match(code, /com\.a:id\/mobile/); assert.match(code, /com\.a:id\/pin/);
    assert.deepStrictEqual(gen.unresolved.filter((u) => u.caseKey === 'k1').map((u) => u.target), ['Home'], 'every recorded element has its locator (Home is the expected result, not recorded)');
  } finally { H.screenActionRun = run; fs.rmSync(dir, { recursive: true, force: true }); }
});
