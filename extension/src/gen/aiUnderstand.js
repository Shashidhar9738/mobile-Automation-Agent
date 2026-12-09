'use strict';
/**
 * Copilot help for test-case understanding (chunk C22, AI part).
 * Only the items the rules could not understand are sent. Copilot rewrites each one as a simple sentence the rules
 * understand; the agent then checks every suggestion and REJECTS any that adds a value (number or quoted text) that
 * is not in the test case. Accepted suggestions are shown as "Copilot suggests" — a person must press "Use".
 */
const { parseAction, parseCheck } = require('./understand');

function buildPrompt(analysis, tc, screenElements = []) {
  const f = tc.fields || {};
  const open = [];
  for (const s of analysis.steps) if (s.action === 'unknown') open.push({ id: `step:${s.id}`, kind: 'step', text: s.text });
  for (const s of analysis.steps) if (s.action === 'verifyOutcome') open.push({ id: `check:step${s.id}`, kind: 'check', text: s.text });
  for (const c of analysis.checks) if (c.action === 'verifyOutcome' && !c.answered) open.push({ id: `check:${c.i}`, kind: 'check', text: c.text });
  if (!open.length) return null;
  const elems = screenElements.slice(0, 60).map((e) => `${e.kind}: "${e.label}"`).join('; ');
  return {
    open,
    prompt: `You help convert one manual mobile-app TEST CASE into automation. Read the whole test case, then rewrite each OPEN ITEM as ONE simple sentence.
Allowed step forms: "Tap <element>", "Enter <value> in <field>", "Leave <field> empty", "Scroll to <element>", "Swipe up|down", "Wait for <element>", "Press back", "Check <checkbox>".
Allowed check forms: "<element> is displayed", "<element> is not displayed", "<element> is enabled|disabled", "Message \\"<exact text>\\" is displayed".
STRICT RULES: use only element names and values that appear in the test case${elems ? ' or in the screen element list' : ''}. Never invent amounts, users, PINs, OTPs or expected messages. If unsure, answer "UNKNOWN".
TEST CASE ${tc.id}
Title/description: ${f.title || ''} ${f.description || ''}
Preconditions: ${f.preconditions || '-'}
Steps:\n${(tc.steps || []).map((s, i) => `${i + 1}. ${s}`).join('\n')}
Test data: ${f.testData || '-'}
Expected: ${f.expected || '-'}
${elems ? `Screen elements: ${elems}\n` : ''}OPEN ITEMS (id: text):
${open.map((o) => `${o.id}: ${o.text}`).join('\n')}
Answer ONLY with JSON: {"<id>": "<simple sentence or UNKNOWN>", ...}`,
  };
}

/** Values that appear in a sentence: numbers and quoted text. */
function valuesIn(s) {
  const out = [];
  for (const m of String(s).matchAll(/["“'‘]([^"”'’]+)["”'’]/g)) out.push(m[1]);
  for (const m of String(s).replace(/["“'‘][^"”'’]+["”'’]/g, '').matchAll(/-?\d[\d.,]*/g)) out.push(m[0]);
  return out;
}

/**
 * @returns { suggestions: [{qid, sentence, parsed}], rejected: [{qid, sentence, reason}] }
 */
function validateAnswer(answerText, open, tc, screenElements = []) {
  const m = /\{[\s\S]*\}/.exec(String(answerText || ''));
  const result = { suggestions: [], rejected: [] };
  if (!m) return result;
  let obj; try { obj = JSON.parse(m[0]); } catch { return result; }
  const f = tc.fields || {};
  const haystack = [f.title, f.description, f.preconditions, f.steps, f.testData, f.expected, ...(tc.steps || []), ...screenElements.map((e) => e.label)]
    .filter(Boolean).join('\n').toLowerCase();
  for (const o of open) {
    const sentence = typeof obj[o.id] === 'string' ? obj[o.id].trim() : '';
    if (!sentence || /^unknown$/i.test(sentence)) continue;
    const invented = valuesIn(sentence).filter((v) => !haystack.includes(v.toLowerCase()));
    if (invented.length) { result.rejected.push({ qid: o.id, sentence, reason: `adds values not in the test case: ${invented.join(', ')}` }); continue; }
    const parsed = o.kind === 'check' ? parseCheck(sentence) : parseAction(sentence, {});
    if (parsed.action === 'unknown' || parsed.action === 'verifyOutcome') { result.rejected.push({ qid: o.id, sentence, reason: 'still not a clear action/check' }); continue; }
    result.suggestions.push({ qid: o.id, sentence, parsed: { action: parsed.action, target: parsed.target, value: parsed.value } });
  }
  return result;
}

module.exports = { buildPrompt, validateAnswer, valuesIn };
