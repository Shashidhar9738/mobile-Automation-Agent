'use strict';
/**
 * Smoke test: loads the real extension with a mocked `vscode` module and drives the webview protocol
 * end to end (create client -> upload framework -> scan -> Copilot status/test/vision probe).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const EXT = path.join(__dirname, '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'acme-framework');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-smoke-'));

const registered = {}; const posted = []; let onMessage = null; let sentParts = null;
const store = new Map();
const memento = { get: (k) => store.get(k), update: async (k, v) => { store.set(k, v); } };
const fakeModel = {
  id: 'gpt-4.1', name: 'GPT-4.1', family: 'gpt-4.1', vendor: 'copilot', version: '1', maxInputTokens: 128000,
  sendRequest: async (msgs) => {
    sentParts = msgs[0].parts;
    const hasImage = sentParts.some((p) => p.mime === 'image/png');
    if (/column headers/.test(sentParts[0].value)) return { text: (async function* () { yield 'Here you go: {"11": "type", "0": "title"}'; })() };
    if (/OPEN ITEMS/.test(sentParts[0].value)) return { text: (async function* () { yield '{"check:1": "Summary screen is displayed", "check:0": "Message \\"Paid 999 MAD\\" is displayed"}'; })() };
    return { text: (async function* () { yield hasImage ? 'Red' : 'Copilot is connected'; yield hasImage ? '' : ' to Mobile Automation Agent.'; })() };
  },
};
const uri = (p) => ({ fsPath: p, toString() { return `vscode-resource:${p}`; } });
const webview = { cspSource: 'vscode-resource:', html: '', asWebviewUri: (u) => u, postMessage: (m) => posted.push(m), onDidReceiveMessage: (fn) => { onMessage = fn; } };
let openDialogResult = [{ fsPath: FIXTURE }];
const vscodeMock = {
  commands: { registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} }; }, executeCommand: async () => {} },
  window: {
    createStatusBarItem: () => ({ show() {}, dispose() {} }),
    createWebviewPanel: () => ({ webview, reveal() {}, onDidDispose() {} }),
    showOpenDialog: async () => openDialogResult,
    // like real VS Code: the task must return a promise
    withProgress: async (_o, fn) => { const r = fn({ report() {} }, { isCancellationRequested: false, onCancellationRequested() {} }); if (!r || typeof r.then !== 'function') throw new Error('withProgress task must return a promise (VS Code calls .then on it)'); return r; },
    showTextDocument: async () => {},
    // confirmations (changing a client's project) answer with their action button, like a person pressing it
    showWarningMessage: async (_m, _o, ...buttons) => buttons[0],
  },
  StatusBarAlignment: { Left: 1 }, ViewColumn: { One: 1, Beside: 2 }, ProgressLocation: { Notification: 15 },
  Uri: { joinPath: (u, ...p) => uri(path.join(u.fsPath, ...p)), file: (p) => uri(p) },
  workspace: { getConfiguration: () => ({ get: (k) => ({ homeDirectory: HOME, defaultLocatorForgeUrl: 'http://192.0.2.10:8000' }[k]) }), openTextDocument: async () => ({}) },
  env: { openExternal: async () => true },
  lm: { selectChatModels: async () => [fakeModel], onDidChangeChatModels: () => ({ dispose() {} }) },
  extensions: { getExtension: () => null },
  LanguageModelTextPart: class { constructor(v) { this.value = v; } },
  LanguageModelDataPart: { image: (data, mime) => ({ data, mime }) },
  LanguageModelChatMessage: { User: (parts) => ({ role: 'user', parts }) },
  CancellationTokenSource: class { constructor() { this.token = {}; } cancel() {} dispose() {} },
  LanguageModelError: class extends Error {},
};

const origLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscodeMock : origLoad.call(this, request, ...rest); };
const ext = require('../src/extension');
const secretBox = new Map();
const secrets = { get: async (k) => secretBox.get(k), store: async (k, v) => { secretBox.set(k, v); }, delete: async (k) => { secretBox.delete(k); } };
const context = { subscriptions: [], extensionUri: uri(EXT), extensionPath: EXT, globalState: memento, secrets, extension: { packageJSON: require('../package.json') } };

let seq = 0;
async function ask(type, args = {}) {
  const reqId = ++seq; await onMessage({ type, reqId, ...args });
  const r = posted.find((m) => m.type === 'reply' && m.reqId === reqId);
  assert.ok(r, `no reply to ${type}`);
  return r;
}

let api = null;
test('activation registers commands and opens the panel with a safe HTML page', async () => {
  api = ext.activate(context);
  assert.ok(registered['mobileAgent.open'] && registered['mobileAgent.uploadFramework']);
  assert.ok(webview.html.length > 200, 'panel opens by itself after install/update');
  assert.equal(store.get('mobileAgent.openedForVersion'), require('../package.json').version, 'only once per version');
  registered['mobileAgent.open']();
  assert.ok(webview.html.length > 200);
  assert.doesNotMatch(webview.html, /\{\{\w+\}\}/, 'all template placeholders replaced');
  const nonce = /nonce-([^']+)'/.exec(webview.html)[1];
  assert.match(webview.html, new RegExp(`<script nonce="${nonce.replace(/[+/=]/g, '\\$&')}"`));
  assert.ok(typeof onMessage === 'function');
});

test('first run: no clients; then add a client', async () => {
  let r = await ask('getState');
  assert.equal(r.ok, true);
  assert.equal(r.data.clients.length, 0);
  assert.equal(r.data.home, HOME);
  r = await ask('createClient', { name: 'Acme Bank' });
  assert.equal(r.ok, true);
  assert.equal(r.data.client.name, 'Acme Bank');
  assert.equal(r.data.client.locatorForge.url, 'http://192.0.2.10:8000');
  r = await ask('createClient', { name: 'acme bank' });
  assert.equal(r.ok, false);
  assert.match(r.error, /already exists/);
});

test('upload existing framework (folder) -> scan saved for the active client', async () => {
  const r = await ask('uploadFramework', { kind: 'folder' });
  assert.equal(r.ok, true, r.error);
  const st = r.data.state;
  assert.equal(st.scan.assessment.scenario, 'A');
  assert.equal(st.client.framework.sourceType, 'folder');
  assert.ok(fs.existsSync(path.join(HOME, 'clients', 'acme-bank', 'framework-scan.json')));
  assert.ok(fs.existsSync(path.join(HOME, 'clients', 'acme-bank', 'framework-profile.json')));
  assert.ok(!('rows' in st.scan.locators), 'UI summary does not ship every locator row');
});

test('"Read again" re-reads the project (the progress task returns a promise, as VS Code requires)', async () => {
  const r = await ask('rescan');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.state.scan.assessment.scenario, 'A');
});

test('cancelling the folder dialog changes nothing', async () => {
  openDialogResult = undefined;
  const r = await ask('uploadFramework', { kind: 'folder' });
  assert.equal(r.data.cancelled, true);
  openDialogResult = [{ fsPath: FIXTURE }];
});

test('literal secret is refused through the UI path', async () => {
  const st = (await ask('getState')).data;
  const r = await ask('updateClient', { client: { ...st.client, environments: [{ name: 'QA', secrets: { PIN: '1234' } }] } }); // secret-scan: ignore (fake value)
  assert.equal(r.ok, false);
  assert.match(r.error, /env:/);
});

test('Copilot: status, models, test request, vision probe', async () => {
  let r = await ask('copilotStatus');
  assert.equal(r.data.status.state, 'available');
  assert.equal(r.data.models[0].included, true);
  assert.equal(r.data.models[0].vision, 'unknown', 'vision is never assumed');
  r = await ask('copilotTest', { modelId: 'gpt-4.1' });
  assert.equal(r.data.text, 'Copilot is connected to Mobile Automation Agent.');
  r = await ask('copilotProbe', { modelId: 'gpt-4.1' });
  assert.equal(r.data.ok, true);
  assert.ok(sentParts.some((p) => p.mime === 'image/png'), 'probe actually sent an image');
  r = await ask('copilotStatus');
  assert.equal(r.data.models[0].vision, true, 'probe result remembered');
});

test('import flow: pick file -> preview -> remap -> Copilot suggestion -> import -> list -> suite -> status', async () => {
  openDialogResult = [{ fsPath: path.join(__dirname, 'fixtures', 'testcases', 'acme-testcases.xlsx') }];
  let r = await ask('importPick');
  assert.equal(r.ok, true, r.error);
  let p = r.data;
  assert.equal(p.sheets.length, 2);
  assert.equal(p.headerRow, 3);
  assert.equal(p.stats.cases, 5);
  assert.equal(p.willAdd, 5);
  assert.equal(p.mapping.find((m) => m.header === 'Created').field, '');
  // user maps "Polarity" to type; the previous "type" holder (none) is fine; then Copilot fills "Created" -> type? no: type already used
  r = await ask('importConfigure', { mapping: [{ col: 10, field: 'type' }] });
  p = r.data;
  assert.equal(p.mapping[10].field, 'type');
  assert.equal(p.mapping[10].byUser, true);
  r = await ask('importSuggest');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.aiApplied, 0, 'Copilot cannot override a used field or a mapped column');
  assert.match(sentParts[0].value, /"Test Case ID"/);
  assert.doesNotMatch(sentParts[0].value, /Launch the app/, 'only headers are sent, never test-case content');
  // header row change re-detects mapping
  r = await ask('importConfigure', { headerRow: 1 });
  assert.equal(r.data.stats.cases, 0);
  r = await ask('importConfigure', { headerRow: 3 });
  assert.equal(r.data.stats.cases, 5);
  // switch to the Merchant sheet and back
  r = await ask('importConfigure', { sheetIndex: 1 });
  assert.equal(r.data.stats.cases, 1);
  r = await ask('importConfigure', { sheetIndex: 0 });
  r = await ask('importCommit');
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.data.diff, { added: 5, changed: 0, unchanged: 0, missing: 0 });
  assert.equal(r.data.frameworkChecked, true);
  assert.ok(fs.readdirSync(path.join(HOME, 'clients', 'acme-bank', 'testcases', 'sources')).length === 1, 'original kept');

  r = await ask('casesList');
  assert.equal(r.data.cases.length, 5);
  assert.equal(r.data.cases[0].status, 'not-automated');
  r = await ask('suiteAdd', { name: 'Smoke', keys: ['ACME_TOPUP_01', 'ACME_TOPUP_03'] });
  r = await ask('casesSetStatus', { keys: ['ACME_TOPUP_04'], status: 'cannot-automate' });
  r = await ask('casesList');
  assert.deepEqual(r.data.suites, [{ name: 'Smoke', count: 2 }]);
  assert.deepEqual(r.data.cases.find((c) => c.key === 'ACME_TOPUP_01').suites, ['Smoke']);
  r = await ask('caseDetail', { key: 'ACME_TOPUP_03' });
  assert.deepEqual(r.data.source.rows, [6, 8]);
  assert.equal(r.data.labels.expected, 'Expected result');
  // 0.10.26: the case's own mobile number / amount, and editing an imported case, through the UI protocol
  r = await ask('caseSetData', { keys: ['ACME_TOPUP_01', 'ACME_TOPUP_03'], values: { mobile_number: '0612345678', amount: '100' } });
  assert.equal(r.data.changed, 2);
  r = await ask('caseSetData', { keys: ['ACME_TOPUP_01'], values: { amount: 'lots' } });
  assert.match(r.error, /must be a number/);
  r = await ask('caseEdit', { key: 'ACME_TOPUP_03', fields: { expected: 'Top-up done' } });
  assert.equal(r.data.changed, true);
  assert.equal(r.data.detail.fields.expected, 'Top-up done');
  assert.deepEqual(r.data.detail.data, { mobile_number: '0612345678', amount: '100' });
  assert.ok(r.data.detail.editable.includes('steps'));
  r = await ask('casesList');
  const t3 = r.data.cases.find((c) => c.key === 'ACME_TOPUP_03');
  assert.equal(t3.edited, true); assert.deepEqual(t3.data, { mobile: true, pin: false, amount: true });
  r = await ask('caseRevertEdit', { key: 'ACME_TOPUP_03' });
  assert.ok(!r.data.edited);
  r = await ask('dataFilesGet', {});
  assert.ok(r.data.noProject || Array.isArray(r.data.files));
  const st = (await ask('getState')).data;
  assert.equal(st.caseCount, 5);

  // re-import same file: nothing changes
  r = await ask('importPick'); assert.equal(r.data.willAdd, 0); assert.equal(r.data.willStay, 5);
  await ask('importCancel');
});

test('existing framework: house style learned, editable, used for understanding and preview (C26)', async () => {
  let r = await ask('styleGet');
  assert.equal(r.ok, true, r.error);
  const s = r.data.effective;
  assert.ok(s && s.login && /Consumerlogin/.test(s.login.statement), 'login call learned from the tests');
  assert.equal(s.test.guardFlag, 'sessionErrors');
  r = await ask('styleSave', { loginStatement: 'Consumerlogin("0612345678", "1234");' });
  assert.equal(r.ok, false, 'a real number/PIN in the login call is refused');
  r = await ask('styleSave', { loginStatement: 'Consumerlogin(DataDriven.getUserByStatus("SY2"), DataDriven.getUserPinByStatus("SY2"));', defaultGroup: 'Smoke' });
  assert.equal(r.ok, true, r.error);
  assert.match(r.data.effective.login.statement, /SY2/);
  // the framework logs in itself -> no login question
  r = await ask('genAnalyze', { keys: ['ACME_TOPUP_01'] });
  assert.equal(r.ok, true, r.error);
  assert.ok(!r.data.analyses[0].questions.some((q) => q.qid === 'login'));
  r = await ask('genPreview', { keys: ['ACME_TOPUP_01'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.styled, true);
  const t = r.data.files.find((f) => /src\/test\/java\/tests\/acme\/Consumer\/\w+Test\.java$/.test(f.path));
  assert.ok(t, r.data.files.map((f) => f.path).join(', '));
  assert.match(t.content, /extends TestInit/);
  assert.match(t.content, /Consumerlogin\(DataDriven\.getUserByStatus\("SY2"\)/);
  assert.ok(r.data.appends.some((a) => /TestCases\.properties$/.test(a.file)));
  // existing project classes are never in the output
  assert.ok(!r.data.files.some((f) => fs.existsSync(path.join(FIXTURE, f.path))), 'no existing file is overwritten');
});

test('C15: screenshots go to Copilot only after a person allows it for this client', async () => {
  let r = await ask('screenAskCopilot', { useScreenshot: false });
  assert.equal(r.ok, false); assert.match(r.error, /Capture a screen first/);
  // a captured screen (as the runtime returns it), with an unnamed icon
  const shot = path.join(HOME, 'shot.png'); fs.writeFileSync(shot, Buffer.from('89504e470d0a1a0a', 'hex'));
  api.panel.lastCapture = { screenshotFile: shot, elements: [{ index: 0, kind: 'button', label: 'Next', bounds: [0, 0, 10, 10] }, { index: 1, kind: 'image', label: '', bounds: [0, 20, 10, 10] }] };
  r = await ask('screenAskCopilot', { useScreenshot: true });
  assert.equal(r.ok, false, 'not allowed yet');
  assert.match(r.error, /not allowed/);
  r = await ask('setScreenshotConsent', { allow: true, confirmText: 'yes' });
  assert.equal(r.ok, false); assert.match(r.error, /I agree/);
  // the normal client form cannot switch it on
  const st = (await ask('getState')).data;
  r = await ask('updateClient', { client: { ...st.client, ai: { allowScreenshots: true } } });
  assert.equal(r.ok, true, r.error); assert.equal(r.data.client.ai.allowScreenshots, false);
  r = await ask('setScreenshotConsent', { allow: true, confirmText: 'I agree' });
  assert.equal(r.ok, true, r.error); assert.equal(r.data.client.ai.allowScreenshots, true);
  assert.ok(r.data.client.ai.screenshotConsent.at);
  sentParts = null;
  r = await ask('screenAskCopilot', { useScreenshot: true });
  assert.equal(r.ok, true, r.error);
  assert.ok(sentParts.some((p) => p.mime === 'image/png'), 'screenshot sent once allowed');
  r = await ask('setScreenshotConsent', { allow: false });
  assert.equal(r.data.client.ai.allowScreenshots, false);
  assert.equal(r.data.client.ai.screenshotConsent.history.length, 2);
  sentParts = null;
  r = await ask('screenAskCopilot', { useScreenshot: false });
  assert.equal(r.ok, true, r.error);
  assert.ok(!sentParts.some((p) => p.mime === 'image/png'), 'text only');
  api.panel.lastCapture = null;
});

test('computer setup: doctor reports through the UI protocol', async () => {
  const r = await ask('doctor');
  assert.equal(r.ok, true, r.error);
  assert.ok(r.data.checks.length >= 10);
  assert.ok('android' in r.data.ready);
});

test('create a standard framework through the UI: generated, compiled (if Maven), scanned as Scenario A', { timeout: 900000 }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-create-'));
  openDialogResult = [{ fsPath: parent }];
  // give the client an app + environment first, like a user would
  const st = (await ask('getState')).data;
  await ask('updateClient', { client: { ...st.client, projects: [{ name: 'Consumer', apps: [{ name: 'Acme Pay', androidPackage: 'com.acme.pay' }] }], environments: [{ name: 'QA', secrets: { PIN: 'env:ACME_PIN' } }] } });
  const r = await ask('createFramework');
  assert.equal(r.ok, true, r.error);
  assert.equal(path.basename(r.data.target), 'acmebank-mobile-automation');
  assert.equal(r.data.missingApp, false);
  if (r.data.compile.ran) assert.equal(r.data.compile.ok, true, r.data.compile.output);
  assert.equal(r.data.state.client.framework.sourceType, 'generated');
  assert.equal(r.data.state.scan.assessment.scenario, 'A');
  assert.match(fs.readFileSync(path.join(r.data.target, 'src', 'test', 'resources', 'config', 'qa.properties'), 'utf8'), /android\.appPackage=com\.acme\.pay/);
  // second time: folder exists -> refused, nothing overwritten
  const again = await ask('createFramework');
  assert.equal(again.ok, false);
  assert.match(again.error, /already exists/);
});

test('generate scripts through the UI: understand -> answer -> locators -> Copilot -> preview -> write -> compile', { timeout: 900000 }, async () => {
  const keys = ['ACME_TOPUP_01', 'ACME_TOPUP_02', 'ACME_TOPUP_03', 'ACME_TOPUP_04', 'ACME_TOPUP_04#2'];
  let r = await ask('genAnalyze', { keys });
  assert.equal(r.ok, true, r.error);
  assert.ok(r.data.analyses.every((a) => a.questions.some((q) => q.qid === 'login')), 'login must be confirmed first');
  r = await ask('genAnswer', { key: 'ACME_TOPUP_01', kind: 'login', answer: { user: '0612345678', secret: '1234' } }); // secret-scan: ignore (fake value)
  assert.equal(r.ok, false);
  assert.match(r.error, /environment variable reference/);
  r = await ask('genAnswer', { key: 'ACME_TOPUP_01', kind: 'login', answer: { user: '0612345678', secret: 'env:ACME_QA_PIN' } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.ready, true);
  r = await ask('genAnswer', { key: 'ACME_TOPUP_03', qid: 'value:pin', kind: 'secret', answer: 'env:ACME_QA_PIN' });
  assert.equal(r.ok, true, r.error);
  for (const [k, t, scr, strat, val] of [['ACME_TOPUP_01', 'Account Top-up', 'Home', 'accessibilityId', 'Account Top-up'], ['ACME_TOPUP_02', 'amount', 'Topup', 'accessibilityId', 'Amount'], ['ACME_TOPUP_02', 'Next', 'Topup', 'accessibilityId', 'Next']]) {
    r = await ask('genAddLocator', { key: k, target: t, name: t, screen: scr, platform: 'both', strategy: strat, value: val });
    assert.equal(r.ok, true, r.error);
    assert.ok(r.data.matches[t].linked, `${t} linked`);
  }
  for (const [name, val, strat] of [['Mobile number', 'com.acme.pay:id/et_msisdn', 'id'], ['PIN', 'com.acme.pay:id/et_pin', 'id'], ['Log in', 'Login', 'accessibilityId']]) {
    r = await ask('genAddLocator', { name, screen: 'Login', platform: 'android', strategy: strat, value: val });
    assert.equal(r.ok, true, r.error);
  }
  r = await ask('genAskCopilot', { key: 'ACME_TOPUP_03' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.data.suggestions.map((s) => s.sentence), ['Summary screen is displayed']);
  assert.match(sentParts[0].value, /TEST CASE ACME_TOPUP_03/);
  assert.doesNotMatch(sentParts[0].value, /ACME_TOPUP_01/, 'only this test case is sent');
  r = await ask('genAnswer', { key: 'ACME_TOPUP_03', qid: 'check:1', kind: 'step', answer: 'Summary screen is displayed' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.matches.PIN.candidates[0].screen, 'Login');
  assert.equal(r.data.matches.PIN.candidates[0].otherScreen, true, 'PIN from the Login screen is flagged on the top-up flow');
  assert.equal(r.data.matches.Next.candidates[0].otherScreen, false, 'Topup = Account Top-up');
  r = await ask('genPreview', { keys });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.data.lint.filter((i) => i.level === 'error'), []);
  const ready = r.data.cases.filter((c) => !c.draft).map((c) => c.id);
  assert.deepEqual(ready, ['ACME_TOPUP_01', 'ACME_TOPUP_02']);
  r = await ask('genWrite');
  assert.equal(r.ok, true, r.error);
  if (r.data.compile.ran) assert.equal(r.data.compile.ok, true, r.data.compile.output);
  assert.ok(r.data.written.created.some((p) => p.endsWith('AccountTopUpTest.java')));
  const list = (await ask('casesList')).data.cases;
  assert.equal(list.find((c) => c.key === 'ACME_TOPUP_01').status, 'automated');
  assert.equal(list.find((c) => c.key === 'ACME_TOPUP_03').status, 'draft');
  r = await ask('genWrite');
  assert.equal(r.ok, false, 'must preview again before writing');
  const locs = (await ask('locatorsList')).data.elements;
  assert.ok(locs.some((e) => e.key === 'login.pin' && e.strategies[0].source === 'user'));
});

test('self-healing review: list, approve (repo updated, old locator marked broken), no double decisions, pick a candidate', async () => {
  const st = (await ask('getState')).data;
  const dir = path.join(st.client.framework.path, 'target', 'healing');
  fs.mkdirSync(dir, { recursive: true });
  const base = { time: new Date().toISOString(), action: 'tap', test: 'verifyAmount', status: 'pending', cause: 'LOCATOR_CHANGED', causeExplanation: 'x', evidence: 'y' };
  fs.writeFileSync(path.join(dir, '20261120-000000-001-next.json'), JSON.stringify({ ...base, element: 'Next', repoKey: 'topup.next', decision: 'AUTO_RETRY', explanation: 'sure',
    failedLocators: '[AppiumBy.accessibilityId: Next]', replacement: { strategy: 'id', value: 'com.acme.pay:id/btn_next_v2' }, candidates: [] }));
  fs.writeFileSync(path.join(dir, '20261120-000000-002-amount.json'), JSON.stringify({ ...base, element: 'amount', decision: 'NEEDS_APPROVAL', explanation: 'two look alike',
    failedLocators: '[AppiumBy.accessibilityId: Amount]', candidates: [{ label: 'Amount', confidence: 0.7, locators: [{ strategy: 'id', value: 'com.acme.pay:id/amount_v2', unique: true }] }, { label: 'Fee', confidence: 0.65, locators: [] }] }));
  let r = await ask('healingList');
  assert.equal(r.data.records.length, 2);
  r = await ask('healingDecide', { file: '20261120-000000-001-next.json', decision: 'approve' });
  assert.equal(r.ok, true, r.error);
  let el = (await ask('locatorsList')).data.elements.find((e) => e.key === 'topup.next');
  assert.ok(el.strategies.some((s) => s.value === 'com.acme.pay:id/btn_next_v2' && s.source === 'healing'), 'approved locator saved');
  assert.ok(el.strategies.find((s) => s.value === 'Next').broken, 'the locator that failed is marked broken');
  r = await ask('healingDecide', { file: '20261120-000000-001-next.json', decision: 'approve' });
  assert.equal(r.ok, false, 'cannot decide twice');
  r = await ask('healingDecide', { file: '20261120-000000-002-amount.json', decision: 'approve', candidate: 1 });
  assert.equal(r.ok, false, 'a candidate without a unique locator cannot be used');
  r = await ask('healingDecide', { file: '20261120-000000-002-amount.json', decision: 'approve', candidate: 0 });
  assert.equal(r.ok, true, r.error);
  el = (await ask('locatorsList')).data.elements.find((e) => e.key === 'topup.amount');
  assert.ok(el.strategies.some((s) => s.value === 'com.acme.pay:id/amount_v2'));
  r = await ask('genPreview', { keys: ['ACME_TOPUP_02'] });
  const page = r.data.files.find((f) => f.path.endsWith('TopupPage.java')).content;
  assert.match(page, /btn_next_v2/, 'regenerated code uses the approved locator');
  assert.doesNotMatch(page, /accessibilityId\("Next"\)/, 'and no longer the broken one');
});

test('Copilot not signed in -> clear status, no crash', async () => {
  const save = vscodeMock.lm.selectChatModels;
  vscodeMock.lm.selectChatModels = async () => [];
  vscodeMock.extensions.getExtension = () => ({});
  const r = await ask('copilotStatus');
  assert.equal(r.data.status.state, 'notSignedIn');
  vscodeMock.lm.selectChatModels = save;
});

test('LocatorForge: an app build is sent only after a person confirms, and each upload is recorded', async () => {
  const lfMod = require('../src/integrations/locatorForge');
  const save = { up: lfMod.uploadBuild, ex: lfMod.exportCsv, warn: vscodeMock.window.showWarningMessage, dlg: openDialogResult };
  let uploads = 0;
  lfMod.uploadBuild = async () => { uploads++; return { session_id: 's1', element_count: 1, screen_count: 1, app_type: 'native' }; };
  lfMod.exportCsv = async () => 'screen,element,locator_type,locator\nLogin,Login button,id,com.acme:id/login\n';
  openDialogResult = [{ fsPath: path.join(HOME, 'app-release.apk') }];
  try {
    vscodeMock.window.showWarningMessage = async () => undefined; // person closes the dialog
    let r = await ask('lfUpload', { mode: 'native' });
    assert.equal(r.ok, true, r.error); assert.equal(r.data.cancelled, true); assert.equal(uploads, 0, 'nothing sent without confirmation');
    let warned = null;
    vscodeMock.window.showWarningMessage = async (msg, opts, btn) => { warned = { msg, opts }; return btn; };
    r = await ask('lfUpload', { mode: 'native' });
    assert.equal(r.ok, true, r.error); assert.equal(uploads, 1);
    assert.equal(warned.opts.modal, true); assert.match(warned.opts.detail, /no login/);
    const st = (await ask('getState')).data;
    const log = st.client.locatorForge.uploads;
    assert.equal(log.length, 1); assert.equal(log[0].file, 'app-release.apk');
  } finally {
    Object.assign(lfMod, { uploadBuild: save.up, exportCsv: save.ex }); vscodeMock.window.showWarningMessage = save.warn; openDialogResult = save.dlg;
  }
});

test('re-running failed tests: refused clearly when the run is unknown or had no failures', async () => {
  let r = await ask('runRetryFailed', { id: 'no-such-run' });
  assert.equal(r.ok, false); assert.match(r.error, /Run not found/);
  r = await ask('copilotStatus');
  assert.ok(r.data.usage && typeof r.data.usage.requests === 'number', 'Copilot use today is reported');
  r = await ask('copilotClearCache'); assert.equal(r.ok, true);
});

test('cloud devices: access key only in secret storage, upload needs confirmation, login removable', async () => {
  const CLOUD = require('../src/integrations/cloud');
  const save = { check: CLOUD.checkLogin, up: CLOUD.uploadApp, warn: vscodeMock.window.showWarningMessage, dlg: openDialogResult };
  CLOUD.checkLogin = async (cfg, key) => ({ ok: key === 'fake-cloud-key-1', message: 'checked' });
  let uploads = 0; CLOUD.uploadApp = async () => { uploads++; return { appId: 'lt://APP9', file: 'app.apk', platform: 'android', at: new Date().toISOString() }; };
  try {
    let r = await ask('cloudGet'); assert.equal(r.ok, true, r.error); assert.equal(r.data.configured, false); assert.equal(r.data.providers.length, 3);
    r = await ask('cloudSave', { provider: 'lambdatest', username: 'qa.user', accessKey: 'fake-cloud-key-1' }); // secret-scan: ignore (fake value)
    assert.equal(r.ok, true, r.error); assert.equal(r.data.check.ok, true); assert.equal(r.data.hasKey, true);
    const file = fs.readFileSync(path.join(HOME, 'clients', 'acme-bank', 'client.json'), 'utf8');
    assert.doesNotMatch(file, /fake-cloud-key-1/, 'key never written to client.json');
    assert.ok(!JSON.stringify(r.data).includes('fake-cloud-key-1'), 'key never sent back to the page');
    r = await ask('cloudSave', { provider: 'lambdatest', username: 'qa.user', accessKey: '' });
    assert.equal(r.data.check.ok, true, 'empty key box keeps the saved key');
    r = await ask('cloudSetDevice', { device: { name: 'Galaxy S23', platform: 'android', version: '13' } });
    assert.equal(r.ok, true, r.error); assert.equal(r.data.ready, true);
    openDialogResult = [{ fsPath: path.join(HOME, 'app.apk') }];
    vscodeMock.window.showWarningMessage = async () => undefined;
    r = await ask('cloudUpload'); assert.equal(r.data.cancelled, true); assert.equal(uploads, 0, 'nothing sent without confirmation');
    vscodeMock.window.showWarningMessage = async (m, o, btn) => btn;
    r = await ask('cloudUpload'); assert.equal(r.ok, true, r.error); assert.equal(uploads, 1); assert.equal(r.data.apps.android.appId, 'lt://APP9');
    r = await ask('cloudSetApp', { platform: 'android', appId: 'not an id' }); assert.equal(r.ok, false);
    r = await ask('runPlan'); assert.equal(r.ok, true, r.error); assert.equal(r.data.cloud.providerName, 'LambdaTest');
    r = await ask('cloudForget'); assert.equal(r.data.configured, false); assert.equal(secretBox.size, 0, 'key removed from secret storage');
  } finally {
    Object.assign(CLOUD, { checkLogin: save.check, uploadApp: save.up }); vscodeMock.window.showWarningMessage = save.warn; openDialogResult = save.dlg;
  }
});
