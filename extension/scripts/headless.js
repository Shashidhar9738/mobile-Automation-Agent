'use strict';
/**
 * Headless driver for the extension's panel (developer tool, C43).
 * Runs the REAL host code (src/panel.js) against the real agent home (~/MobileAutomationAgent by default) with only
 * the VS Code window simulated, so end-to-end checks can run from a terminal and their results show up in VS Code.
 *
 *   node scripts/headless.js <action> [jsonArgs]       e.g.  node scripts/headless.js selectClient '{"id":"globex"}'
 *   const { ask } = require('./scripts/headless');      (from another script)
 *
 * Secret storage is simulated in memory and pre-filled from environment variables named in MAA_SECRETS
 * (e.g. MAA_SECRETS="mobileAgent.cloud.globex.lambdatest=LT_ACCESS_KEY"), so keys never touch a file.
 * Confirmation dialogs answer with their first button (= the action) — use only for deliberate test runs.
 */
const path = require('path');
const os = require('os');
const Module = require('module');

const EXT = path.resolve(__dirname, '..');
const HOME = process.env.MAA_HOME || path.join(os.homedir(), 'MobileAutomationAgent');
const S = { dialog: null, posted: [], onMessage: null, store: new Map(), secrets: new Map(), progress: [] };
for (const pair of String(process.env.MAA_SECRETS || '').split(';').filter(Boolean)) {
  const [k, envName] = pair.split('='); if (k && envName && process.env[envName]) S.secrets.set(k, process.env[envName]);
}
const uri = (p) => ({ fsPath: p, toString() { return p; } });
const vscodeMock = {
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
  window: {
    createStatusBarItem: () => ({ show() {}, dispose() {} }),
    createWebviewPanel: () => ({ webview: { cspSource: '', asWebviewUri: (u) => u, postMessage: (m) => S.posted.push(m), onDidReceiveMessage: (f) => { S.onMessage = f; } }, reveal() {}, onDidDispose() {} }),
    showOpenDialog: async () => S.dialog, showWarningMessage: async (_m, _o, ...btns) => btns[0], showInformationMessage: async () => {},
    withProgress: async (_o, f) => {
      const r = f({ report: (p) => { S.progress.push(p.message); if (process.env.MAA_VERBOSE) console.log('  …', p.message); } }, { isCancellationRequested: false, onCancellationRequested() {} });
      if (!r || typeof r.then !== 'function') throw new Error('withProgress task must return a promise (VS Code calls .then on it)');   // like real VS Code
      return r;
    },
    createTerminal: () => ({ show() {}, sendText() {} }), showTextDocument: async () => {},
  },
  StatusBarAlignment: { Left: 1 }, ViewColumn: { One: 1, Beside: -2 }, ProgressLocation: { Notification: 15 },
  Position: class { constructor(l, c) { this.line = l; this.character = c; } }, Range: class { constructor(a, b) { this.start = a; this.end = b; } },
  Uri: { joinPath: (u, ...p) => uri(path.join(u.fsPath, ...p)), file: uri, parse: uri },
  workspace: { getConfiguration: () => ({ get: (k) => ({ homeDirectory: HOME, defaultLocatorForgeUrl: 'http://192.0.2.10:8000' }[k]) }), openTextDocument: async () => ({}) },
  env: { openExternal: async () => true }, extensions: { getExtension: () => null }, lm: { selectChatModels: async () => [] },
};
const orig = Module._load;
Module._load = function load(r, ...a) { return r === 'vscode' ? vscodeMock : orig.call(this, r, ...a); };

const ext = require(path.join(EXT, 'src', 'extension'));
const mem = { get: (k) => S.store.get(k), update: async (k, v) => { S.store.set(k, v); } };
const secrets = { get: async (k) => S.secrets.get(k), store: async (k, v) => { S.secrets.set(k, v); }, delete: async (k) => { S.secrets.delete(k); } };
const panel = ext.activate({ subscriptions: [], extensionUri: uri(EXT), extensionPath: EXT, globalState: mem, secrets, extension: { packageJSON: { version: 'headless' } } }).panel;
panel.show();

let seq = 0;
async function ask(type, args = {}) {
  const reqId = ++seq; await S.onMessage({ type, reqId, ...args });
  const r = S.posted.find((m) => m.reqId === reqId);
  if (!r.ok) throw new Error(`${type}: ${r.error}`);
  return r.data;
}
module.exports = { S, ask, panel, HOME, EXT };

if (require.main === module) {
  const [action, json] = process.argv.slice(2);
  if (!action) { console.error('usage: node scripts/headless.js <action> [jsonArgs]'); process.exit(2); }
  ask(action, json ? JSON.parse(json) : {}).then((d) => { console.log(JSON.stringify(d, null, 1).slice(0, 20000)); process.exit(0); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
