'use strict';
/**
 * GitHub Copilot provider (chunk C03) — the default AI provider.
 *
 * Uses ONLY the official VS Code Language Model API (vscode.lm). The user's own signed-in Copilot
 * session is used by VS Code itself; this code never sees or stores any token. VS Code asks the
 * user for permission the first time ("Allow"), and Copilot's quotas apply as normal.
 * Pattern reused from the owner's TestPilot QA extension.
 */
const crypto = require('crypto');
const { solidPng } = require('./png');

// Answers to identical text-only questions are reused (saves Copilot quota and time). Pictures are never cached.
const CACHE_KEY = 'mobileAgent.aiCache';
const CACHE_MAX = 200;
const CACHE_DAYS = 14;
// Budgets: a prompt may use at most this share of the model's input window; at most this many Copilot requests per day.
const INPUT_SHARE = 0.8;
const USAGE_KEY = 'mobileAgent.aiUsage';
const DEFAULT_DAILY_REQUESTS = 300;
// Token limiter (D64): every request is measured (tokens sent + tokens received) and stopped BEFORE it is sent when it
// would pass the per-request cap or today's token budget. Pictures count as a fixed estimate.
const DEFAULT_DAILY_TOKENS = 200000;
const DEFAULT_REQUEST_TOKENS = 16000;
const IMAGE_TOKENS = 1100;
const ANSWER_RESERVE = 1500;   // room kept for the answer when checking the daily budget
const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);

// Models usually included in PAID Copilot plans, best value first. VS Code does not tell extensions which plan the
// account has, so this only orders the choice: it must never be shown as "free" (on Copilot Free every request counts).
const INCLUDED = [/^gpt-5-mini/i, /^gpt-4\.1/i, /^gpt-4o(?!-mini)/i, /^gpt-4o-mini/i];
const isIncluded = (m) => INCLUDED.some((re) => re.test(m.family || m.id || ''));
// D55: the model a person chose on the GitHub Copilot page ('auto' or nothing = the agent chooses)
const MODEL_KEY = 'mobileAgent.model';
const AUTO = '__auto__';
const VISION_KEY = 'mobileAgent.visionProbe';
const MAX_VISION_PROBES = 3;   // each probe is one small Copilot request (counts on Copilot Free)
// helper models Copilot uses for itself (dictation clean-up, …): never chosen automatically
const HELPER = /^copilot-(dictation|utility)/i;

const MODEL_FAULT = ['MODEL_BLOCKED', 'MODEL_GONE', 'MODEL_REFUSED'];
const coded = (code, message) => { const x = new Error(message); x.code = code; return x; };
/** Models a person can choose: Copilot's helper models only when nothing else is there (or one was chosen before). */
function choosable(models, preferred) {
  const normal = models.filter((m) => !HELPER.test(m.id) || m.id === preferred);
  return normal.length ? normal : models;
}

class CopilotProvider {
  /** @param vscode the vscode module; @param memento globalState for remembering probe results */
  constructor(vscode, memento, opts = {}) {
    this.vscode = vscode; this.memento = memento;
    this.maxRequestsPerDay = opts.maxRequestsPerDay || DEFAULT_DAILY_REQUESTS;
    this.maxTokensPerDay = opts.maxTokensPerDay || DEFAULT_DAILY_TOKENS;
    this.maxTokensPerRequest = opts.maxTokensPerRequest || DEFAULT_REQUEST_TOKENS;
  }

  /** Change the limits (settings changed) without a restart. */
  setLimits(o = {}) {
    if (o.maxRequestsPerDay) this.maxRequestsPerDay = o.maxRequestsPerDay;
    if (o.maxTokensPerDay) this.maxTokensPerDay = o.maxTokensPerDay;
    if (o.maxTokensPerRequest) this.maxTokensPerRequest = o.maxTokensPerRequest;
  }
  get id() { return 'copilot'; }

  async _raw() {
    const lm = this.vscode.lm;
    if (!lm || !lm.selectChatModels) return [];
    try { return await lm.selectChatModels({ vendor: 'copilot' }); } catch { return []; }
  }

  async status() {
    const lm = this.vscode.lm;
    if (this.vscode.__standalone) return { state: 'standalone', message: 'AI help comes from GitHub Copilot inside VS Code. In the IntelliJ / browser version everything that does not need AI works; AI-only steps are skipped. Open the same client in VS Code when you want AI help.' };
    if (!lm || !lm.selectChatModels) return { state: 'noApi', message: 'This VS Code is too old to share Copilot with extensions. Please update VS Code.' };
    const models = await this._raw();
    if (models.length) { const n = choosable(models, this.preferredId()).length; return { state: 'available', message: `GitHub Copilot is connected — ${n} model(s) you can use.` }; }
    const chat = this.vscode.extensions.getExtension('GitHub.copilot-chat') || this.vscode.extensions.getExtension('github.copilot-chat');
    if (!chat) return { state: 'notInstalled', message: 'GitHub Copilot Chat is not installed or is turned off in this VS Code.' };
    return { state: 'notSignedIn', message: 'You are not signed in to GitHub Copilot in VS Code (or your account has no Copilot licence).' };
  }

  async models() {
    const vision = (this.memento && this.memento.get(VISION_KEY)) || {};
    // Copilot's own helper models (dictation clean-up, utility) are not offered: they are for Copilot itself
    return choosable(await this._raw(), this.preferredId()).map((m) => ({
      id: m.id, name: m.name, family: m.family, vendor: m.vendor, version: m.version, maxInputTokens: m.maxInputTokens,
      included: isIncluded(m),
      // the stable API does not tell extensions whether a model accepts images: use the user-started probe result
      vision: Object.prototype.hasOwnProperty.call(vision, m.id) ? vision[m.id].ok : 'unknown',
    }));
  }

  /** The model a person chose (null = automatic). */
  preferredId() { const v = this.memento && this.memento.get(MODEL_KEY); return v && v !== AUTO ? v : null; }

  /**
   * Models in the order the agent tries them: the given/preferred one, then paid-plan models, then the rest.
   * Copilot's helper models only when a person chose one, or when there is nothing else.
   */
  _ranked(models, wanted) {
    const order = [];
    const add = (m) => { if (m && !order.includes(m)) order.push(m); };
    add(models.find((m) => m.id === wanted));
    const normal = models.filter((m) => !HELPER.test(m.id));
    INCLUDED.forEach((re) => add(normal.find((m) => re.test(m.family || m.id))));
    normal.forEach(add);
    if (!order.length) models.forEach(add);
    return order;
  }

  /**
   * The model for one request. Text: the asked-for model, else the person's preferred model, else automatic.
   * With pictures: a model that is known to read pictures (see findVisionModel).
   */
  async pick(modelId, opts = {}) {
    const models = await this._raw();
    if (!models.length) return null;
    const wanted = modelId || this.preferredId();
    if (opts.images) return (await this.findVisionModel({ wanted, models })).model;
    return this._ranked(models, wanted)[0];
  }

  /**
   * D55: find a model that can read pictures. Known results are reused; unknown models are checked with one tiny red
   * test picture, at most MAX_VISION_PROBES per call (fresh: check again even known ones, for the self-test).
   * -> { model, tried: [{ id, ok, detail, remembered }] }; throws NO_VISION when none can (text-only then).
   */
  async findVisionModel({ wanted, models, fresh = false } = {}) {
    models = models || await this._raw();
    const known = (this.memento && this.memento.get(VISION_KEY)) || {};
    const order = this._ranked(models, wanted || this.preferredId());
    const tried = [];
    if (!fresh) {
      const yes = order.find((m) => known[m.id] && known[m.id].ok === true);
      if (yes) return { model: yes, tried: [{ id: yes.id, ok: true, detail: known[yes.id].detail, remembered: true }] };
    }
    let probes = 0;
    for (const m of order) {
      if (!fresh && known[m.id] && known[m.id].ok === false) continue;
      if (probes >= MAX_VISION_PROBES) break;
      probes++;
      const r = await this.probeVision(m.id);
      tried.push({ id: m.id, ok: r.ok, detail: r.detail });
      if (r.ok) return { model: m, tried };
    }
    const e = new Error(`None of the Copilot models checked can read pictures (${tried.map((t) => t.id).join(', ') || 'all known to be text-only'}). Only text is sent.`);
    e.code = 'NO_VISION'; e.tried = tried; throw e;
  }

  /** Today's Copilot usage by this extension: requests, tokens in/out, per feature, and the limits. */
  usage() {
    const day = new Date().toISOString().slice(0, 10);
    const u = (this.memento && this.memento.get(USAGE_KEY)) || {};
    const base = u.day === day ? { ...u } : { day, requests: 0, cachedAnswers: 0 };
    base.tokensIn = base.tokensIn || 0; base.tokensOut = base.tokensOut || 0; base.byFeature = base.byFeature || {};
    base.tokens = base.tokensIn + base.tokensOut;
    return { ...base, limit: this.maxRequestsPerDay, tokenLimit: this.maxTokensPerDay, requestTokenLimit: this.maxTokensPerRequest };
  }

  async _count(field, add = {}) {
    if (!this.memento) return;
    const u = this.usage(); ['limit', 'tokenLimit', 'requestTokenLimit', 'tokens'].forEach((k) => delete u[k]);
    if (field) u[field] = (u[field] || 0) + 1;
    u.tokensIn += add.in || 0; u.tokensOut += add.out || 0;
    if (add.feature) { const f = u.byFeature[add.feature] || { requests: 0, tokens: 0 }; f.requests += field === 'requests' ? 1 : 0; f.tokens += (add.in || 0) + (add.out || 0); u.byFeature[add.feature] = f; }
    await this.memento.update(USAGE_KEY, u);
  }

  /**
   * Would this prompt be allowed? { tokens, allowed, reason } — the same checks complete() makes, without sending.
   * Used to show the cost before a person presses a Copilot button.
   */
  check(tokens) {
    const u = this.usage();
    if (u.requests >= this.maxRequestsPerDay) return { tokens, allowed: false, code: 'AI_BUDGET', reason: `Today's limit of ${this.maxRequestsPerDay} Copilot requests for this extension is reached. It resets tomorrow (setting: mobileAgent.ai.maxRequestsPerDay).` };
    if (tokens > this.maxTokensPerRequest) return { tokens, allowed: false, code: 'AI_TOO_LARGE', reason: `This request needs about ${tokens} tokens; one request may use at most ${this.maxTokensPerRequest} (setting: mobileAgent.ai.maxTokensPerRequest). Choose fewer test cases or a smaller file.` };
    if (u.tokens + tokens + ANSWER_RESERVE > this.maxTokensPerDay) return { tokens, allowed: false, code: 'AI_BUDGET', reason: `Today's Copilot token budget would be passed (${u.tokens} of ${this.maxTokensPerDay} used, this request needs about ${tokens}). It resets tomorrow (setting: mobileAgent.ai.maxTokensPerDay).` };
    return { tokens, allowed: true, left: this.maxTokensPerDay - u.tokens };
  }

  async clearCache() { if (this.memento) await this.memento.update(CACHE_KEY, {}); }

  /**
   * Send a prompt (text, optionally with images) and return the full text answer.
   * opts.cache === false: always ask Copilot (connection tests, probes).
   */
  async complete(prompt, opts = {}) {
    try { return await this._complete(prompt, opts); } catch (e) {
      // D72: a model that refuses (not offered to this account any more, its premium quota used up, request rejected)
      // -> the next model in the agent's order, at most two more, never with pictures and never for an exact model
      if (opts.exact || opts.images && opts.images.length || !MODEL_FAULT.includes(e.code) || !e.modelId) throw e;
      const tried = [e.modelId];
      for (const m of this._ranked(await this._raw(), null).filter((x) => !tried.includes(x.id)).slice(0, 2)) {
        try { const r = await this._complete(prompt, { ...opts, modelId: m.id, exact: true }); return { ...r, fellBack: { from: tried, reason: e.message } }; } catch (e2) {
          if (!MODEL_FAULT.includes(e2.code)) throw e2; tried.push(m.id);
        }
      }
      throw e;
    }
  }

  async _complete(prompt, opts = {}) {
    const vscode = this.vscode;
    const hasImages = !!(opts.images && opts.images.length);
    // exact: this one model and no other (the picture check of one model, "Send a test message" for one model)
    const model = opts.exact ? (await this._raw()).find((m) => m.id === opts.modelId) : await this.pick(opts.modelId, { images: hasImages });
    if (!model && opts.exact) throw new Error(`The Copilot model ${opts.modelId} is no longer available. Pick another model.`);
    if (!model) { const e = new Error('GitHub Copilot is not available, so this step was skipped.'); e.code = 'AI_UNAVAILABLE'; throw e; }
    const useCache = opts.cache !== false && !(opts.images && opts.images.length) && this.memento;
    const key = crypto.createHash('sha256').update(`${model.id}\n${prompt}`).digest('hex');
    if (useCache) {
      const hit = (this.memento.get(CACHE_KEY) || {})[key];
      if (hit && Date.now() - Date.parse(hit.at) < CACHE_DAYS * 864e5) { await this._count('cachedAnswers'); return { text: hit.text, model: model.id, cached: true }; }
    }
    // D64: measure first, stop before sending when a limit would be passed
    let tokens = estimateTokens(prompt);
    if (typeof model.countTokens === 'function') { try { tokens = await model.countTokens(prompt); } catch { /* estimate */ } }
    if (model.maxInputTokens && tokens > model.maxInputTokens * INPUT_SHARE) {
      const e = new Error(`This request is too large for ${model.name || model.id} (${tokens} of ${model.maxInputTokens} tokens). Choose fewer test cases or a model with a larger window.`);
      e.code = 'AI_TOO_LARGE'; throw e;
    }
    tokens += (opts.images || []).length * IMAGE_TOKENS;   // pictures count for the budget, not for the text window
    const ok = this.check(tokens);
    if (!ok.allowed) { const e = new Error(`${ok.reason} This step was skipped.`); e.code = ok.code; throw e; }
    const parts = [new vscode.LanguageModelTextPart(prompt)];
    for (const img of opts.images || []) {
      if (!vscode.LanguageModelDataPart || !vscode.LanguageModelDataPart.image) throw new Error('This VS Code version cannot send images to Copilot.');
      parts.push(vscode.LanguageModelDataPart.image(img.data, img.mime || 'image/png'));
    }
    const cts = new vscode.CancellationTokenSource();
    if (opts.signal) opts.signal.addEventListener('abort', () => cts.cancel());
    try {
      const res = await model.sendRequest([vscode.LanguageModelChatMessage.User(parts)],
        { justification: opts.justification || 'Mobile Automation Agent needs Copilot to analyse your test automation.' }, cts.token);
      let text = ''; for await (const chunk of res.text) text += chunk;
      let out = estimateTokens(text);
      if (typeof model.countTokens === 'function' && text) { try { out = await model.countTokens(text); } catch { /* estimate */ } }
      await this._count('requests', { in: tokens, out, feature: opts.feature || 'other' });
      if (useCache && text.trim()) {
        const all = this.memento.get(CACHE_KEY) || {};
        all[key] = { text, at: new Date().toISOString() };
        const keys = Object.keys(all);
        if (keys.length > CACHE_MAX) keys.sort((a, b) => Date.parse(all[a].at) - Date.parse(all[b].at)).slice(0, keys.length - CACHE_MAX).forEach((k) => delete all[k]);
        await this.memento.update(CACHE_KEY, all);
      }
      return { text, model: model.id, tokens: { in: tokens, out } };
    } catch (e) {
      const x = friendly(vscode, e); x.modelId = model.id; throw x;
    } finally { cts.dispose(); }
  }

  /**
   * One-time check whether a model can read images (costs one small Copilot request).
   * Sends a solid red square and asks for its colour.
   */
  async probeVision(modelId) {
    const png = solidPng(32, 32, [220, 20, 20]);
    let ok = false; let detail = '';
    try {
      const r = await this.complete('What single colour fills this image? Answer with one word.', {
        modelId, exact: true, cache: false, images: [{ data: png, mime: 'image/png' }], justification: 'Checking once whether this Copilot model can look at screenshots.',
      });
      ok = /\bred\b/i.test(r.text); detail = r.text.trim().slice(0, 80);
    } catch (e) { ok = false; detail = e.message; }
    const all = (this.memento && this.memento.get(VISION_KEY)) || {};
    all[modelId] = { ok, detail, at: new Date().toISOString() };
    if (this.memento) await this.memento.update(VISION_KEY, all);
    return all[modelId];
  }
}

function friendly(vscode, e) {
  const E = vscode.LanguageModelError;
  if (E && e instanceof E) {
    if (e.code === E.NoPermissions.name) return new Error('Copilot access was not allowed. Try again and choose "Allow" when VS Code asks.');
    if (e.code === E.Blocked.name) return coded('MODEL_BLOCKED', 'Copilot is busy or the Copilot quota for this model is used up. Please try again later, or choose another model on the GitHub Copilot page.');
    if (e.code === E.NotFound.name) return coded('MODEL_GONE', 'The chosen Copilot model is no longer available. Pick another model.');
  }
  const msg = String((e && e.message) || '');
  if (/image|vision|multimodal|unsupported/i.test(msg)) return coded('NO_VISION', `This model cannot read images: ${msg}`);
  if (/model_not_supported|not supported|not enabled|policy|premium|quota|rate.?limit|\b429\b|\b400\b/i.test(msg)) return coded('MODEL_REFUSED', `The Copilot model refused the request: ${msg.slice(0, 200)}`);
  return e;
}

module.exports = { CopilotProvider, isIncluded, AUTO, MODEL_KEY, estimateTokens };
