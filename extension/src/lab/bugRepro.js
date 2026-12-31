'use strict';
/**
 * 0.10.29 App Lab: bug reproducer. A person pastes a bug report (or a Jira ticket's text); the agent reads its steps,
 * what should happen and what happens instead, follows the steps on a cloud phone and says whether the bug shows:
 *   reproduced      what the bug describes was seen (its message, a crash, a frozen screen, the expected result missing)
 *   not-reproduced  every step worked and the expected result showed
 *   blocked         a step could not be followed (it says which and why)
 * With evidence for every step. A reproduced bug becomes a regression test case in one click.
 */
const P = require('./player');
const SCR = require('./screen');

const HEAD = {
  steps: /^(steps?(?: to reproduce| to recreate)?|repro(?:duction)? steps|str|pasos(?: para reproducir)?)\s*[:\-]?\s*$/i,
  expected: /^(expected(?: result| behaviou?r)?|resultado esperado|esperado)\s*[:\-]\s*/i,
  actual: /^(actual(?: result| behaviou?r)?|observed|current behaviou?r|resultado actual|resultado obtenido)\s*[:\-]\s*/i,
  pre: /^(pre-?conditions?|precondiciones?|setup|given)\s*[:\-]\s*/i,
  title: /^(title|summary|resumen|t[ií]tulo)\s*[:\-]\s*/i,
};
const STEP_LINE = /^\s*(?:step\s*)?\d+\s*[.):-]\s+|^\s*[-*•]\s+/i;

/**
 * Read a bug report. Works with "Steps to reproduce / Expected / Actual" sections, numbered lines, or Jira's
 * wiki text (# lists, *bold* headings).
 * @returns { title, steps:[text], expected, actual, preconditions, needsLogin, quotes:[text] }
 */
function parseBug(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/^\s*\*([^*]+)\*\s*/, '$1 ').replace(/^\s*#\s+/, '1. ').replace(/^h\d\.\s*/, '').trimEnd());
  const out = { title: '', steps: [], expected: '', actual: '', preconditions: '' };
  let sec = null;
  for (const raw of lines) {
    const l = raw.trim(); if (!l) continue;
    let m;
    if (HEAD.steps.test(l)) { sec = 'steps'; continue; }
    if ((m = HEAD.expected.exec(l)) || /^(expected(?: result)?|resultado esperado)\s*$/i.test(l)) { sec = 'expected'; const rest = m ? l.slice(m[0].length) : ''; if (rest) out.expected += `${rest} `; continue; }
    if ((m = HEAD.actual.exec(l)) || /^(actual(?: result)?|resultado actual)\s*$/i.test(l)) { sec = 'actual'; const rest = m ? l.slice(m[0].length) : ''; if (rest) out.actual += `${rest} `; continue; }
    if ((m = HEAD.pre.exec(l))) { sec = 'pre'; out.preconditions += `${l.slice(m[0].length)} `; continue; }
    if ((m = HEAD.title.exec(l))) { out.title = l.slice(m[0].length); continue; }
    if (sec === 'steps' || (!sec && STEP_LINE.test(l))) { if (STEP_LINE.test(l) || sec === 'steps') { out.steps.push(l.replace(STEP_LINE, '').trim()); sec = 'steps'; continue; } }
    if (sec === 'expected') out.expected += `${l} `;
    else if (sec === 'actual') out.actual += `${l} `;
    else if (sec === 'pre') out.preconditions += `${l} `;
    else if (!out.title) out.title = l;
  }
  for (const k of ['expected', 'actual', 'preconditions']) out[k] = out[k].trim();
  const all = `${out.preconditions} ${out.steps.join(' ')}`;
  const typesLogin = out.steps.some((s) => /\b(pin|password|log ?in|sign ?in)\b/i.test(s) && /\b(enter|type|tap|click)\b/i.test(s));
  out.needsLogin = !typesLogin && /\blog(ged)? ?in\b|\bsigned in\b|home (screen|page)|dashboard|\binicio\b/i.test(all) && !/before log ?in|login screen|forgot/i.test(all);
  out.quotes = [...`${out.actual} ${out.title}`.matchAll(/["“']([^"”']{3,120})["”']/g)].map((x) => x[1]);
  return out;
}

const ERRORISH = /error|fail|wrong|crash|stops?|closes?|freez|hang|stuck|spinner|loading|blank|nothing happens|not (work|open|load|respond|shown|displayed)|does ?n[o']t|can ?n[o']t|unable|incorrect|invalid|algo sali[oó] mal|no funciona/i;

/**
 * The verdict for a bug after its steps were played.
 * @param bug    parseBug's result
 * @param run    player.play's result (+ optional expectedFound: true|false|null when the expected text was checked)
 */
function verdict(bug, run) {
  const steps = run.steps || []; const last = steps[steps.length - 1] || {};
  const seen = []; const lastXml = run.lastXml || '';
  const said = steps.map((s) => s.appSaid).filter(Boolean);
  const shown = SCR.texts(lastXml).join(' | ');
  for (const q of bug.quotes || []) if (SCR.norm(shown).includes(SCR.norm(q)) || said.some((x) => SCR.norm(x).includes(SCR.norm(q)))) seen.push(`the app showed "${q}"`);
  const sys = steps.find((s) => s.system); if (sys) seen.push(sys.system.kind === 'crash' ? `the app crashed ("${sys.system.message}")` : `the app froze ("${sys.system.message}")`);
  const left = steps.find((s) => s.left && !s.leftByBack); if (left) seen.push('the app closed by itself');
  if (ERRORISH.test(bug.actual) && said.length && !seen.length) seen.push(`the app showed an error: "${said[said.length - 1]}"`);
  const busy = steps.find((s) => s.stillBusy); if (busy && /spinner|loading|hang|stuck|freez|nothing happens|carg/i.test(`${bug.actual} ${bug.title}`)) seen.push(`the screen was still loading after ${Math.round(busy.settleMs / 1000)} s`);
  const blocked = steps.find((s) => !s.ok && !s.check);
  if (run.expectedFound === false && bug.expected && !blocked) seen.push(`the expected result ("${bug.expected.slice(0, 80)}") did not show`);
  if (seen.length) return { verdict: 'reproduced', why: `Reproduced: ${seen.join('; ')}.`, seen };
  if (blocked) return { verdict: 'blocked', why: `Could not follow step ${blocked.i + 1} ("${blocked.text}"): ${blocked.error}`, step: blocked.i };
  if (run.stoppedAt >= 0 && last.check) return { verdict: 'reproduced', why: `Reproduced: ${last.error}`, seen: [last.error] };
  return { verdict: 'not-reproduced', why: run.expectedFound ? 'Not reproduced: every step worked and the expected result showed.' : 'Not reproduced: every step worked and nothing the bug describes was seen.' };
}

/** The checks the bug's expected result gives ("Check that "X" is shown" for every quoted text, else the text itself). */
function expectedChecks(bug) {
  const q = [...String(bug.expected || '').matchAll(/["“]([^"”]{2,80})["”]/g)].map((m) => m[1]);
  if (q.length) return q.map((x) => `Check that "${x}" is shown`);
  const e = String(bug.expected || '').trim();
  if (!e) return [];
  const short = e.replace(/^(the\s+)?(user|app|it)\s+(should|must|will)\s+(be\s+)?/i, '').replace(/\.$/, '');
  return short.split(/\s+/).length <= 6 ? [`Check that "${short.replace(/\s+(screen|page)\s+(is\s+)?(shown|displayed|opens?)$/i, '').replace(/\s+(is\s+)?(shown|displayed)$/i, '')}" is shown`] : [];
}

/** A regression test case from a bug (for the case store): steps + the expected result. */
function regressionCase(bug, { id, verdictText }) {
  return {
    key: id, id, idGenerated: false,
    fields: { title: `Regression: ${bug.title || 'reported bug'}`.slice(0, 160), description: verdictText || '', preconditions: bug.preconditions || (bug.needsLogin ? 'Logged in' : ''),
      steps: bug.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'), expected: bug.expected || '', type: 'Regression', module: 'Bug reproducer' },
    extra: {}, steps: bug.steps.slice(), hash: `bug-${id}`,
  };
}

module.exports = { parseBug, verdict, expectedChecks, regressionCase, planSteps: P.planSteps };
