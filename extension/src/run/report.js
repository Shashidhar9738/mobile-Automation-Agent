'use strict';
// D82: one self-contained HTML report per run, kept in the run's own folder (target/ is overwritten by the next run).
// Everything is inside the file (styles, screenshots), so it opens in any browser and can be mailed or attached.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dur = (ms) => (ms == null ? '—' : ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
const STATUS = { passed: ['ok', 'Passed'], failed: ['bad', 'Failed'], error: ['bad', 'Did not run properly'], cancelled: ['muted', 'Stopped'], running: ['warn', 'Running'] };
const TEST = { PASS: ['ok', 'passed'], FAIL: ['bad', 'failed'], SKIP: ['warn', 'skipped'] };
const MAX_SHOTS = 12; const MAX_SHOT_BYTES = 2 * 1024 * 1024;

/** Screenshots to put in the report: [{ name, dataUri }] from files inside root (only png/jpg, size-capped). */
function loadShots(root, files) {
  const out = [];
  for (const f of (files || []).slice(-MAX_SHOTS)) {
    try {
      const p = path.resolve(root, f); if (!p.startsWith(path.resolve(root) + path.sep)) continue;
      const st = fs.statSync(p); if (st.size > MAX_SHOT_BYTES || !/\.(png|jpe?g)$/i.test(p)) continue;
      out.push({ name: path.basename(p), dataUri: `data:image/${/png$/i.test(p) ? 'png' : 'jpeg'};base64,${fs.readFileSync(p).toString('base64')}` });
    } catch { /* gone */ }
  }
  return out;
}

/** The report page for a finished (or failed-to-start) run. `shots` = [{ name, dataUri }]; `logTail` = last log lines. */
function buildRunReport(run, { clientName = '', shots = [], logTail = '', caseIds = {} } = {}) {
  const r = run || {}; const t = r.totals; const b = STATUS[r.status] || ['muted', r.status || '—'];
  const tests = (r.tests || []).slice().sort((x, y) => (x.status === 'FAIL' ? -1 : 0) - (y.status === 'FAIL' ? -1 : 0));
  const fails = tests.filter((x) => x.status === 'FAIL');
  const props = Object.entries(r.props || {}).filter(([, v]) => v);
  const caseOf = (x) => x.caseId || caseIds[x.caseKey] || '';
  const pct = t && t.total ? Math.round((t.passed / t.total) * 100) : null;
  const shotFor = (x) => shots.filter((s) => s.name.toLowerCase().includes(String(x.method || '').toLowerCase()) || s.name.toLowerCase().includes(String(x.className || '').split('.').pop().toLowerCase()));
  const used = new Set();
  const failCards = fails.map((x) => {
    const own = shotFor(x); own.forEach((s) => used.add(s.name));
    return `<div class="card fail"><div><b>${esc(caseOf(x))}</b> <code>${esc(String(x.className || '').split('.').pop())}.${esc(x.method)}</code>${x.description ? ` <span class="muted">${esc(x.description)}</span>` : ''}</div>
      ${x.video && /^https:\/\/[\w.-]*lambdatest\.com\//.test(x.video) ? `<p><a href="${esc(x.video)}">▶ Watch the video of this test (LambdaTest, kept 30 days)</a></p>` : ''}
      ${x.error && x.error.appSaid ? `<p><b>The app showed: ${esc(x.error.appSaid)}</b> (on the screen when the test failed: the app or its server said no, not the script)</p>` : ''}
      ${x.error && x.error.plain ? `<p><b>${esc(x.error.plain.text)}</b> ${esc(x.error.plain.hint)}</p>` : ''}
      <p${x.error && x.error.plain ? ' class="muted"' : ''}><b>${esc(x.error ? String(x.error.type).split('.').pop() : 'Failed')}</b>: ${esc(x.error ? x.error.message : '')}</p>
      ${own.map((s) => `<figure><img src="${s.dataUri}" alt="${esc(s.name)}"><figcaption>${esc(s.name)}</figcaption></figure>`).join('')}
      ${x.error && x.error.stack ? `<details><summary>Technical details</summary><pre>${esc(x.error.stack)}</pre></details>` : ''}</div>`;
  }).join('');
  const otherShots = shots.filter((s) => !used.has(s.name));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Test run ${esc(r.id)}${clientName ? ` · ${esc(clientName)}` : ''}</title>
<style>
:root{--ok:#1a7f37;--bad:#cf222e;--warn:#9a6700;--muted:#59636e;--line:#d1d9e0;--bg:#f6f8fa}
*{box-sizing:border-box}body{font:14px/1.5 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2328;margin:0;background:#fff}
main{max-width:1100px;margin:0 auto;padding:28px 24px 60px}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 10px}
.muted{color:var(--muted)}.badge{display:inline-block;padding:1px 9px;border-radius:999px;font-size:12px;font-weight:600;color:#fff;background:var(--muted)}
.badge.ok{background:var(--ok)}.badge.bad{background:var(--bad)}.badge.warn{background:var(--warn)}
.tiles{display:flex;gap:12px;flex-wrap:wrap;margin:18px 0}.tile{flex:1 1 130px;border:1px solid var(--line);border-radius:8px;padding:12px 14px}
.tile .n{font-size:26px;font-weight:600}.tile.ok .n{color:var(--ok)}.tile.bad .n{color:var(--bad)}.tile.warn .n{color:var(--warn)}
.bar{height:8px;border-radius:4px;background:var(--line);overflow:hidden;display:flex}.bar i{display:block;height:100%}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{background:var(--bg);font-weight:600}
code{font:12px Consolas,Menlo,monospace;background:var(--bg);padding:1px 4px;border-radius:4px}
pre{font:12px/1.45 Consolas,Menlo,monospace;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:10px;overflow:auto;max-height:420px;white-space:pre-wrap}
.card{border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:10px 0}.card.fail{border-left:4px solid var(--bad)}.card.warn{border-left:4px solid var(--warn)}
figure{display:inline-block;margin:8px 12px 0 0}figure img{max-width:260px;max-height:520px;border:1px solid var(--line);border-radius:6px}figcaption{font-size:11px;color:var(--muted)}
footer{margin-top:40px;font-size:12px;color:var(--muted)}@media print{details{display:none}}
</style></head><body><main>
<h1>Test run ${esc(r.id)} <span class="badge ${b[0]}">${esc(b[1])}</span></h1>
<div class="muted">${clientName ? `${esc(clientName)} · ` : ''}started ${esc(r.startedAt ? new Date(r.startedAt).toLocaleString() : '—')} · took ${dur(r.durationMs)}${r.retryOf ? ` · repeated the failed tests of run ${esc(r.retryOf)}` : ''}</div>
${t ? `<div class="tiles"><div class="tile"><div class="n">${t.total}</div>tests</div><div class="tile ok"><div class="n">${t.passed}</div>passed</div><div class="tile bad"><div class="n">${t.failed}</div>failed</div><div class="tile warn"><div class="n">${t.skipped}</div>skipped</div>${pct != null ? `<div class="tile"><div class="n">${pct}%</div>pass rate</div>` : ''}</div>
<div class="bar" aria-label="${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped">${t.total ? `<i style="width:${(t.passed / t.total) * 100}%;background:var(--ok)"></i><i style="width:${(t.failed / t.total) * 100}%;background:var(--bad)"></i><i style="width:${(t.skipped / t.total) * 100}%;background:var(--warn)"></i>` : ''}</div>` : ''}
${r.networkProblem ? `<div class="card fail"><b>Network problem:</b> ${esc(r.networkProblem.text)}</div>` : ''}
${r.problem ? `<div class="card fail"><b>The run did not produce test results.</b> Usually the project did not compile, the device or Appium was not reachable, or a setting is missing.<pre>${esc(r.problem)}</pre></div>` : ''}
${(r.configFailures || []).length ? `<div class="card warn"><b>Set-up failed before the tests</b> — the tests after it were skipped.${r.configFailures.map((x) => `<p><code>${esc(x.method)}</code>: ${esc((x.error && x.error.message) || '')}</p>${x.error && x.error.stack ? `<details><summary>Technical details</summary><pre>${esc(x.error.stack)}</pre></details>` : ''}`).join('')}</div>` : ''}
${(r.failureGroups || []).length > 1 || ((r.failureGroups || [])[0] || { tests: [] }).tests.length > 1 ? `<h2>Failures by cause</h2>${r.headline ? `<p><b>${esc(r.headline)}</b></p>` : ''}<table><tr><th>Cause</th><th>Tests</th><th>What to do</th></tr>${r.failureGroups.map((g) => `<tr><td><b>${esc(g.title)}</b></td><td>${g.tests.length}<div class="muted">${g.tests.slice(0, 8).map(esc).join(', ')}${g.tests.length > 8 ? '…' : ''}</div></td><td>${esc(g.hint || '')}</td></tr>`).join('')}</table>` : ''}
${(r.unstable || []).length ? `<div class="card warn"><b>Unstable, not broken:</b> ${r.unstable.map(esc).join(', ')} failed and then passed when run once more by itself. Usually timing or test data - worth a longer wait, not a bug report.</div>` : ''}
${fails.length ? `<h2>Why tests failed (${fails.length})</h2>${failCards}` : ''}
${tests.length ? `<h2>All tests</h2><table><tr><th>Test case</th><th>Test</th><th>Result</th><th>Time</th></tr>${tests.map((x) => { const tb = x.unstable ? ['warn', x.status === 'PASS' ? 'passed (unstable)' : 'failed, then passed (unstable)'] : (TEST[x.status] || ['muted', x.status]); return `<tr><td>${esc(caseOf(x)) || '<span class="muted">—</span>'}</td><td><code>${esc(String(x.className || '').split('.').pop())}.${esc(x.method)}</code>${x.description ? `<div class="muted">${esc(x.description)}</div>` : ''}</td><td><span class="badge ${tb[0]}">${esc(tb[1])}</span></td><td>${dur(x.durationMs)}</td></tr>`; }).join('')}</table>` : ''}
${otherShots.length ? `<h2>Screenshots</h2>${otherShots.map((s) => `<figure><img src="${s.dataUri}" alt="${esc(s.name)}"><figcaption>${esc(s.name)}</figcaption></figure>`).join('')}` : ''}
<h2>Run details</h2><table>
<tr><th>Command</th><td><code>${esc(r.command || '')}</code></td></tr>
${props.length ? `<tr><th>Settings</th><td>${props.map(([k, v]) => `<code>${esc(k)}=${esc(v)}</code>`).join(' ')}</td></tr>` : ''}
${r.framework ? `<tr><th>Project</th><td><code>${esc(r.framework)}</code></td></tr>` : ''}
${r.sensitiveConfirmed ? `<tr><th>Sensitive tests confirmed</th><td>${r.sensitiveConfirmed.map(esc).join(', ')}</td></tr>` : ''}
</table>
${logTail ? `<details><summary>Log (last lines)</summary><pre>${esc(logTail)}</pre></details>` : ''}
<footer>Made by the Mobile Automation Agent.</footer>
</main></body></html>
`;
}

/** Write report.html into the run's folder; returns its path. */
function writeRunReport(runDir, run, opts = {}) {
  let logTail = opts.logTail;
  if (logTail == null) { try { logTail = fs.readFileSync(path.join(runDir, 'maven.log'), 'utf8').split(/\r?\n/).slice(-150).join('\n'); } catch { logTail = ''; } }
  const p = path.join(runDir, 'report.html');
  fs.writeFileSync(p, buildRunReport(run, { ...opts, logTail }));
  return p;
}

/** Copy the Allure result files this run wrote (changed since `since`) into destDir; returns how many. */
function keepAllureResults(srcDir, destDir, since) {
  let names = []; try { names = fs.readdirSync(srcDir); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    const p = path.join(srcDir, name);
    try { const st = fs.statSync(p); if (!st.isFile() || st.mtimeMs < since - 2000) continue; } catch { continue; }
    fs.mkdirSync(destDir, { recursive: true }); fs.copyFileSync(p, path.join(destDir, name)); n++;
  }
  return n;
}

/** Make a one-file Allure report with the Allure command-line tool (if installed). Resolves to the file or null. */
function generateAllure(resultsDir, outDir, { timeoutMs = 180000 } = {}) {
  return new Promise((resolve) => {
    if (!fs.existsSync(resultsDir)) return resolve(null);
    const q = (x) => `"${String(x).replace(/"/g, '')}"`;
    let child;
    try { child = spawn(`allure generate ${q(resultsDir)} -o ${q(outDir)} --clean --single-file`, { shell: true, windowsHide: true, stdio: 'ignore' }); } catch { return resolve(null); }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('exit', (code) => { clearTimeout(timer); const f = path.join(outDir, 'index.html'); resolve(code === 0 && fs.existsSync(f) ? f : null); });
  });
}

module.exports = { buildRunReport, writeRunReport, loadShots, generateAllure, keepAllureResults };
