'use strict';
/**
 * 0.10.29: what a finished run means as a whole, before and after it.
 *  - groupFailures: "14 tests failed for one reason" instead of 14 separate cards, with one hint per cause.
 *  - rerunCandidates / markUnstable: failures that look like timing (not a failed check, not a money test) run once
 *    more by themselves; a test that then passes is marked unstable, not failed.
 *  - loginTrouble: the last runs failed at login with the app's own error: running again may lock the test account.
 */
const RUN = require('./runner');

const LOGIN = /login|log_in|signin|sign_in|logon|auth|\bpin\b|otp/i;
const short = (s, n = 90) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const simple = (s) => String(s || '').toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const nameOf = (t) => `${String(t.className || '').split('.').pop()}.${t.method}`;

/** The cause of one failed test: { key, kind, title, hint }. */
function causeOf(t, run = {}) {
  const e = t.error || {}; const p = e.plain || null;
  if (run.networkProblem) return { key: 'network', kind: 'network', title: 'The app could not reach its server (network / VPN)', hint: run.networkProblem.text };
  if (e.appSaid) return { key: `app|${simple(e.appSaid)}`, kind: 'app', title: `The app showed: "${short(e.appSaid, 120)}"`, hint: 'The app or its server said no - not the script. Check the server, the test account and the test data.' };
  if (p && p.noStepRan) return { key: 'session', kind: 'infra', title: 'The phone session did not start', hint: p.hint };
  if (p && p.infra) return { key: 'connection', kind: 'infra', title: 'The connection to the phone was lost', hint: p.hint };
  if (p) {
    const q = (/"([^"]{1,60})"/.exec(p.text) || [])[1];
    const kind = /not found/.test(p.text) ? 'locator' : /did not appear|Waited/.test(p.text) ? 'wait' : /check failed/.test(p.text) ? 'check' : /test data|environment variable/.test(p.text) ? 'data' : 'other';
    const title = kind === 'locator' ? `Element ${q ? `"${q}" ` : ''}not found on the screen`
      : kind === 'wait' ? `${q ? `"${q}"` : 'An element'} did not appear in time`
        : kind === 'check' ? 'A check failed: the app did not show what the test case expects'
          : p.text;
    return { key: `${kind}|${simple(q || (kind === 'check' ? '' : p.text))}`, kind, title, hint: p.hint };
  }
  const type = String(e.type || 'Failure').split('.').pop();
  return { key: `raw|${type}|${simple(String(e.message || '').split('\n')[0]).slice(0, 80)}`, kind: 'other', title: `${type}: ${short(String(e.message || '').split('\n')[0]) || 'no message'}`, hint: 'See the test\'s technical details and screenshot.' };
}

/** Failed tests grouped by cause, the biggest group first. */
function groupFailures(run) {
  const r = run || {}; const groups = new Map();
  for (const c of r.configFailures || []) {
    const k = 'setup'; if (!groups.has(k)) groups.set(k, { key: k, kind: 'setup', title: 'Set-up failed before the tests (the tests after it were skipped)', hint: short((c.error && c.error.message) || '', 300), tests: [] });
    groups.get(k).tests.push(nameOf(c));
  }
  for (const t of (r.tests || []).filter((x) => x.status === 'FAIL')) {
    const c = causeOf(t, r);
    if (!groups.has(c.key)) groups.set(c.key, { ...c, tests: [] });
    groups.get(c.key).tests.push(nameOf(t));
  }
  return [...groups.values()].sort((a, b) => b.tests.length - a.tests.length);
}

/** One sentence for the run page: "14 of 15 failures have one cause: …". */
function headline(groups) {
  const n = groups.reduce((s, g) => s + g.tests.length, 0);
  if (!n) return null;
  if (groups.length === 1) return n > 1 ? `All ${n} failures have one cause: ${groups[0].title}.` : null;
  if (groups[0].tests.length >= 3 && groups[0].tests.length / n >= 0.5) return `${groups[0].tests.length} of ${n} failures have one cause: ${groups[0].title}.`;
  return `${n} failures, ${groups.length} different causes.`;
}

/**
 * Failed tests worth one automatic run more: the failure looks like timing or the phone (not a failed check, not
 * missing data, not the app's own error, not the network), and the test does not look like it moves money or
 * changes an account (it may already have done so before it failed).
 */
function rerunCandidates(run, { texts = {} } = {}) {
  const r = run || {};
  if (r.networkProblem || (r.configFailures || []).length || r.retryOf) return [];
  const failed = (r.tests || []).filter((t) => t.status === 'FAIL');
  const sensitive = new Set(RUN.sensitiveTests(failed.map((t) => `${t.className}.${t.method}`), { texts }));
  return [...new Set(failed.filter((t) => {
    const e = t.error || {}; const p = e.plain;
    if (p && p.noStepRan) return true;   // nothing happened in the app
    if (e.appSaid || !p) return false;
    if (!(p.infra || /not found|did not appear|screen changed/.test(p.text))) return false;
    if (LOGIN.test(`${t.className} ${t.method} ${t.description || ''}`)) return false;   // another PIN attempt may lock the account
    return !sensitive.has(`${t.className}.${t.method}`) && !sensitive.has(t.className);
  }).map((t) => `${t.className}#${t.method}`))];
}

/** After a re-run: tests that failed before and passed now are unstable. Changes both runs; returns the names. */
function markUnstable(prev, retry) {
  const passed = new Set((retry.tests || []).filter((t) => t.status === 'PASS').map((t) => `${t.className}#${t.method}`));
  const names = [];
  for (const t of prev.tests || []) if (t.status === 'FAIL' && passed.has(`${t.className}#${t.method}`)) { t.unstable = true; names.push(nameOf(t)); }
  for (const t of retry.tests || []) if (t.status === 'PASS' && (prev.tests || []).some((x) => x.unstable && x.className === t.className && x.method === t.method)) t.unstable = true;
  if (names.length) { prev.unstable = names; retry.unstable = names; }
  return names;
}

/**
 * The last runs (newest first) failed at login with the app's own error or a server problem, twice or more in a row:
 * another run would submit the PIN again and may lock the test account. Returns { runs, said, text } or null.
 */
function loginTrouble(runs, { within = 3 } = {}) {
  const recent = (runs || []).filter((r) => r && r.status && r.status !== 'running' && r.status !== 'cancelled').slice(0, within);
  const bad = [];
  for (const r of recent) {
    const hit = (r.tests || []).find((t) => t.status === 'FAIL' && LOGIN.test(`${t.className} ${t.method} ${t.description || ''}`) && t.error && (t.error.appSaid || (t.error.plain && t.error.plain.infra === false && /check failed/.test(t.error.plain.text))));
    if (!hit) break;
    bad.push({ id: r.id, said: hit.error.appSaid || hit.error.plain.text });
  }
  // 0.10.30: one run is enough when the framework stopped the logins (LoginGuard) or the app named its server or a
  // locked account - another PIN try then helps nothing and may lock the account
  const serious = recent[0] && (recent[0].loginStopped || (bad[0] && /went wrong|server|blocked|locked|bloque|suspend|too many|demasiados/i.test(bad[0].said)));
  if (!bad.length && recent[0] && recent[0].loginStopped) bad.push({ id: recent[0].id, said: recent[0].loginStopped.replace(/^the app refused a login with "?|"?\.$/g, '') });
  if (bad.length < (serious ? 1 : 2)) return null;
  return { runs: bad.map((b) => b.id), said: bad[0].said, text: `${bad.length === 1 ? 'The last run' : `The last ${bad.length} runs`} failed at login with the app saying "${short(bad[0].said, 120)}". Running again submits the PIN again and may lock the test account. Check that the login service and the account work (log in by hand once), then run.` };
}

module.exports = { causeOf, groupFailures, headline, rerunCandidates, markUnstable, loginTrouble };
