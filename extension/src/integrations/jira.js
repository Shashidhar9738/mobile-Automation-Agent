'use strict';
/**
 * 0.10.29: a failed test becomes a Jira bug: summary, steps (from the test case), expected / actual, the app's own
 * message, the device and the failure screenshot. Without Jira settings the same text is copied for pasting.
 * Jira Cloud REST v2 with the person's e-mail + API token (the token is kept in secret storage, never in a file).
 */
const fs = require('fs');
const path = require('path');
const { request } = require('../core/http');

const clip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The bug for one failed test of a run. tc: the linked test case ({ id, fields, steps }) or null. */
function bugFor(run, test, { tc = null, clientName = '', device = '' } = {}) {
  const e = test.error || {}; const p = e.plain || null;
  const what = e.appSaid ? `the app shows "${clip(e.appSaid, 80)}"` : p ? p.text.replace(/\.$/, '').toLowerCase() : clip(String(e.message || 'the test failed').split('\n')[0], 100);
  const title = (tc && (tc.fields.title || tc.fields.description)) || `${String(test.className || '').split('.').pop()}.${test.method}`;
  const summary = clip(`${tc ? `${tc.id}: ` : ''}${title} - ${what}`, 240);
  const steps = tc ? (tc.steps || []).map((s) => (typeof s === 'string' ? s : s.text || s.action || '')).filter(Boolean) : [];
  const expected = tc ? (tc.fields.expected || tc.fields.expectedResult || '') : '';
  const lines = [
    `*Found by:* automated test ${String(test.className || '').split('.').pop()}.${test.method} (run ${run.id}, ${new Date(run.startedAt || Date.now()).toLocaleString()})`,
    clientName ? `*App:* ${clientName}` : '',
    device ? `*Device:* ${device}` : '',
    '',
    steps.length ? `h3. Steps to reproduce\n${steps.map((s) => `# ${s}`).join('\n')}` : '',
    expected ? `h3. Expected\n${expected}` : '',
    `h3. Actual\n${e.appSaid ? `The app showed: "${e.appSaid}"\n` : ''}${p ? `${p.text} ${p.hint}\n` : ''}{noformat}${clip(`${String(e.type || '').split('.').pop()}: ${e.message || ''}`, 1500)}{noformat}`,
    test.unstable ? '\n_Note: this test passed when run again - it may be unstable rather than a product bug._' : '',
    '',
    '_Created from the Mobile Automation Agent. The failure screenshot is attached when there is one._',
  ].filter((l) => l !== null);
  const description = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const plain = `${summary}\n\n${description.replace(/^h3\. /gm, '').replace(/\*([^*]+)\*/g, '$1').replace(/\{noformat\}/g, '').replace(/^# /gm, '- ').replace(/^_(.*)_$/gm, '$1')}`;
  return { summary, description, plain };
}

/** Screens kept with the run for this test (failure-dumps / screenshots), newest first. */
function shotsFor(runDir, test) {
  const out = [];
  for (const sub of ['dumps', 'shots']) {
    let names = []; try { names = fs.readdirSync(path.join(runDir, sub)); } catch { continue; }
    for (const n of names) if (/\.png$/i.test(n) && n.startsWith(`${test.method}-`)) out.push(path.join(runDir, sub, n));
  }
  return out.sort().reverse().slice(0, 2);
}

const auth = (cfg, token) => ({ Authorization: `Basic ${Buffer.from(`${cfg.email}:${token}`).toString('base64')}` });
const base = (site) => `https://${String(site || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '')}`;

/** Check the Jira settings: the project exists and the account can see it. */
async function check(cfg, token) {
  const r = await request('GET', `${base(cfg.site)}/rest/api/2/project/${encodeURIComponent(cfg.project)}`, { headers: auth(cfg, token), timeoutMs: 20000 });
  if (r.status === 401) throw new Error('Jira did not accept the e-mail and API token.');
  if (r.status === 404) throw new Error(`Jira has no project "${cfg.project}" that this account can see.`);
  if (r.status >= 300) throw new Error(`Jira answered ${r.status}.`);
  return { name: (r.json || {}).name || cfg.project };
}

/** Create the issue and attach the screenshots. Returns { key, url }. */
async function create(cfg, token, bug, files = []) {
  const body = { fields: { project: { key: cfg.project }, summary: bug.summary, description: bug.description, issuetype: { name: cfg.issueType || 'Bug' }, ...(cfg.labels ? { labels: String(cfg.labels).split(/[,\s]+/).filter(Boolean) } : {}) } };
  const r = await request('POST', `${base(cfg.site)}/rest/api/2/issue`, { headers: auth(cfg, token), body, timeoutMs: 30000 });
  if (r.status >= 300 || !r.json || !r.json.key) {
    const why = r.json && (Object.values(r.json.errors || {})[0] || (r.json.errorMessages || [])[0]);
    throw new Error(`Jira did not create the bug (${r.status})${why ? `: ${why}` : ''}.`);
  }
  const key = r.json.key;
  for (const f of files) {
    const boundary = `----maa${Date.now().toString(16)}`;
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${path.basename(f)}"\r\nContent-Type: image/png\r\n\r\n`);
    const data = Buffer.concat([head, fs.readFileSync(f), Buffer.from(`\r\n--${boundary}--\r\n`)]);
    await request('POST', `${base(cfg.site)}/rest/api/2/issue/${key}/attachments`, { headers: { ...auth(cfg, token), 'X-Atlassian-Token': 'no-check', 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: data, timeoutMs: 60000 }).catch(() => null);
  }
  return { key, url: `${base(cfg.site)}/browse/${key}` };
}

module.exports = { bugFor, shotsFor, check, create, base };
