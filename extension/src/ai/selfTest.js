'use strict';
/**
 * Copilot self-test: runs every Copilot feature of the agent once against the REAL Copilot of this VS Code,
 * with made-up sample data only (no client data, no screenshots of any app). Writes the results to
 * <home>/selftest/copilot-<time>.json so they can be checked.
 */
const fs = require('fs');
const path = require('path');
const TC = require('../import/testCases');
const AI = require('../gen/aiUnderstand');
const U = require('../gen/understand');

async function runCopilotSelfTest(copilot, homeDir) {
  const out = { at: new Date().toISOString(), steps: [] };
  const step = async (name, fn) => {
    const t0 = Date.now();
    try { const r = await fn(); out.steps.push({ name, ok: r.ok !== false, ms: Date.now() - t0, ...r }); } catch (e) { out.steps.push({ name, ok: false, ms: Date.now() - t0, error: e.message }); }
  };
  await step('status', async () => { const s = await copilot.status(); return { ok: s.state === 'available', detail: s.message }; });
  let models = [];
  await step('models', async () => { models = await copilot.models(); return { ok: models.length > 0, detail: models.map((m) => `${m.name} (${m.id})${m.included ? ' usually included in paid plans' : ''}`).join('; ') }; });
  if (!models.length) return write(out, homeDir);
  const picked = await copilot.pick();
  out.model = picked && picked.id;
  await step('test message', async () => {
    const r = await copilot.complete('Reply with exactly this sentence: Copilot is connected to Mobile Automation Agent.', { cache: false, justification: 'Self-test: checking that Copilot answers.' });
    return { ok: /connected to Mobile Automation Agent/i.test(r.text), detail: r.text.trim().slice(0, 200), model: r.model };
  });
  await step('column suggestions', async () => {
    const headers = ['Sl No', 'Scenario Name', 'Pre-Req', 'Test Steps', 'Expected Outcome', 'Module', 'Severity'];
    const r = await copilot.complete(TC.mappingPrompt(headers), { cache: false, justification: 'Self-test: suggesting columns for sample headers.' });
    const map = TC.parseMappingAnswer(r.text, headers.length);
    const got = Object.fromEntries(Object.entries(map || {}).map(([i, f]) => [headers[i], f]));
    return { ok: !!map && got['Test Steps'] === 'steps' && /expected/.test(got['Expected Outcome'] || ''), detail: JSON.stringify(got), model: r.model };
  });
  await step('understanding unclear steps', async () => {
    const tc = { key: 'SELFTEST_1', id: 'SELFTEST_1', fields: { title: 'Top up the account', module: 'Topup', steps: 'Open the top-up screen\nPerform the top up for the amount in test data\nCheck the receipt', expected: 'Receipt shows the amount', testData: 'Amount = 150' } };
    const a = U.analyzeCase(tc, {});
    const p = AI.buildPrompt(a, tc);
    if (!p) return { ok: true, detail: 'nothing unclear in the sample (no request sent)' };
    const r = await copilot.complete(p.prompt, { cache: false, justification: 'Self-test: understanding a made-up test case.' });
    const v = AI.validateAnswer(r.text, p.open, tc);
    return { ok: v.suggestions.length > 0, detail: `${v.suggestions.length} suggestion(s), ${v.rejected.length} rejected: ${v.suggestions.map((s) => `${s.qid} → ${s.sentence}`).join(' | ')}${v.rejected.length ? ` | rejected: ${v.rejected.map((x) => x.reason).join('; ')}` : ''}`, model: r.model };
  });
  await step('naming screen elements (text only)', async () => {
    const els = [{ i: 0, kind: 'button', text: null, near: 'Settings', box: [16, 40, 48, 48] }, { i: 1, kind: 'text', text: 'Settings', near: null, box: [80, 48, 200, 32] }, { i: 2, kind: 'image', text: null, near: 'Search settings', box: [40, 140, 40, 40] }];
    const prompt = ['You help name the elements of ONE mobile app screen for test automation.',
      'Answer ONLY with JSON: {"screen": "<short screen name>", "names": {"<i>": "<short element name, max 4 words>"}}.',
      'Give names only for elements whose "text" is null or unclear (for example icons). Use the visible meaning (e.g. "Back button", "Search icon").',
      'Never invent data values. Use only the indexes listed.', '', `ELEMENTS: ${JSON.stringify(els)}`].join('\n');
    const r = await copilot.complete(prompt, { cache: false, justification: 'Self-test: naming made-up screen elements.' });
    const m = /\{[\s\S]*\}/.exec(r.text || ''); let j = {}; try { j = m ? JSON.parse(m[0]) : {}; } catch { j = {}; }
    return { ok: !!(j.names && (j.names['0'] || j.names['2'])), detail: JSON.stringify(j).slice(0, 300), model: r.model };
  });
  await step('can it see pictures (one tiny red test image)', async () => {
    // D55: not only the default model: the agent looks for ANY model that can read pictures and uses it for screenshots
    let found; let tried;
    try { found = await copilot.findVisionModel({ fresh: true }); tried = found.tried; } catch (e) { tried = e.tried || []; if (e.code !== 'NO_VISION') throw e; }
    const list = tried.map((t) => `${t.id}: ${t.ok ? 'yes' : 'no'}${t.ok ? '' : ` (${String(t.detail || '').slice(0, 60)})`}`).join('; ');
    return { ok: !!found, detail: found ? `screenshots will use ${found.model.id} (chosen automatically). Checked: ${list}` : `no model can read pictures; only text is sent. Checked: ${list}`, model: found && found.model.id };
  });
  return write(out, homeDir);
}

function write(out, homeDir) {
  out.passed = out.steps.filter((s) => s.ok).length; out.total = out.steps.length;
  const dir = path.join(homeDir, 'selftest'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `copilot-${out.at.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 1)); fs.writeFileSync(path.join(dir, 'copilot-latest.json'), JSON.stringify(out, null, 1));
  out.file = file;
  return out;
}

module.exports = { runCopilotSelfTest };
