'use strict';
// Team feedback of 9 Dec: Copilot models, LambdaTest tunnel details, standard framework quality
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CopilotProvider } = require('../src/ai/copilot');
const LT = require('../src/integrations/ltTunnel');

function fakeVscode(models) {
  return {
    lm: { selectChatModels: async () => models }, extensions: { getExtension: () => null },
    LanguageModelTextPart: class { constructor(v) { this.value = v; } }, LanguageModelChatMessage: { User: (parts) => ({ parts }) },
    CancellationTokenSource: class { constructor() { this.token = {}; } cancel() {} dispose() {} }, LanguageModelError: class extends Error {},
  };
}
const memento = () => { const m = new Map(); return { get: (k) => m.get(k), update: async (k, v) => { m.set(k, v); } }; };
const asked = [];
const model = (id, fail) => ({ id, name: id, family: id, sendRequest: async () => { asked.push(id); if (fail) throw new Error(fail); return { text: (async function* () { yield `from ${id}`; })() }; } });

test('Copilot: helper models are not offered, and the count says what can be used', async () => {
  const p = new CopilotProvider(fakeVscode([model('gpt-4o-mini'), model('copilot-utility-small'), model('copilot-dictation-cleanup-nano'), model('gpt-5.6-luna')]), memento());
  assert.deepEqual((await p.models()).map((m) => m.id), ['gpt-4o-mini', 'gpt-5.6-luna']);
  assert.match((await p.status()).message, /2 model\(s\) you can use/);
});

test('Copilot: a model that refuses the request falls back to the next model (not for an exact model)', async () => {
  asked.length = 0;
  const p = new CopilotProvider(fakeVscode([model('gpt-4o-mini', 'Request Failed: 400 {"error":{"code":"model_not_supported"}}'), model('gpt-5.6-luna')]), memento());
  const r = await p.complete('hello', { cache: false });
  assert.equal(r.model, 'gpt-5.6-luna'); assert.deepEqual(asked, ['gpt-4o-mini', 'gpt-5.6-luna']); assert.ok(r.fellBack);
  await assert.rejects(p.complete('hello', { cache: false, modelId: 'gpt-4o-mini', exact: true }), /refused/);
  // an error that is not about the model is not retried
  const q = new CopilotProvider(fakeVscode([model('gpt-4o-mini', 'socket hang up'), model('gpt-5.6-luna')]), memento()); asked.length = 0;
  await assert.rejects(q.complete('hello', { cache: false }), /socket hang up/); assert.deepEqual(asked, ['gpt-4o-mini']);
});

test('LambdaTest tunnel: details for team and agent projects, and when it is used', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-lt-'));
  const java = path.join(root, 'src/test/java/base'); fs.mkdirSync(java, { recursive: true });
  assert.deepEqual(LT.tunnelInfo(root, {}), { kind: 'none' });
  fs.writeFileSync(path.join(java, 'Tunnel.java'), 'import com.lambdatest.tunnel.Tunnel;\nclass T { static final String TUNNEL_NAME = "TeamTunnel"; }\n');
  const team = LT.tunnelInfo(root, {});
  assert.equal(team.kind, 'team'); assert.equal(team.name, 'TeamTunnel'); assert.equal(team.state, 'missing');
  assert.match(LT.problem(team), /LT_Windows\.zip/);
  fs.mkdirSync(path.join(root, '.lambdatest')); fs.writeFileSync(team.exe, 'blocked page');
  assert.equal(LT.tunnelInfo(root, {}).state, 'broken');
  assert.equal(LT.wanted(team, ''), true); assert.equal(LT.wanted(team, 'false'), false);
  const agent = LT.tunnelInfo(root, { generated: true, toolsDir: path.join(root, 'tools'), clientId: 'demo bank' });
  assert.equal(agent.kind, 'agent'); assert.equal(agent.name, 'maa-demo-bank');
  assert.equal(LT.wanted(agent, ''), false, 'off unless switched on'); assert.equal(LT.wanted(agent, 'true'), true);
});

test('A new standard framework is clean for the Framework Doctor and has self-healing off (phase 2)', async () => {
  const S = require('../src/generator/standardFramework'); const { scanDoctor } = require('../src/core/frameworkDoctor');
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'maa-std-')), 'p');
  S.writeFramework(d, S.generateStandardFramework({ clientName: 'Acme Bank', clientId: 'acme-bank', javaVersion: 11, app: { name: 'Acme', androidPackage: 'com.acme.pay' }, environments: [{ name: 'QA', secrets: {} }] }));
  const r = await scanDoctor(d);
  assert.equal(r.score, 100, JSON.stringify(r.findings.map((f) => `${f.rule} ${f.file}:${f.line}`)));
  assert.match(fs.readFileSync(path.join(d, 'src/test/resources/config/qa.properties'), 'utf8'), /^healing\.enabled=false$/m);
});
