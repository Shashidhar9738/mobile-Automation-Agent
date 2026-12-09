'use strict';
// 0.10.x panel handlers found by the user on 8 Dec: Copilot review after "Write", "Add the Reviewer" twice
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let asked = []; let answer = 'Add';
const vscodeMock = {
  workspace: { getConfiguration: () => ({ get: (k, d) => d }) },
  window: { showInformationMessage: async (msg, ...opts) => { asked.push(msg); return answer; }, showWarningMessage: async () => answer },
  Uri: { file: (p) => ({ fsPath: p }) },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscodeMock : origLoad.call(this, request, ...rest); };
const { Panel } = require('../src/panel');
Module._load = origLoad;
const H = Panel.prototype.handlers;

const project = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-v010p-'));
  const rel = 'src/test/java/tests/LoginTest.java';
  fs.mkdirSync(path.join(root, 'src/test/java/tests'), { recursive: true });
  fs.writeFileSync(path.join(root, rel), 'package tests;\n/**\n * LG_01 - Login\n */\npublic class LoginTest { @Test public void a() { } }\n');
  return { root, rel };
};
const fakePanel = (root, extra = {}) => ({
  pendingGen: null,
  genCtx: () => ({ id: 'demo', client: { name: 'Demo', framework: { path: root } }, cases: { load: () => ({ cases: { k1: { id: 'LG_01', fields: { title: 'Login' }, steps: ['Tap Login'] } } }) } }),
  frameworkRules: () => '',
  copilot: { complete: async (prompt) => { extra.prompts.push(prompt); return { text: '[]', model: 'test-model' }; } },
});

test('Ask Copilot to review a test class still works after "Write" (the preview is gone, the file is read from the project)', async () => {
  const { root, rel } = project(); const prompts = [];
  const r = await H.genCopilotReview.call(fakePanel(root, { prompts }), { path: rel });
  assert.equal(r.model, 'test-model');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /LoginTest/);
  await assert.rejects(H.genCopilotReview.call(fakePanel(root, { prompts }), { path: 'src/test/java/tests/GoneTest.java' }), /not in the project any more/);
  await assert.rejects(H.genCopilotReview.call(fakePanel(root, { prompts }), { path: '../../outside/Evil.java' }), /not in the project any more/);
});

test('"Add the Reviewer to GitHub Copilot Chat" a second time asks nothing and changes nothing', async () => {
  const { root } = project(); asked = []; answer = 'Add';
  const p = fakePanel(root, { prompts: [] });
  const first = await H.reviewInstallAgent.call(p);
  assert.equal(asked.length, 1); assert.ok(!first.unchanged);
  const dest = path.join(root, '.github', 'agents', 'MobileAgentReviewer.agent.md');
  const second = await H.reviewInstallAgent.call(p);
  assert.equal(second.unchanged, true); assert.equal(asked.length, 1, 'no second question');
  assert.ok(!fs.existsSync(`${dest}.agent-backup`), 'no backup of the agent\'s own file');
  // a file with the same name written by someone else is kept as .agent-backup
  fs.writeFileSync(dest, '# our team agent\n'); answer = 'Update';
  await H.reviewInstallAgent.call(p);
  assert.match(asked[asked.length - 1], /not written by the agent/);
  assert.equal(fs.readFileSync(`${dest}.agent-backup`, 'utf8'), '# our team agent\n');
});

test('Dashboard: a failing test of the team\'s own suite shows under "Failing now" and "Unstable"', () => {
  const { ClientStore } = require('../src/core/clientStore'); const { RunStore } = require('../src/run/runStore');
  const store = new ClientStore(fs.mkdtempSync(path.join(os.tmpdir(), 'maa-dash-'))); const c = store.create('Dash Bank');
  const rs = new RunStore(store.dir(c.id)); const t = (status) => [{ className: 'tests.LoginTest', method: 'wrongPin', status, error: status === 'FAIL' ? { message: 'no error shown' } : null }];
  rs.save({ id: '20261201-100000', startedAt: '2026-12-01T10:00:00Z', status: 'passed', mode: 'suite', tests: t('PASS'), totals: { total: 1, passed: 1, failed: 0, skipped: 0 } });
  rs.save({ id: '20261202-100000', startedAt: '2026-12-02T10:00:00Z', status: 'failed', mode: 'suite', tests: t('FAIL'), totals: { total: 1, passed: 0, failed: 1, skipped: 0 } });
  const d = H.dashboard.call({ store, activeId: () => c.id });
  assert.deepEqual(d.failingNow.map((x) => [x.id, x.message]), [['LoginTest.wrongPin', 'no error shown']]);
  assert.deepEqual(d.flaky.map((x) => [x.id, x.pattern]), [['LoginTest.wrongPin', 'FAIL PASS']]);
});
