'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runCopilotSelfTest } = require('../src/ai/selfTest');

function fake(vision) {
  return {
    status: async () => ({ state: 'available', message: 'connected' }),
    models: async () => [{ id: 'm1', name: 'Model 1', included: true }],
    pick: async () => ({ id: 'm1' }),
    complete: async () => ({ text: 'Copilot is connected to Mobile Automation Agent.', model: 'm1' }),
    findVisionModel: async () => { const tried = [{ id: 'm1', ok: vision, detail: vision ? 'red' : 'This model cannot read images' }]; if (vision) return { model: { id: 'm1' }, tried }; const e = new Error('none'); e.code = 'NO_VISION'; e.tried = tried; throw e; },
  };
}

for (const vision of [false, true]) {
  test('self-test: a model that ' + (vision ? 'reads' : 'cannot read') + ' pictures ' + (vision ? 'passes' : 'fails') + ' the picture check', async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'selftest-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const r = await runCopilotSelfTest(fake(vision), home);
    const step = r.steps.find((s) => /pictures/.test(s.name));
    assert.equal(step.ok, vision);
    assert.equal(r.passed, r.steps.filter((s) => s.ok).length);
    if (!vision) assert.ok(r.passed < r.total);
  });
}

test('the Copilot screen does not claim that a model is free of charge on every plan', () => {
  const src = fs.readFileSync(path.join(__dirname, '../media/panel.js'), 'utf8');
  assert.ok(!src.includes('<span class="badge ok">included</span>'));
  assert.ok(src.includes('usually included in paid plans'));
});
