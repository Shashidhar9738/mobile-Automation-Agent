'use strict';
/* Browser side of the IntelliJ / browser version (C59): stands in for the VS Code webview API and shows the agent's
   questions (confirmations, paths), notices and progress. Every text is set with textContent (never as HTML). */
(function () {
  let cid = null; const queue = []; let state = {};
  try { const t = new URLSearchParams(location.search).get('t'); if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t); } catch (e) { /* default */ }
  try { state = JSON.parse(sessionStorage.getItem('maa.state') || '{}'); } catch (e) { state = {}; }

  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-maa-client': cid || '' }, body: JSON.stringify(body), credentials: 'same-origin' });
  }
  window.acquireVsCodeApi = function () {
    return {
      postMessage: function (m) { if (cid) post('/msg', m); else queue.push(m); },
      getState: function () { return state; },
      setState: function (s) { state = s; try { sessionStorage.setItem('maa.state', JSON.stringify(s)); } catch (e) { /* private window */ } return s; },
    };
  };

  // ---------- small UI ----------
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  let layer = null; let toasts = null; let bar = null;
  function ensureUi() {
    if (layer) return;
    layer = el('div', 'sa-layer'); layer.hidden = true;
    toasts = el('div', 'sa-toasts');
    bar = el('div', 'sa-progress'); bar.hidden = true;
    document.body.appendChild(layer); document.body.appendChild(toasts); document.body.appendChild(bar);
  }
  const progress = new Map();
  function renderProgress() {
    ensureUi(); bar.textContent = '';
    if (!progress.size) { bar.hidden = true; return; }
    bar.hidden = false;
    progress.forEach(function (p) {
      const row = el('div', 'sa-progress-row');
      row.appendChild(el('span', 'sa-spinner'));
      row.appendChild(el('span', 'sa-progress-text', (p.title || 'Working') + (p.message ? ' — ' + p.message : '')));
      bar.appendChild(row);
    });
  }
  function toast(m) {
    ensureUi();
    const t = el('div', 'sa-toast sa-' + (m.level || 'info'));
    t.appendChild(el('div', 'sa-toast-msg', m.message));
    if (m.detail) t.appendChild(el('div', 'sa-toast-detail', m.detail));
    const x = el('button', 'sa-x', '×'); x.title = 'Close'; x.onclick = function () { t.remove(); }; t.appendChild(x);
    toasts.appendChild(t);
    setTimeout(function () { t.remove(); }, m.level === 'error' ? 20000 : 9000);
  }
  const open = new Map();
  function answer(id, value) { const b = open.get(id); if (b) { b.remove(); open.delete(id); } layer.hidden = !open.size; post('/answer', { id: id, answer: value }); }
  function question(m) {
    ensureUi(); if (open.has(m.id)) return;
    const box = el('div', 'sa-dialog sa-' + (m.level || 'info')); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    box.appendChild(el('div', 'sa-dialog-msg', m.message));
    if (m.detail) box.appendChild(el('div', 'sa-dialog-detail', m.detail));
    const btns = el('div', 'sa-buttons');
    if (m.kind === 'path') {
      box.appendChild(el('div', 'sa-dialog-detail', m.save ? 'Type the full path to save to.' : (m.folders ? 'Type or paste the full folder path.' : 'Type or paste the full file path.')));
      const input = el('input', 'sa-input'); input.type = 'text'; input.spellcheck = false; box.appendChild(input);
      const ok = el('button', 'sa-primary', 'OK'); ok.onclick = function () { answer(m.id, input.value || null); };
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') ok.click(); });
      btns.appendChild(ok); setTimeout(function () { input.focus(); }, 0);
    } else {
      (m.buttons || []).forEach(function (b, i) { const btn = el('button', i === 0 ? 'sa-primary' : 'sa-secondary', b); btn.onclick = function () { answer(m.id, b); }; btns.appendChild(btn); });
    }
    const cancel = el('button', 'sa-secondary', 'Cancel'); cancel.onclick = function () { answer(m.id, null); }; btns.appendChild(cancel);
    box.appendChild(btns);
    box.addEventListener('keydown', function (e) { if (e.key === 'Escape') answer(m.id, null); });
    layer.appendChild(box); open.set(m.id, box); layer.hidden = false;
    const first = btns.querySelector('button'); if (first && m.kind !== 'path') first.focus();
  }
  function closeQuestion(id) { const b = open.get(id); if (b) { b.remove(); open.delete(id); } if (layer) layer.hidden = !open.size; }

  // ---------- the connection ----------
  function connect() {
    const es = new EventSource('/events');
    es.onmessage = function (ev) {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m && m.type === '__sa') {
        if (m.kind === 'hello') {
          cid = m.cid; document.documentElement.classList.add('sa');
          document.title = 'Mobile Automation Agent' + (m.ide ? ' · ' + m.ide : '');
          while (queue.length) post('/msg', queue.shift());
        } else if (m.kind === 'toast') toast(m);
        else if (m.kind === 'confirm' || m.kind === 'path') question(m);
        else if (m.kind === 'close') closeQuestion(m.id);
        else if (m.kind === 'progress') { if (m.done) progress.delete(m.id); else progress.set(m.id, m); renderProgress(); }
        else if (m.kind === 'stopped') { es.close(); toast({ level: 'warning', message: 'The agent was stopped. Start it again from IntelliJ: Tools ▸ External Tools ▸ Mobile Automation Agent.' }); }
        return;
      }
      window.dispatchEvent(new MessageEvent('message', { data: m }));
    };
    es.onerror = function () { cid = null; };
    es.onopen = function () { /* hello follows */ };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { ensureUi(); }); else ensureUi();
  connect();
})();
