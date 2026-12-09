'use strict';
/** D55: the preferred model is really used; pictures go automatically to a model that can see them. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { CopilotProvider, AUTO, MODEL_KEY } = require('../src/ai/copilot');

function fakeVscode(models) {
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
const log = [];
function model(id, family, sees) {
  return { id, name: id, family,
    sendRequest: async (msgs) => {
      const pic = msgs[0].parts.some((x) => x.mime); log.push(`${id}${pic ? '+pic' : ''}`);
      if (pic && !sees) throw new Error('validating image item: image media type not supported');
      return { text: (async function* () { yield pic ? 'Red' : `text from ${id}`; })() };
    } };
}
// like the real account: the default text model cannot see pictures, Copilot's own helpers listed too
const models = () => [model('gpt-4o-mini', 'gpt-4o-mini', false), model('auto', 'auto', true), model('copilot-dictation-cleanup-nano', 'x', false), model('gpt-5.6-luna', 'gpt-5.6-luna', true)];

test('text: the model chosen on the Copilot page is used; Automatic/none = the agent chooses', async () => {
  const mem = memento(); const p = new CopilotProvider(fakeVscode(models()), mem);
  assert.equal((await p.complete('a', { cache: false })).model, 'gpt-4o-mini', 'automatic: paid-plan model first');
  await mem.update(MODEL_KEY, 'gpt-5.6-luna');
  assert.equal((await p.complete('b', { cache: false })).model, 'gpt-5.6-luna', 'the person\'s choice is really used');
  await mem.update(MODEL_KEY, AUTO);
  assert.equal((await p.complete('c', { cache: false })).model, 'gpt-4o-mini');
});

test('pictures: a model that cannot see them is skipped automatically, the result is remembered', async () => {
  log.length = 0; const p = new CopilotProvider(fakeVscode(models()), memento());
  const r = await p.complete('name these', { images: [{ data: new Uint8Array([1]), mime: 'image/png' }] });
  assert.equal(r.model, 'auto');
  assert.deepEqual(log, ['gpt-4o-mini+pic', 'auto+pic', 'auto+pic'], 'mini checked (no), auto checked (yes), then the real request');
  log.length = 0;
  await p.complete('again', { images: [{ data: new Uint8Array([1]), mime: 'image/png' }] });
  assert.deepEqual(log, ['auto+pic'], 'no new checks');
  assert.equal((await p.complete('text', { cache: false })).model, 'gpt-4o-mini', 'text still goes to the text model');
  const status = await p.models();
  assert.deepEqual(status.filter((m) => m.vision !== 'unknown').map((m) => [m.id, m.vision]), [['gpt-4o-mini', false], ['auto', true]]);
});

test('pictures: helper models are never tried, at most 3 checks, none can see -> NO_VISION with what was tried', async () => {
  log.length = 0;
  const p = new CopilotProvider(fakeVscode([model('gpt-4o-mini', 'gpt-4o-mini', false), model('copilot-dictation-cleanup-nano', 'x', false), model('a', 'a', false), model('b', 'b', false), model('c', 'c', false)]), memento());
  await assert.rejects(p.findVisionModel(), (e) => e.code === 'NO_VISION' && e.tried.length === 3);
  assert.ok(!log.some((x) => x.startsWith('copilot-')), 'helper model not tried');
  log.length = 0;
  await assert.rejects(p.findVisionModel(), (e) => e.code === 'NO_VISION');
  assert.deepEqual(log, ['c+pic'], 'known "no" models are not checked again; the next unknown one is');
});

test('self-test: passes when ANY model can see pictures and says which one is used', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { runCopilotSelfTest } = require('../src/ai/selfTest');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
  const p = new CopilotProvider(Object.assign(fakeVscode(models()), {}), memento());
  const r = await runCopilotSelfTest(p, home);
  const step = r.steps.find((s) => /pictures/.test(s.name));
  assert.equal(step.ok, true, step.detail);
  assert.match(step.detail, /screenshots will use auto .*gpt-4o-mini: no/);
  fs.rmSync(home, { recursive: true, force: true });
});
