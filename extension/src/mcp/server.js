'use strict';
/**
 * The agent as an MCP server (C49, D36): Model Context Protocol = JSON-RPC 2.0 over stdio, one JSON message per line.
 * VS Code starts it for Copilot's agent mode (extension.js registers it); any other MCP client can start it with
 *   node src/mcp/server.js          (agent home from MAA_HOME, Java from MAA_JAVA or PATH)
 *
 * READ-ONLY on purpose: it answers questions about clients, test cases, how they were understood, locators,
 * screen paths and recorded screens. Generating, running, healing and anything that changes files or touches a
 * device stay in the agent's panel, where a person reviews each step. No secret is ever returned: env: references
 * are shown as references, the cloud key file is never read.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { ClientStore } = require('../core/clientStore');
const { CaseStore } = require('../import/caseStore');
const { LocatorRepo } = require('../gen/locatorRepo');
const U = require('../gen/understand');

const PROTOCOL = '2025-06-18';
const VERSION = (() => { try { return require('../../package.json').version; } catch { return '0'; } })();
const store = new ClientStore(process.env.MAA_HOME || path.join(os.homedir(), 'MobileAutomationAgent'));
const JAR = process.env.MAA_RUNTIME_JAR || path.join(__dirname, '..', '..', 'runtime', 'mobile-agent-runtime.jar');

const client = (id) => {
  const c = id ? store.get(id) : null;
  if (!c) throw new Error(`No client "${id}". Call list_clients for the ids.`);
  return c;
};
const readJson = (file, d) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return d; } };
/** Answers without secrets: env: references stay references; anything else that looks secret is hidden. */
const safeAnswers = (a) => JSON.parse(JSON.stringify(a || {}), (k, v) => (typeof v === 'string' && /pin|password|secret|otp/i.test(k) && !/^env:/.test(v) && v !== '@testdata' ? '******' : v));

const TOOLS = [
  { name: 'list_clients', description: 'The clients the Mobile Automation Agent works for: id, name, app, automation project folder, cloud device, test-case counts by status.',
    inputSchema: { type: 'object', properties: {} },
    run() {
      return store.list().map((c) => {
        const cases = Object.values(new CaseStore(store.dir(c.id)).load().cases);
        const by = {}; cases.forEach((x) => { by[x.status] = (by[x.status] || 0) + 1; });
        const app = ((c.projects || [])[0] || {}).apps ? (c.projects[0].apps[0] || {}) : {};
        return { id: c.id, name: c.name, app: app.androidPackage || app.iosBundleId || '', project: c.framework ? c.framework.path : null,
          projectKind: c.framework ? c.framework.sourceType : null, copiedFrom: (c.framework && c.framework.clonedFrom) || null,
          cloud: c.cloud && c.cloud.device ? `${c.cloud.provider}: ${c.cloud.device.name} / ${c.cloud.device.version}` : null, testCases: cases.length, byStatus: by };
      });
    } },
  { name: 'list_test_cases', description: 'Test cases of a client with id, title, module and automation status (automated, draft, cannot-automate, not-started…). Optional filters.',
    inputSchema: { type: 'object', properties: { client: { type: 'string' }, status: { type: 'string' }, module: { type: 'string' }, category: { type: 'string', description: 'e.g. Smoke, Sanity, Regression, or a suite name' }, text: { type: 'string', description: 'words in the id or title' } }, required: ['client'] },
    run({ client: id, status, module, category, text }) {
      client(id);
      const db = new CaseStore(store.dir(id)).load();
      const cat = (c) => require('../core/categories').categoriesOf({ type: c.fields.type || c.fields.polarity || '', suites: Object.values(db.suites || {}).filter((x) => x.keys.includes(c.key)).map((x) => x.name) });
      const all = Object.values(db.cases).filter((c) => !category || cat(c).some((x) => x.toLowerCase() === String(category).toLowerCase()));
      const t = String(text || '').toLowerCase();
      return all.filter((c) => (!status || c.status === status) && (!module || String(c.fields.module || '').toLowerCase().includes(module.toLowerCase()))
        && (!t || `${c.id} ${c.fields.title || ''}`.toLowerCase().includes(t)))
        .map((c) => ({ id: c.id, title: c.fields.title || '', module: c.fields.module || '', categories: cat(c), status: c.status, note: c.statusNote || undefined }));
    } },
  { name: 'get_test_case', description: 'One test case: its text, status, and how the agent understood each step (action, element, value) plus the open questions that keep it DRAFT.',
    inputSchema: { type: 'object', properties: { client: { type: 'string' }, id: { type: 'string', description: 'test case id, e.g. TC_34' } }, required: ['client', 'id'] },
    run({ client: id, id: caseId }) {
      client(id);
      const dir = store.dir(id);
      const tc = Object.values(new CaseStore(dir).load().cases).find((c) => c.id === caseId || c.key === caseId);
      if (!tc) throw new Error(`No test case ${caseId} for ${id}.`);
      const answers = readJson(path.join(dir, 'answers.json'), { client: {}, cases: {} });
      const a = U.analyzeCase(tc, { client: answers.client, case: answers.cases[tc.key] || {} }, {});
      return { id: tc.id, status: tc.status, note: tc.statusNote || undefined, fields: tc.fields, steps: tc.steps,
        understood: [...a.preconditions, ...a.steps].map((s) => ({ text: s.text, action: s.action, target: s.target, value: s.value === undefined ? undefined : (/pin|password|otp/i.test(s.target || '') && !/^env:/.test(String(s.value)) ? '******' : s.value) })),
        checks: a.checks.map((c) => ({ text: c.text, action: c.action, target: c.target, value: c.value })),
        questions: a.questions.map((q) => q.text), answers: safeAnswers(answers.cases[tc.key]) };
    } },
  { name: 'find_element', description: 'Look up a screen element in the client\'s locator repository by words (e.g. "Profile Details", "PIN field"): best matches with screen, locators and where they came from.',
    inputSchema: { type: 'object', properties: { client: { type: 'string' }, words: { type: 'string' }, screen: { type: 'string', description: 'screen to prefer (optional)' } }, required: ['client', 'words'] },
    run({ client: id, words, screen }) {
      client(id);
      const repo = new LocatorRepo(store.dir(id)); const db = repo.load();
      return repo.match(words, { screen, db }).slice(0, 8).map((m) => { const e = db.elements[m.key]; return { name: e.name, screen: e.screen, score: Math.round(m.score * 100) / 100,
        locators: (e.strategies || []).filter((s) => !s.broken).map((s) => ({ strategy: s.strategy, value: s.value, source: s.source, verified: !!s.verified })) }; });
    } },
  { name: 'screen_paths', description: 'How each recorded screen of the client\'s app is reached: the labels tapped from the Home (or Login) screen, as recorded on a real phone.',
    inputSchema: { type: 'object', properties: { client: { type: 'string' } }, required: ['client'] },
    run({ client: id }) {
      client(id);
      const db = new LocatorRepo(store.dir(id)).load();
      const counts = {}; Object.values(db.elements || {}).forEach((e) => { counts[e.screen] = (counts[e.screen] || 0) + 1; });
      return Object.entries(db.screens || {}).filter(([n]) => counts[n]).map(([n, s]) => ({ screen: n, from: s.from, taps: s.path, elements: counts[n] }));
    } },
  { name: 'analyze_screen', description: 'Analyse a saved screen (Appium page source XML file): its elements with kind, label and the best stable locators. The file must be inside the agent\'s folder or a client\'s project.',
    inputSchema: { type: 'object', properties: { file: { type: 'string', description: 'absolute path of the .xml file' } }, required: ['file'] },
    async run({ file }) {
      const f = path.resolve(String(file || ''));
      const allowed = [store.home, ...store.list().map((c) => c.framework && c.framework.path).filter(Boolean)].map((x) => path.resolve(x).toLowerCase());
      if (!allowed.some((r) => f.toLowerCase().startsWith(r + path.sep) || f.toLowerCase() === r)) throw new Error('Only screens inside the agent\'s folder or a client\'s project can be analysed.');
      if (!/\.xml$/i.test(f) || !fs.existsSync(f)) throw new Error('Give the path of an existing .xml screen file.');
      let target = f; let tmp = null;
      if (/[^\x20-\x7e]/.test(f)) { tmp = path.join(os.tmpdir(), `maa-mcp-${process.pid}-${Date.now()}.xml`); fs.copyFileSync(f, tmp); target = tmp; }
      try {
        const out = await new Promise((res, rej) => execFile(process.env.MAA_JAVA || 'java', ['-jar', JAR, 'analyze', target], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 }, (e, so) => (e ? rej(new Error(`Java could not analyse the screen: ${e.message}`)) : res(so))));
        const j = JSON.parse(out.slice(out.indexOf('{')));
        if (j.error) throw new Error(j.error);
        return { screen: j.screenName || j.name || null, elements: (j.elements || []).slice(0, 150).map((e) => ({ kind: e.kind, label: e.label, locators: (e.locators || []).filter((l) => l.unique && l.stable).slice(0, 2).map((l) => `${l.strategy}: ${l.value}`) })) };
      } finally { if (tmp) fs.rmSync(tmp, { force: true }); }
    } },
  { name: 'automation_status', description: 'The client\'s AUTOMATION_STATUS.md (ready / draft with what each needs / cannot be automated), as last written by the agent.',
    inputSchema: { type: 'object', properties: { client: { type: 'string' } }, required: ['client'] },
    run({ client: id }) {
      const c = client(id);
      const f = c.framework && path.join(c.framework.path, 'AUTOMATION_STATUS.md');
      if (!f || !fs.existsSync(f)) return 'No status report yet. In the agent: Test cases → Write the status report.';
      return fs.readFileSync(f, 'utf8');
    } },
];
// AI-first generation with Copilot Chat (C63): context for writing the scripts, and where each script is
TOOLS.push(...require('./aiTools').aiTools({ store, client }));

// ---------------------------------------------------------------- JSON-RPC over stdio
function send(msg) { process.stdout.write(`${JSON.stringify(msg)}\n`); }
async function handle(m) {
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') { if (m && m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32600, message: 'Invalid request' } }); return; }
  const reply = (result) => { if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result }); };
  const fail = (code, message) => { if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code, message } }); };
  switch (m.method) {
    case 'initialize':
      return reply({ protocolVersion: PROTOCOL, capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'mobile-automation-agent', version: VERSION },
        instructions: 'To write or fix automated test scripts: call generation_context with the client and test case ids, follow its rules and team style exactly, edit the Java files it names, then run mvn -q test-compile. Read-only view of the Mobile Automation Agent: clients, test cases and how they were understood, locators, screen paths, recorded screens. To generate, run or heal tests, ask the person to use the agent\'s panel in VS Code.' });
    case 'notifications/initialized': case 'notifications/cancelled': return undefined;
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) });
    case 'tools/call': {
      const t = TOOLS.find((x) => x.name === (m.params || {}).name);
      if (!t) return fail(-32602, `Unknown tool ${(m.params || {}).name}`);
      try {
        const out = await t.run((m.params || {}).arguments || {});
        return reply({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }] });
      } catch (e) { return reply({ content: [{ type: 'text', text: e.message }], isError: true }); }
    }
    default: return fail(-32601, `Method not found: ${m.method}`);
  }
}

function serve(input = process.stdin) {
  let buf = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      Promise.resolve(handle(msg)).catch((e) => send({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: e.message } }));
    }
  });
}

if (require.main === module) serve();
module.exports = { TOOLS, handle, serve, PROTOCOL };
