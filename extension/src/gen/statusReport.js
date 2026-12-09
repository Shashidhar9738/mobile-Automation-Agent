'use strict';
/**
 * AUTOMATION_STATUS.md: every test case of a client, ready / draft / cannot be automated, and exactly what each draft
 * still needs. Built from the case list and a generation preview of all automatable cases (same analysis as the
 * Generate scripts page). Pure - the caller reads the inputs and writes the file.
 */

const kind = (r) => (/^How should the test check/.test(r) ? 'check to define'
  : /^What should the test do/.test(r) ? 'step to define'
    : /^no locator yet/.test(r) ? 'screen element not recorded yet'
      : /^no value for|^What (valid )?value|^Which/.test(r) ? 'test data' : 'other');

// shortened at a word boundary, never in the middle of a word (MAA-020)
const oneLine = (t, n) => {
  const x = String(t || '').replace(/\s+/g, ' ').trim();
  if (x.length <= n) return x;
  const cut = x.slice(0, n); const sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
};
// a case whose ID appears twice in the file is shown by its own key (e.g. ACME_TOPUP_04#2)
const label = (c) => (c.key && c.key !== c.id ? c.key : c.id);

/**
 * @param cases    the case list (casesList().cases: key, id, title, status, statusNote, fields.module)
 * @param preview  genPreview() result for the automatable cases (cases: id, key, draft, reasons)
 * @param now      Date of the report
 * @returns {{ text, ready, drafts, cannot }}
 */
function buildStatusReport(cases, preview, now = new Date(), dataFile = '') {
  const byKey = Object.fromEntries(cases.map((c) => [c.key, c]));
  const ready = preview.cases.filter((c) => !c.draft);
  const drafts = preview.cases.filter((c) => c.draft);
  const cannot = cases.filter((c) => c.status === 'cannot-automate');
  const lines = [
    '# Automation status',
    '',
    `Generated ${now.toISOString().slice(0, 16).replace('T', ' ')} by Mobile Automation Agent.`,
    '',
    '| | Cases |', '|---|---|',
    `| Ready (enabled tests) | **${ready.length}** |`,
    `| Draft (written, switched off until resolved) | **${drafts.length}** |`,
    `| Cannot be automated | **${cannot.length}** |`,
    `| Total | ${ready.length + drafts.length + cannot.length} |`,
    '',
    `Tests skip (not fail) while a value they need is still empty in ${dataFile ? `\`${dataFile}\`` : 'the project\'s test data file'} (\`# FILL IN:\` lines).`,
    '',
    '## Ready',
    '',
    ready.map((c) => `- ${label(c)} — ${oneLine((byKey[c.key] || {}).title, 140)}`).join('\n') || '_none_',
    '',
    '## Drafts and what each needs',
    '',
    '| Case | Module | Needs |', '|---|---|---|',
    ...drafts.map((c) => {
      const tc = byKey[c.key] || {};
      const seen = new Set();
      const needs = (c.reasons || []).map((r) => `${kind(r)}: ${oneLine(r.replace(/^no locator yet for /, '').replace(/^How should the test check: /, '')
        .replace(/ Name the message or element that proves it\./, '').replace(/\|/g, '/'), 160)}`)
        .filter((n) => { const k = n.toLowerCase().replace(/[^a-z0-9]+/g, ''); if (seen.has(k)) return false; seen.add(k); return true; });
      return `| ${label(c)} | ${oneLine((tc.fields || {}).module || tc.module, 60)} | ${needs.join('<br>')} |`;
    }),
    '',
    '## Cannot be automated',
    '',
    cannot.map((c) => `- ${label(c)} — ${c.statusNote || ''}`).join('\n') || '_none_',
    '',
  ];
  return { text: lines.join('\n'), ready: ready.length, drafts: drafts.length, cannot: cannot.length };
}

module.exports = { buildStatusReport, STATUS_FILE: 'AUTOMATION_STATUS.md' };
