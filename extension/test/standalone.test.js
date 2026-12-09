'use strict';
// C59: IntelliJ / browser version — the vscode stand-in and the local server's protections.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createShim } = require('../standalone/vscodeShim');

const EXT = path.resolve(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maa-sa-'));

test('confirmations wait for the person and never auto-confirm', async () => {
  const asked = []; let answerWith;
  const bus = { broadcast: () => {}, ask: (q) => { asked.push(q); return new Promise((r) => { answerWith = r; }); } };
  const { vscode } = createShim({ home: tmp(), extPath: EXT, bus });
  const p = vscode.window.showWarningMessage('Remove the client?', { modal: true }, 'Remove');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(asked.length, 1); assert.deepStrictEqual(asked[0].buttons, ['Remove']);
  answerWith(undefined);                                                    // closed the box
  assert.strictEqual(await p, undefined);
  const p2 = vscode.window.showWarningMessage('Upload?', 'Upload'); await new Promise((r) => setImmediate(r));
  answerWith('Something else');                                             // only a real button counts
  assert.strictEqual(await p2, undefined);
  const p3 = vscode.window.showWarningMessage('Upload?', 'Upload'); await new Promise((r) => setImmediate(r));
  answerWith('Upload'); assert.strictEqual(await p3, 'Upload');
});

test('notices without buttons do not block; settings fall back to package defaults; state persists', async () => {
  const sent = []; const home = tmp();
  const bus = { broadcast: (m) => sent.push(m), ask: () => { throw new Error('should not ask'); } };
  const s = createShim({ home, extPath: EXT, bus });
  assert.strictEqual(await s.vscode.window.showInformationMessage('Saved.'), undefined);
  assert.strictEqual(sent[0].kind, 'toast');
  assert.strictEqual(s.vscode.workspace.getConfiguration('mobileAgent').get('ai.maxRequestsPerDay'), 300);
  fs.writeFileSync(path.join(home, '.standalone', 'settings.json'), JSON.stringify({ 'mobileAgent.ai.maxRequestsPerDay': 5 }));
  assert.strictEqual(s.vscode.workspace.getConfiguration('mobileAgent').get('ai.maxRequestsPerDay'), 5);
  await s.globalState.update('k', 'v');
  assert.strictEqual(createShim({ home, extPath: EXT, bus }).globalState.get('k'), 'v');
});

test('secrets are never written as plain text', { skip: process.platform !== 'win32' && 'DPAPI is Windows-only' }, async () => {
  const home = tmp(); const bus = { broadcast: () => {}, ask: async () => undefined };
  const s = createShim({ home, extPath: EXT, bus });
  await s.secrets.store('mobileAgent.cloud.x.lambdatest', 'TEST-SECRET-VALUE-123');
  const raw = fs.readFileSync(path.join(home, '.standalone', 'secrets.dpapi.json'), 'utf8');
  assert.ok(!raw.includes('TEST-SECRET-VALUE-123'));
  const fresh = createShim({ home, extPath: EXT, bus });                   // a new start reads it back
  assert.strictEqual(await fresh.secrets.get('mobileAgent.cloud.x.lambdatest'), 'TEST-SECRET-VALUE-123');
  await fresh.secrets.delete('mobileAgent.cloud.x.lambdatest');
  assert.ok(!fs.readFileSync(path.join(home, '.standalone', 'secrets.dpapi.json'), 'utf8').includes('lambdatest'));
});

function req(port, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); });
    r.on('error', () => resolve({ status: 0 })); if (body) r.write(body); r.end();
  });
}

test('the local server: key, Host, Origin checks, CSP, and replies go back to the asking tab', { timeout: 60000 }, async () => {
  const home = tmp();
  const child = spawn(process.execPath, [path.join(EXT, 'standalone', 'server.js'), '--no-open', '--port', '0'], { env: { ...process.env, MAA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = ''; await new Promise((resolve, reject) => {
      child.stdout.on('data', (c) => { out += c; if (/Open: /.test(out)) resolve(); });
      child.on('exit', () => reject(new Error(`server exited: ${out}`)));
    });
    const info = JSON.parse(fs.readFileSync(path.join(home, '.standalone', 'server.json'), 'utf8'));
    const { port, token } = info; const H = { Host: `127.0.0.1:${port}` };
    assert.strictEqual((await req(port, '/', { headers: H })).status, 403);                                   // no key
    assert.strictEqual((await req(port, '/?k=wrong', { headers: H })).status, 403);
    assert.strictEqual((await req(port, '/', { headers: { Host: 'attacker.example', Cookie: `maa=${token}` } })).status, 421);   // DNS rebinding
    const first = await req(port, `/?k=${token}`, { headers: H });
    assert.strictEqual(first.status, 303); assert.match(String(first.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    const C = { ...H, Cookie: `maa=${token}` };
    const page = await req(port, '/', { headers: C });
    assert.strictEqual(page.status, 200); assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.ok(!/\{\{/.test(page.body), 'all placeholders filled');
    assert.strictEqual((await req(port, '/msg', { method: 'POST', headers: C, body: '{}' })).status, 403);              // no Origin
    assert.strictEqual((await req(port, '/msg', { method: 'POST', headers: { ...C, Origin: 'http://evil.example' }, body: '{}' })).status, 403);

    // a tab connects, asks for the state with ITS OWN reqId, and gets the answer back under that reqId
    const msgs = []; let cid;
    const es = http.request({ host: '127.0.0.1', port, path: '/events', headers: C }, (res) => {
      let buf = ''; res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const d = /^data: (.*)$/m.exec(ev); if (d) { const m = JSON.parse(d[1]); msgs.push(m); if (m.kind === 'hello') cid = m.cid; } } });
    }); es.end();
    for (let i = 0; i < 50 && !cid; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(cid);
    const r = await req(port, '/msg', { method: 'POST', headers: { ...C, Origin: `http://127.0.0.1:${port}`, 'x-maa-client': cid, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'getState', reqId: 7 }) });
    assert.strictEqual(r.status, 204);
    for (let i = 0; i < 50 && !msgs.some((m) => m.reqId === 7); i++) await new Promise((res) => setTimeout(res, 100));
    const reply = msgs.find((m) => m.reqId === 7);
    assert.ok(reply && reply.ok, 'reply routed back with the original reqId');
    es.destroy();
    assert.strictEqual((await req(port, '/shutdown', { method: 'POST', headers: { ...C, Origin: `http://127.0.0.1:${port}` } })).status, 204);
  } finally { child.kill(); }
});
