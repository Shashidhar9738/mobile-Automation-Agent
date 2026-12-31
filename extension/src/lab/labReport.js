'use strict';
/**
 * 0.10.29 App Lab: one self-contained HTML report per lab run (bug reproducer, network lab, bug hunter, build compare,
 * language check), saved next to its evidence so it can be opened in any browser or attached to a ticket.
 */
const fs = require('fs');
const path = require('path');

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rel = (from, file) => (file ? path.relative(from, file).split(path.sep).map(encodeURIComponent).join('/') : '');
const secs = (ms) => `${Math.round((ms || 0) / 100) / 10} s`;
const CSS = `body{font:14px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif;margin:0;background:#f6f7f9;color:#1d2330}
header{background:#1f2a44;color:#fff;padding:18px 28px}header h1{margin:0 0 4px;font-size:20px}header p{margin:0;opacity:.8}
main{padding:20px 28px;max-width:1200px}.card{background:#fff;border:1px solid #e3e6ec;border-radius:8px;padding:14px 16px;margin:0 0 14px}
.verdict{font-size:17px;font-weight:600}.good{color:#137333}.warn{color:#b06000}.bad{color:#c5221f}.muted{color:#6b7280;font-size:12px}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;font-weight:600;background:#eef1f6}
.badge.good{background:#e6f4ea}.badge.bad{background:#fce8e6}.badge.warn{background:#fef7e0}
.steps{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px}.step img,.shot{width:100%;border:1px solid #dde1e8;border-radius:6px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #eceef2;padding:6px 8px;text-align:left;vertical-align:top}th{background:#fafbfc;font-weight:600}
code{background:#f1f3f6;padding:1px 4px;border-radius:4px}.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}`;

function page(title, sub, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head>
<body><header><h1>${esc(title)}</h1><p>${esc(sub)}</p></header><main>${body}<p class="muted">Made by Mobile Automation Agent (App Lab) on ${esc(new Date().toLocaleString())}.</p></main></body></html>`;
}

function stepCards(dir, steps) {
  return `<div class="steps">${steps.map((s) => `<div class="card step"><b class="${s.ok ? 'good' : 'bad'}">${s.ok ? '✓' : '✗'} ${s.i + 1}. ${esc(s.text)}</b>
    <div class="muted">${secs(s.ms)}${s.settleMs > 3000 ? ` · the app took ${secs(s.settleMs)} to settle` : ''}${s.stillBusy ? ' · <span class="bad">still loading</span>' : ''}${s.typed ? ` · typed ${esc(s.typed)}` : ''}</div>
    ${s.error ? `<div class="bad">${esc(s.error)}</div>` : ''}${s.appSaid ? `<div class="warn">The app showed: “${esc(s.appSaid)}”</div>` : ''}${s.system ? `<div class="bad">${esc(s.system.message)}</div>` : ''}
    ${s.pngFile ? `<a href="${rel(dir, s.pngFile)}"><img src="${rel(dir, s.pngFile)}" alt="screen after step ${s.i + 1}"></a>` : ''}</div>`).join('')}</div>`;
}

function bugReport(dir, { bug, result, verdict, device, sessionUrl }) {
  const cls = verdict.verdict === 'reproduced' ? 'bad' : verdict.verdict === 'not-reproduced' ? 'good' : 'warn';
  const body = `<div class="card"><div class="verdict ${cls}">${esc(verdict.why)}</div><div class="muted">${esc(device || '')}${sessionUrl ? ` · <a href="${esc(sessionUrl)}">video and logs on the cloud service</a>` : ''}</div></div>
  <div class="card two"><div><b>What should happen</b><p>${esc(bug.expected || '—')}</p></div><div><b>What happens (as reported)</b><p>${esc(bug.actual || '—')}</p></div></div>
  <h2>Every step</h2>${stepCards(dir, result.steps || [])}`;
  return write(dir, page(`Bug: ${bug.title || 'reported bug'}`, `${verdict.verdict === 'reproduced' ? 'Reproduced' : verdict.verdict === 'not-reproduced' ? 'Not reproduced' : 'Could not finish'} — ${(result.steps || []).length} step(s) followed`, body));
}

function networkReport(dir, { title, rows, device }) {
  const body = `<div class="card"><table><tr><th>Network</th><th>Result</th><th>Details</th></tr>${rows.map((r) => `<tr><td><b>${esc(r.sc.title)}</b><div class="muted">${esc(r.sc.explain)}</div></td>
    <td><span class="badge ${r.judge.grade}">${r.judge.grade === 'good' ? 'OK' : r.judge.grade === 'warn' ? 'Weak' : 'Problem'}</span> ${esc(r.judge.verdict)}</td><td>${r.judge.details.map((d) => `<div>${esc(d)}</div>`).join('')}</td></tr>`).join('')}</table></div>
  ${rows.map((r) => `<h2>${esc(r.sc.title)}</h2>${stepCards(dir, (r.run && r.run.steps) || [])}`).join('')}`;
  return write(dir, page(`Network lab: ${title}`, device || '', body));
}

function hunterReport(dir, { result, device }) {
  const f = result.findings;
  const body = `<div class="card"><div class="verdict ${f.length ? 'bad' : 'good'}">${f.length ? `${f.length} problem(s) found` : 'No problems found'}</div>
    <div class="muted">${result.actions} actions on ${result.screens} different screens in ${result.minutes} minute(s) · repeat this exact run with seed ${esc(result.seed)} · ${esc(device || '')}</div></div>
  ${f.map((x, i) => `<div class="card"><b class="bad">${i + 1}. ${esc({ crash: 'Crash', frozen: 'Frozen', error: 'Error message', blank: 'Empty screen', leak: 'Developer text on screen' }[x.kind] || x.kind)}</b> — ${esc(x.message)} ${x.times > 1 ? `<span class="badge">seen ${x.times}×</span>` : ''}
    <div class="two"><div><b>How to get there</b><ol>${x.trail.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></div><div>${x.pngFile ? `<img class="shot" src="${rel(dir, x.pngFile)}" alt="screen">` : ''}</div></div></div>`).join('')}`;
  return write(dir, page('Bug hunter', `${result.actions} actions, ${f.length} finding(s)`, body));
}

function compareReport(dir, r) {
  const s = r.summary;
  const body = `<div class="card"><b>${s.newScreens}</b> new screen(s) · <b>${s.goneScreens}</b> gone · <b>${s.changedScreens}</b> changed · <b>${s.sameScreens}</b> unchanged · <b>${r.heal.length}</b> locator(s) to fix</div>
  ${r.heal.length ? `<h2>Locators that will break</h2><div class="card"><table><tr><th>Element</th><th>Old locator (finds nothing now)</th><th>Most likely now</th><th>Sure?</th></tr>${r.heal.map((h) => `<tr><td><b>${esc(h.name)}</b><div class="muted">${esc(h.screen)}</div></td><td>${h.broken.map((b) => `<code>${esc(b.strategy)}: ${esc(b.value)}</code>`).join('<br>')}</td><td>${h.suggest.length ? h.suggest.map((b) => `<code>${esc(b.strategy)}: ${esc(b.value)}</code>`).join('<br>') : '<span class="bad">not found on the new build</span>'}<div class="muted">was “${esc(h.was)}”${h.now ? `, now “${esc(h.now)}”` : ''}</div></td><td>${Math.round(h.confidence * 100)}%</td></tr>`).join('')}</table></div>` : ''}
  ${r.added.length ? `<h2>New screens</h2><div class="steps">${r.added.map((a) => `<div class="card step"><b>${esc(a.name)}</b>${a.png ? `<img src="${rel(dir, a.png)}" alt="">` : ''}</div>`).join('')}</div>` : ''}
  ${r.gone.length ? `<h2>Screens not found in the new build</h2><div class="card">${r.gone.map((g) => `<div>${esc(g.name)}</div>`).join('')}<p class="muted">Removed, renamed, or not reached by the new recording.</p></div>` : ''}
  ${r.screens.filter((x) => !x.same).length ? `<h2>Changed screens</h2>${r.screens.filter((x) => !x.same).map((x) => `<div class="card"><b>${esc(x.now)}</b>
    ${x.changed.map((c) => `<div>✎ ${esc(c.from)} → <b>${esc(c.to)}</b></div>`).join('')}${x.added.map((a) => `<div class="good">+ ${esc(a)}</div>`).join('')}${x.removed.map((a) => `<div class="bad">− ${esc(a)}</div>`).join('')}
    <div class="two">${x.oldPng ? `<img class="shot" src="${rel(dir, x.oldPng)}" alt="old">` : '<span></span>'}${x.newPng ? `<img class="shot" src="${rel(dir, x.newPng)}" alt="new">` : ''}</div></div>`).join('')}` : ''}`;
  return write(dir, page('What changed in the new build', `${path.basename(r.oldDir)} → ${path.basename(r.newDir)}`, body));
}

function languageReport(dir, r, { title = '' } = {}) {
  const names = { untranslated: 'Not translated', mixed: 'Mixed languages', placeholder: 'Developer text', cut: 'Cut off', format: 'Number / money format' };
  const body = `<div class="card">${r.screens} screen(s) checked as a <b>${esc(r.langName)}</b> app${r.found ? ' (language found from the screens)' : ''}: ${r.findings.length ? Object.entries(r.counts).map(([k, v]) => `<b>${v}</b> ${esc(names[k] || k)}`).join(' · ') : '<span class="good">nothing to report</span>'}</div>
  <div class="card"><table><tr><th>Problem</th><th>Text</th><th>Why</th><th>Screen(s)</th></tr>${r.findings.map((f) => `<tr><td>${esc(names[f.kind] || f.kind)}</td><td><b>${esc(f.text)}</b></td><td>${esc(f.why)}</td><td class="muted">${f.screens.map(esc).join('<br>')}</td></tr>`).join('')}</table></div>`;
  return write(dir, page(`Language check${title ? `: ${title}` : ''}`, `${r.langName} · ${r.findings.length} finding(s)`, body));
}

function write(dir, html) { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, 'report.html'); fs.writeFileSync(f, html); return f; }

module.exports = { bugReport, networkReport, hunterReport, compareReport, languageReport, esc };
