'use strict';
/**
 * Tests for the items closed on 25 Nov 2026: secret scan, Copilot answer cache + budgets, deterministic (no-AI) mode,
 * "run the failed tests again", and the cloud-capability extension point in generated frameworks.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../scripts/scan-secrets');
const { CopilotProvider } = require('../src/ai/copilot');
const { NoAIProvider } = require('../src/ai/provider');
const U = require('../src/gen/understand');
const RUN = require('../src/run/runner');
const { generateStandardFramework } = require('../src/generator/standardFramework');

// ---------------------------------------------------------------- secret scan

test('secret scan: this project has no hardcoded secrets', () => {
  const found = scan(path.join(__dirname, '..', '..'));
  assert.deepEqual(found, [], found.map((f) => `${f.file}:${f.line} ${f.rule}`).join('\n'));
});

test('secret scan: finds literal secrets, accepts env: references and placeholders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-scan-'));
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  w('a/qa.properties', 'login.pin=env:ACME_PIN\ndb.password=${DB_PASSWORD}\nui.password.hint=<ask the team>\nlambdaTest.accessKey = abcd1234efgh\n');
  w('src/Constants.java', 'class C {\n  static final String DEFAULT_OTP = "123456";\n  String pin = System.getenv("PIN");\n  boolean password = false;\n}\n'); // secret-scan: ignore (sample)
  w('settings.xml', '<server><password>hunter22</password></server>\n<server><password>${env.PW}</password></server>\n');
  w('b/key.txt', '-----BEGIN RSA PRIVATE KEY-----\n'); // secret-scan: ignore (sample)
  w('c/ok.js', 'const k = { secret: \'env:X\' };\nconst q = secret ? \'secret\' : \'value\';\n');
  const found = scan(dir).map((f) => `${f.file}:${f.line}`).sort();
  assert.deepEqual(found, ['a/qa.properties:4', 'b/key.txt:1', 'settings.xml:1', 'src/Constants.java:2']);
});

// ---------------------------------------------------------------- Copilot cache, budgets, no-AI mode

function fakeVscode({ models }) {
  return {
    lm: { selectChatModels: async () => models },
    extensions: { getExtension: () => null },
    LanguageModelTextPart: class { constructor(v) { this.value = v; } },
    LanguageModelDataPart: { image: (data, mime) => ({ data, mime }) },
    LanguageModelChatMessage: { User: (parts) => ({ parts }) },
    CancellationTokenSource: class { constructor() { this.token = {}; } cancel() {} dispose() {} },
    LanguageModelError: class extends Error {},
  };
}
function memento() { const m = new Map(); return { get: (k) => m.get(k), update: async (k, v) => { m.set(k, v); } }; }
function model(calls) {
  return { id: 'gpt-4.1', name: 'GPT-4.1', family: 'gpt-4.1', maxInputTokens: 1000, countTokens: async (p) => Math.ceil(p.length / 4),
    // a model that can see pictures: answers the red test picture with "red" (D55)
    sendRequest: async (msgs) => { calls.push(msgs[0].parts); const pic = msgs[0].parts.some((x) => x.mime); return { text: (async function* () { yield pic ? `red ${calls.length}` : `answer ${calls.length}`; })() }; } };
}

test('Copilot: identical text questions are answered from memory; pictures and tests always go to Copilot', async () => {
  const calls = []; const p = new CopilotProvider(fakeVscode({ models: [model(calls)] }), memento());
  const a = await p.complete('Name this step');
  const b = await p.complete('Name this step');
  assert.equal(calls.length, 1, 'second identical question did not use Copilot');
  assert.equal(b.text, a.text); assert.equal(b.cached, true);
  await p.complete('Name this step', { cache: false });
  await p.complete('Name this step', { images: [{ data: new Uint8Array([1]), mime: 'image/png' }] });
  // the first screenshot: one tiny picture check of the model (D55), then the real request
  assert.equal(calls.length, 4, 'cache:false and screenshots are never answered from memory');
  assert.deepEqual([p.usage().requests, p.usage().cachedAnswers], [4, 1]);
  await p.complete('Again', { images: [{ data: new Uint8Array([1]), mime: 'image/png' }] });
  assert.equal(calls.length, 5, 'the picture check is remembered: no second check');
  await p.clearCache(); await p.complete('Name this step');
  assert.equal(calls.length, 6, 'forgotten after clearCache');
});

test('Copilot budgets: daily request limit and prompt size are enforced with clear messages', async () => {
  const calls = []; const p = new CopilotProvider(fakeVscode({ models: [model(calls)] }), memento(), { maxRequestsPerDay: 2 });
  await p.complete('one'); await p.complete('two');
  await assert.rejects(p.complete('three'), (e) => e.code === 'AI_BUDGET' && /limit of 2/.test(e.message));
  await p.complete('one').then((r) => assert.equal(r.cached, true, 'remembered answers still work when the limit is reached'));
  const q = new CopilotProvider(fakeVscode({ models: [model([])] }), memento());
  await assert.rejects(q.complete('x'.repeat(4000)), (e) => e.code === 'AI_TOO_LARGE' && /too large/.test(e.message));
});

test('deterministic mode: without Copilot, AI steps are skipped and rule-based understanding still works', async () => {
  const p = new CopilotProvider(fakeVscode({ models: [] }), memento());
  await assert.rejects(p.complete('hi'), (e) => e.code === 'AI_UNAVAILABLE');
  await assert.rejects(new NoAIProvider().complete('hi'), (e) => e.code === 'AI_UNAVAILABLE');
  assert.equal((await new NoAIProvider().status()).state, 'disabled');
  const r = U.parseAction('Enter "500" in the Amount field', {});
  assert.deepEqual([r.action, r.target, r.value], ['type', 'Amount', '500'], 'no AI needed for clear steps');
});

// ---------------------------------------------------------------- runs

test('failed tests of a run can be listed for a re-run', () => {
  const run = { tests: [{ className: 'a.B', method: 'x', status: 'FAIL' }, { className: 'a.B', method: 'y', status: 'PASS' }, { className: 'a.C', method: 'z', status: 'FAIL' }, { className: 'a.C', method: 'z', status: 'FAIL' }] };
  assert.deepEqual(RUN.failedTests(run), ['a.B#x', 'a.C#z']);
  assert.deepEqual(RUN.failedTests({}), []);
  assert.deepEqual(RUN.buildArgs({ tests: RUN.failedTests(run), props: { env: 'qa' } }), ['-B', 'test', '-Dtest=a.B#x,a.C#z', '-Dsurefire.failIfNoSpecifiedTests=false', '-Denv=qa']);
});

// ---------------------------------------------------------------- cloud capability extension point

test('generated framework: any capability.<name> setting becomes an Appium capability (cloud providers)', () => {
  const g = generateStandardFramework({ clientName: 'Acme', app: { androidPackage: 'com.acme.pay' }, environments: [{ name: 'QA' }] });
  const files = Object.fromEntries(g.files.map((f) => [f.path, f.content]));
  const get = (suffix) => { const k = Object.keys(files).find((f) => f.endsWith(suffix)); assert.ok(k, suffix); return files[k]; };
  const driver = get('DriverManager.java');
  assert.match(driver, /withExtraCapabilities\(androidOptions\(\)\)/);
  assert.match(driver, /withExtraCapabilities\(iosOptions\(\)\)/);
  assert.match(driver, /Config\.withPrefix\("capability\."\)/);
  assert.match(driver, /value\.matches\("-\?\\\\d\{1,9\}"\)/, 'Java regex is escaped correctly');
  assert.match(get('Config.java'), /public static Map<String, String> withPrefix\(String prefix\)/);
  assert.match(get('config/qa.properties'), /e.g. capability\.lt:options\.username=env:LT_USERNAME/);
});

test('emulator start: the computer\'s DNS server is passed unless one is already given', () => {
  const doctor = require('../src/env/doctor');
  assert.deepEqual(doctor.withDnsServer(['-avd', 'p'], '192.0.2.53'), ['-avd', 'p', '-dns-server', '192.0.2.53']);
  assert.deepEqual(doctor.withDnsServer(['-avd', 'p', '-dns-server', '8.8.8.8'], '192.0.2.53'), ['-avd', 'p', '-dns-server', '8.8.8.8']);
  assert.deepEqual(doctor.withDnsServer(['-avd', 'p'], null), ['-avd', 'p']);
});
