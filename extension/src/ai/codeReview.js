'use strict';
/**
 * Copilot help on generated code and on failed runs (C44, master prompt §6: Java automation generation, script
 * correction, failure analysis, self-healing recommendations). Copilot only SUGGESTS: answers are checked and shown
 * to a person; nothing is applied automatically. Secrets are masked before anything is sent.
 */

/** Mask values next to PIN/OTP/password words and long digit runs in log lines (a PIN or code must never be sent). */
function redact(text) {
  return String(text || '')
    .replace(/((?:pin|otp|password|passcode|mpin|cvv|secret|access ?key)[^\n]{0,24}?)(\d{4,}|[A-Za-z0-9_-]{16,})/gi, '$1******')
    .replace(/(Entered ')([^']*)(' in field: [^\n]*(?:pin|otp|password)[^\n]*)/gi, '$1******$3')
    .replace(/\bLT_[A-Za-z0-9]{10,}\b/g, '******');
}

const clip = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n)}\n… (cut)` : String(s || ''));

/**
 * @param o.file   { path, content } generated Java test class
 * @param o.cases  [{ id, title, steps, expected, preconditions }] the test cases it implements
 * @param o.rules  the framework's own rules (spec / copilot-instructions text), optional
 */
function reviewPrompt(o) {
  const numbered = String(o.file.content).split(/\r?\n/).map((l, i) => `${i + 1}: ${l}`).join('\n');
  return `You review ONE generated Java + Appium + TestNG test class against the manual test cases it implements.
Find real problems only:
- a step that does something different from the test case (wrong element, wrong order, missing navigation, an extra tap)
- a check that does not prove the expected result, or an expected result with no check
- breaks of the framework rules below
Do NOT report style preferences. Never invent element names, values, PINs, OTPs or messages that are not in the code or the test case.
Answer ONLY with JSON: [{"line": <number>, "case": "<test case id>", "problem": "<one sentence>", "suggestion": "<one sentence or one corrected Java line>"}]  ([] when there is nothing).
${o.rules ? `FRAMEWORK RULES (excerpt):\n${clip(o.rules, 16000)}\n` : ''}
TEST CASES:
${o.cases.map((c) => `${c.id}: ${c.title || ''}\n  Preconditions: ${c.preconditions || '-'}\n  Steps: ${String(c.steps || '').replace(/\n/g, ' | ')}\n  Expected: ${String(c.expected || '').replace(/\n/g, ' | ')}`).join('\n')}
CODE (${o.file.path}):
${clip(redact(numbered), 24000)}`;
}

/** Keep only well-formed findings that point at a real line. */
function parseReview(text, content) {
  const m = /\[[\s\S]*\]/.exec(String(text || ''));
  if (!m) return { findings: [], invalid: true };
  let arr = []; try { arr = JSON.parse(m[0]); } catch { return { findings: [], invalid: true }; }
  const lines = String(content).split(/\r?\n/).length;
  const findings = (Array.isArray(arr) ? arr : []).filter((f) => f && typeof f.problem === 'string' && f.problem.trim())
    .map((f) => ({ line: Number.isInteger(+f.line) && +f.line >= 1 && +f.line <= lines ? +f.line : null, case: String(f.case || ''), problem: f.problem.trim().slice(0, 400), suggestion: String(f.suggestion || '').trim().slice(0, 600) }))
    .slice(0, 30);
  return { findings, invalid: false };
}

const CAUSES = ['locator changed', 'element not loaded / timing', 'wrong screen / navigation', 'test data', 'environment / device / network', 'app error or crash', 'test logic', 'unknown'];

/**
 * @param o.failures [{ caseId, test, error, message, stack }]
 * @param o.logTail  last lines of the run log
 * @param o.healing  [{ element, decision, explanation }]
 */
function failurePrompt(o) {
  return `You analyse a failed mobile test run (Java + Appium + TestNG) and explain each failure to a tester.
For every failed test pick ONE cause from: ${CAUSES.join('; ')}.
Say what to do next in plain language (for example: record the screen again, fix the test data key X, the server rejected the login).
Never invent element names or values that are not in the information below.
Answer ONLY with JSON: [{"test": "<test name>", "cause": "<one of the causes>", "explanation": "<one or two sentences>", "next": "<one sentence>"}]
FAILED TESTS:
${o.failures.map((f) => `- ${f.caseId ? `${f.caseId} ` : ''}${f.test}: ${f.error || ''} ${redact(f.message || '')}\n  ${clip(redact(f.stack || ''), 1200).replace(/\n/g, '\n  ')}`).join('\n')}
${(o.healing || []).length ? `SELF-HEALING RECORDS:\n${o.healing.map((h) => `- ${h.element}: ${h.decision} — ${h.explanation || ''}`).join('\n')}\n` : ''}LOG (last lines):
${clip(redact(o.logTail), 12000)}`;
}

function parseFailure(text) {
  const m = /\[[\s\S]*\]/.exec(String(text || ''));
  if (!m) return { items: [], invalid: true };
  let arr = []; try { arr = JSON.parse(m[0]); } catch { return { items: [], invalid: true }; }
  return { items: (Array.isArray(arr) ? arr : []).filter((x) => x && x.test).map((x) => ({
    test: String(x.test).slice(0, 200), cause: CAUSES.includes(x.cause) ? x.cause : 'unknown',
    explanation: String(x.explanation || '').slice(0, 600), next: String(x.next || '').slice(0, 400) })).slice(0, 50), invalid: false };
}

module.exports = { redact, reviewPrompt, parseReview, failurePrompt, parseFailure, CAUSES };
