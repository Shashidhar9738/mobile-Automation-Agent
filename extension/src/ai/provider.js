'use strict';
/**
 * AI provider contract (chunk C03).
 *
 *   status()                      -> { state: 'available'|'notSignedIn'|'notInstalled'|'noApi'|'disabled', message }
 *   models()                      -> [{ id, name, family, vendor, maxInputTokens, included (usually included in PAID plans; the account's plan is unknown), vision: true|false|'unknown' }]
 *   complete(prompt, opts)        -> string      opts: { justification, modelId, images?: [{data:Uint8Array, mime}], signal }
 *
 * GitHub Copilot (copilot.js) is the default. NoAIProvider keeps the platform working in
 * deterministic mode when Copilot is unavailable: AI-only steps report "skipped" instead of failing.
 */

class NoAIProvider {
  get id() { return 'none'; }
  async status() { return { state: 'disabled', message: 'AI is switched off. Everything that does not need AI still works.' }; }
  async models() { return []; }
  async complete() { const e = new Error('AI is not available, so this step was skipped.'); e.code = 'AI_UNAVAILABLE'; throw e; }
}

module.exports = { NoAIProvider };
