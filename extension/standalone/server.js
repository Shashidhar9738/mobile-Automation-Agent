#!/usr/bin/env node
'use strict';
/**
 * Mobile Automation Agent outside VS Code — for IntelliJ IDEA (or any editor) users (C59).
 *
 *   node standalone/server.js                 start (or reuse) the agent and open it in the browser
 *   node standalone/server.js --section run   open on a section (cases, generate, run, forge, framework, …)
 *   node standalone/server.js --stop          stop the running agent
 *   node standalone/server.js --no-open       start without opening a browser (prints the address)
 *
 * The same screens (media/panel.*) and the same host code (src/panel.js) as the VS Code extension, so both stay in step.
 * Safety: listens on 127.0.0.1 only; a random per-start key is required (HttpOnly SameSite=Strict cookie);
 * the Host and Origin headers are checked (blocks other web pages and DNS-rebinding); strict Content-Security-Policy.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { spawn } = require('child_process');

const EXT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };

const settingsHome = () => {
  try { const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), 'MobileAutomationAgent', '.standalone', 'settings.json'), 'utf8')); if (s['mobileAgent.homeDirectory']) return s['mobileAgent.homeDirectory']; } catch { /* default */ }
  return null;
};
const HOME = process.env.MAA_HOME || settingsHome() || path.join(os.homedir(), 'MobileAutomationAgent');
const SA = path.join(HOME, '.standalone');
const INFO = path.join(SA, 'server.json');

function openBrowser(url) {
  if (process.platform === 'win32') spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();   // explorer.exe drops '?…&…' URLs and opens Documents
  else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}
function call(info, p, method = 'GET') {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: info.port, path: p, method, timeout: 1500,
      headers: { Cookie: `maa=${info.token}`, Origin: `http://127.0.0.1:${info.port}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve(0)); req.on('timeout', () => { req.destroy(); resolve(0); }); req.end();
  });
}
const readInfo = () => { try { return JSON.parse(fs.readFileSync(INFO, 'utf8')); } catch { return null; } };
const startUrl = (info, section) => `http://127.0.0.1:${info.port}/?k=${info.token}${section ? `&s=${encodeURIComponent(section)}` : ''}`;

async function main() {
  fs.mkdirSync(SA, { recursive: true });
  const section = opt('--section') || '';
  const running = readInfo();
  const alive = running && (await call(running, '/ping')) === 200;

  if (flag('--stop')) {
    if (!alive) { console.log('The agent is not running.'); return; }
    await call(running, '/shutdown', 'POST'); console.log('Stopped.'); return;
  }
  if (alive) {
    console.log(`The agent is already running on http://127.0.0.1:${running.port} — opening it.`);
    if (!flag('--no-open')) openBrowser(startUrl(running, section));
    return;
  }
  await start(section);
}

async function start(section) {
  const token = crypto.randomBytes(24).toString('hex');
  const clients = new Map();               // cid -> res (SSE)
  const routes = new Map();                // global reqId -> { cid, reqId }
  const pending = new Map();               // question id -> { q, resolve }
  let gseq = 0; let cseq = 0; let qseq = 0;

  const send = (res, m) => { try { res.write(`data: ${JSON.stringify(m)}\n\n`); } catch { /* gone */ } };
  const bus = {
    broadcast: (m) => { for (const res of clients.values()) send(res, m); },
    ask: (q) => new Promise((resolve) => {
      // 0.10.28: unique across restarts, so a page left open from an earlier start can never answer a new question
      const id = `q${process.pid.toString(36)}-${Date.now().toString(36)}-${++qseq}`; const m = { type: '__sa', ...q, kind: q.kind, id };
      pending.set(id, { m, resolve }); bus.broadcast(m);
    }),
  };

  // the vscode stand-in, then the REAL extension
  const { createShim } = require('./vscodeShim');
  const shim = createShim({ home: HOME, extPath: EXT, bus });
  const orig = Module._load;
  Module._load = function load(r, ...a) { return r === 'vscode' ? shim.vscode : orig.call(this, r, ...a); };
  shim.connect((m) => {
    if (m && m.reqId != null && routes.has(m.reqId)) {
      const r = routes.get(m.reqId); routes.delete(m.reqId);
      const res = clients.get(r.cid); if (res) send(res, { ...m, reqId: r.reqId });
      return;
    }
    bus.broadcast(m);
  });
  const pkg = JSON.parse(fs.readFileSync(path.join(EXT, 'package.json'), 'utf8'));
  const uri = (p) => ({ scheme: 'file', fsPath: p, path: p, toString() { return p; } });
  const ext = require(path.join(EXT, 'src', 'extension'));
  const api = ext.activate({ subscriptions: [], extensionUri: uri(EXT), extensionPath: EXT, globalState: shim.globalState, secrets: shim.secrets,
    extension: { packageJSON: { ...pkg, version: pkg.version } }, extensionMode: 1 });
  const panel = api && api.panel;
  if (panel && panel.show) panel.show();

  const media = path.join(EXT, 'media');
  const here = __dirname;
  const STATIC = {
    '/panel.css': [path.join(media, 'panel.css'), 'text/css'], '/panel.js': [path.join(media, 'panel.js'), 'text/javascript'],
    '/icon.svg': [path.join(media, 'icon.svg'), 'image/svg+xml'], '/activity.svg': [path.join(media, 'activity.svg'), 'image/svg+xml'],
    '/sa-client.js': [path.join(here, 'client.js'), 'text/javascript'], '/sa-theme.css': [path.join(here, 'theme.css'), 'text/css'],
  };
  const CSP = "default-src 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const cookieOk = (req) => (req.headers.cookie || '').split(/;\s*/).some((c) => c === `maa=${token}`);

  let port = 0;
  const server = http.createServer((req, res) => {
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) { res.writeHead(421); return res.end(); }
    const u = new URL(req.url, `http://${host}`);
    const sec = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };

    // first visit: the key in the address becomes a cookie, then the key is taken out of the address
    if (u.pathname === '/' && u.searchParams.get('k')) {
      if (u.searchParams.get('k') !== token) { res.writeHead(403, sec); return res.end('This link is from an earlier start. Open the agent again from IntelliJ (Tools ▸ External Tools).'); }
      const q = new URLSearchParams();
      const s = u.searchParams.get('s'); if (s) q.set('s', s);
      const t = u.searchParams.get('t'); if (t === 'dark' || t === 'light') q.set('t', t);   // IntelliJ passes its theme
      res.writeHead(303, { ...sec, 'Set-Cookie': `maa=${token}; HttpOnly; SameSite=Strict; Path=/`, Location: q.toString() ? `/?${q}` : '/' });
      return res.end();
    }
    if (!cookieOk(req)) { res.writeHead(403, { ...sec, 'content-type': 'text/plain; charset=utf-8' }); return res.end('Open the agent from IntelliJ (Tools ▸ External Tools ▸ Mobile Automation Agent) or run: node standalone/server.js'); }
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (!origin || (origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`)) { res.writeHead(403, sec); return res.end(); }
    }

    if (u.pathname === '/') {
      const sectionParam = (u.searchParams.get('s') || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const html = fs.readFileSync(path.join(media, 'panel.html'), 'utf8')
        .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
        .replace('{{css}}', '/panel.css').replace('{{section}}', sectionParam)
        .replace(/<script nonce="\{\{nonce\}\}" src="\{\{js\}\}"><\/script>/, '<script src="/sa-client.js"></script><script src="/panel.js"></script>')
        .replace('</head>', '<link rel="stylesheet" href="/sa-theme.css" /></head>');
      res.writeHead(200, { ...sec, 'content-type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP }); return res.end(html);
    }
    if (STATIC[u.pathname]) {
      const [f, type] = STATIC[u.pathname];
      if (!fs.existsSync(f)) { res.writeHead(404, sec); return res.end(); }
      res.writeHead(200, { ...sec, 'content-type': `${type}; charset=utf-8` }); return res.end(fs.readFileSync(f));
    }
    if (u.pathname === '/ping') { res.writeHead(200, sec); return res.end('ok'); }
    if (u.pathname === '/events') {
      const cid = `c${++cseq}`;
      res.writeHead(200, { ...sec, 'content-type': 'text/event-stream', Connection: 'keep-alive' });
      clients.set(cid, res);
      send(res, { type: '__sa', kind: 'hello', cid, ide: shim.ide ? path.basename(path.dirname(path.dirname(shim.ide))) : null, version: pkg.version });
      for (const p of pending.values()) send(res, p.m);              // questions still waiting for an answer
      const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch { /* gone */ } }, 20000);
      req.on('close', () => { clearInterval(ka); clients.delete(cid); });
      return;
    }
    const body = (f) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 5e6) req.destroy(); }); req.on('end', () => { let j; try { j = JSON.parse(b || '{}'); } catch { res.writeHead(400, sec); return res.end(); } f(j); }); };
    if (u.pathname === '/msg' && req.method === 'POST') {
      const cid = String(req.headers['x-maa-client'] || '');
      return body(async (m) => {
        res.writeHead(204, sec); res.end();
        if (m && m.reqId != null) { const g = ++gseq; routes.set(g, { cid, reqId: m.reqId }); m = { ...m, reqId: g }; }
        try { await shim.deliver(m); } catch (e) {
          if (m && m.reqId != null && routes.has(m.reqId)) { const r = routes.get(m.reqId); routes.delete(m.reqId); const c = clients.get(r.cid); if (c) send(c, { reqId: r.reqId, ok: false, error: e.message }); }
          console.error(e.message);
        }
      });
    }
    if (u.pathname === '/answer' && req.method === 'POST') {
      return body((j) => {
        const p = pending.get(j.id);
        if (p) { pending.delete(j.id); bus.broadcast({ type: '__sa', kind: 'close', id: j.id }); p.resolve(j.answer == null ? undefined : String(j.answer)); }
        res.writeHead(204, sec); res.end();
      });
    }
    if (u.pathname === '/shutdown' && req.method === 'POST') {
      res.writeHead(204, sec); res.end();
      bus.broadcast({ type: '__sa', kind: 'stopped' });
      setTimeout(() => { try { fs.unlinkSync(INFO); } catch { /* gone */ } process.exit(0); }, 200);
      return;
    }
    res.writeHead(404, sec); res.end();
  });

  const pv = opt('--port') || process.env.MAA_PORT; const wanted = pv !== undefined && pv !== '' && !Number.isNaN(Number(pv)) ? Number(pv) : 5180;
  await new Promise((resolve) => {
    server.once('error', () => { server.listen(0, '127.0.0.1', resolve); });   // busy -> any free port
    server.listen(wanted, '127.0.0.1', resolve);
  });
  port = server.address().port;
  const info = { port, token, pid: process.pid, started: new Date().toISOString() };
  fs.writeFileSync(INFO, JSON.stringify(info));
  const cleanup = () => {
    try { if (panel && panel.stopKeptTunnels) panel.stopKeptTunnels(); } catch { /* closing anyway */ }   // 0.10.28: kept LambdaTest tunnel
    try { const cur = readInfo(); if (cur && cur.pid === process.pid) fs.unlinkSync(INFO); } catch { /* gone */ }
  };
  process.on('exit', cleanup);
  process.on('SIGINT', () => process.exit(0)); process.on('SIGTERM', () => process.exit(0));

  console.log(`Mobile Automation Agent ${pkg.version} is running on http://127.0.0.1:${port}`);
  console.log(`Agent home: ${HOME}`);
  console.log(shim.ide ? `Files open in: ${shim.ide}` : 'IntelliJ IDEA not found — files open with the system default app (set MAA_IDE to idea64.exe to change).');
  console.log('Keep this window open while you use the agent. Close it (or run with --stop) to stop.');
  if (!flag('--no-open')) openBrowser(startUrl(info, section));
  else console.log(`Open: ${startUrl(info, section)}`);
}

main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
