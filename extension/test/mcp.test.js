'use strict';
// C49: the agent as an MCP server (JSON-RPC 2.0 over stdio), read-only, no secrets returned.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { ClientStore } = require('../src/core/clientStore');
const { CaseStore } = require('../src/import/caseStore');

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-home-'));
  const store = new ClientStore(h);
  const c = store.create('Acme Bank');
  const cs = new CaseStore(store.dir(c.id));
  cs.commit([{ id: 'TC_1', fields: { title: 'Open history', module: 'History', steps: 'Tap History', expected: 'History is displayed', preconditions: 'User is logged in' }, steps: ['Tap History'] }], { originalName: 'x.xlsx', sheet: 'S' });
  fs.writeFileSync(path.join(store.dir(c.id), 'answers.json'), JSON.stringify({ client: { login: { user: '0900', secret: 'env:ACME_PIN' } }, cases: {} }));
  return { h, id: c.id };
}

function talk(env, messages) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp', 'server.js')], { env: { ...process.env, ...env } });
    let out = ''; const want = messages.filter((m) => m.id !== undefined).length;
    p.stdout.on('data', (d) => { out += d; if (out.trim().split('\n').filter(Boolean).length >= want) { p.kill(); } });
    p.on('exit', () => { try { resolve(out.trim().split('\n').filter(Boolean).map(JSON.parse)); } catch (e) { reject(e); } });
    p.on('error', reject);
    for (const m of messages) p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    setTimeout(() => p.kill(), 20000);
  });
}

test('MCP server: handshake, read-only tools, answers from the agent\'s data, errors as tool results', async () => {
  const { h, id } = home();
  const r = await talk({ MAA_HOME: h }, [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'list_clients', arguments: {} } },
    { id: 4, method: 'tools/call', params: { name: 'get_test_case', arguments: { client: id, id: 'TC_1' } } },
    { id: 5, method: 'tools/call', params: { name: 'get_test_case', arguments: { client: 'nobody', id: 'TC_1' } } },
    { id: 6, method: 'tools/call', params: { name: 'analyze_screen', arguments: { file: path.join(os.homedir(), 'elsewhere.xml') } } },
    { id: 7, method: 'nope' },
  ]);
  const by = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.equal(by[1].result.serverInfo.name, 'mobile-automation-agent');
  assert.ok(by[1].result.capabilities.tools);
  const tools = by[2].result.tools;
  assert.ok(tools.length >= 6 && tools.every((t) => t.annotations.readOnlyHint && t.inputSchema.type === 'object'));
  const clients = JSON.parse(by[3].result.content[0].text);
  assert.equal(clients[0].name, 'Acme Bank'); assert.equal(clients[0].testCases, 1);
  const tc = JSON.parse(by[4].result.content[0].text);
  assert.equal(tc.id, 'TC_1');
  assert.ok(tc.understood.some((s) => s.action === 'tap' && /History/.test(s.target)), JSON.stringify(tc.understood));
  assert.equal(by[5].result.isError, true);
  assert.equal(by[6].result.isError, true, 'files outside the agent folder and projects are refused');
  assert.match(by[6].result.content[0].text, /Only screens inside/);
  assert.equal(by[7].error.code, -32601);
  assert.ok(!JSON.stringify(r).includes('secrets.json'));
});
