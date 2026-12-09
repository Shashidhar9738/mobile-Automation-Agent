'use strict';
/** Choosing a client shows its automation project in VS Code (D53). VS Code is simulated. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let folders = []; let calls = []; let opened = []; let mode = 'explorer'; let answer = 'Open'; let wsFile = { fsPath: 'x.code-workspace' }; let asked = [];
const uri = (p) => ({ fsPath: p });
const vscodeMock = {
  workspace: {
    getConfiguration: () => ({ get: (k, d) => (k === 'openClientProject' ? mode : d) }),
    get workspaceFolders() { return folders.length ? folders : undefined; },
    get workspaceFile() { return wsFile; },
    updateWorkspaceFolders(start, del, ...add) {
      calls.push([start, del, add.length]);
      folders = [...folders.slice(0, start), ...add.map((a) => ({ uri: a.uri, name: a.name })), ...folders.slice(start + del)];
      return true;
    },
  },
  window: { showInformationMessage: async (msg, ...opts) => { asked.push(opts); return answer; } },
  commands: { executeCommand: async (cmd, u) => { opened.push([cmd, u.fsPath]); } },
  Uri: { file: uri },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscodeMock : origLoad.call(this, request, ...rest); };
const { Panel } = require('../src/panel');
Module._load = origLoad;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-cp-'));
const dirs = {};
for (const n of ['mine', 'globex', 'acme']) { dirs[n] = path.join(root, n); fs.mkdirSync(dirs[n]); }
const clients = {
  globex: { id: 'globex', name: 'GLOBEX', framework: { path: dirs.globex } },
  acme: { id: 'acme', name: 'ACME', framework: { path: dirs.acme } },
  gone: { id: 'gone', name: 'Gone', framework: { path: path.join(root, 'not-there') } },
  none: { id: 'none', name: 'New client' },
};
function panel() {
  const state = new Map();
  const p = Object.create(Panel.prototype);
  Object.defineProperty(p, 'store', { value: { get: (id) => clients[id] } });   // the real one is a getter
  p.context = { globalState: { get: (k, d) => (state.has(k) ? state.get(k) : d), update: async (k, v) => { state.set(k, v); } } };
  p.gs = state;
  return p;
}

test('choosing clients one after another: the previous client\'s project is replaced, the person\'s own folder stays', async () => {
  folders = [{ uri: uri(dirs.mine), name: 'mine' }]; calls = [];
  const p = panel();
  assert.deepEqual(await p.showClientProject('globex'), { shown: 'explorer' });
  assert.deepEqual(folders.map((f) => f.uri.fsPath), [dirs.mine, dirs.globex]);
  assert.equal(folders[1].name, 'GLOBEX — automation project');
  await p.showClientProject('acme');
  assert.deepEqual(folders.map((f) => f.uri.fsPath), [dirs.mine, dirs.acme], 'GLOBEX replaced by ACME');
  assert.ok(calls.every(([start]) => start > 0), 'the first folder is never touched (the extension would restart)');
  assert.equal(calls.length, 2, 'one change per choice (VS Code refuses a second before the first is done)');
  assert.deepEqual(await p.showClientProject('acme'), { shown: 'already' });
});

test('a folder the person opened is never taken out, even if it is a client\'s project', async () => {
  folders = [{ uri: uri(dirs.mine), name: 'mine' }, { uri: uri(dirs.globex), name: 'globex (opened by the person)' }];
  const p = panel();
  assert.deepEqual(await p.showClientProject('globex'), { shown: 'already' });
  await p.showClientProject('acme');
  assert.deepEqual(folders.map((f) => f.uri.fsPath), [dirs.mine, dirs.globex, dirs.acme]);
});

test('no project yet or folder missing: nothing happens; window without a folder: asks; settings newWindow and off', async () => {
  folders = [{ uri: uri(dirs.mine), name: 'mine' }]; calls = [];
  const p = panel();
  assert.deepEqual(await p.showClientProject('none'), { shown: false });
  assert.deepEqual(await p.showClientProject('gone'), { shown: false });
  assert.equal(calls.length, 0);
  folders = []; opened = []; answer = 'Open';
  assert.deepEqual(await p.showClientProject('globex'), { shown: 'window' });
  assert.deepEqual(opened, [['vscode.openFolder', dirs.globex]]);
  answer = 'Not now'; assert.deepEqual(await p.showClientProject('globex'), { shown: false });
  mode = 'newWindow'; opened = []; folders = [{ uri: uri(dirs.mine), name: 'mine' }];
  assert.deepEqual(await p.showClientProject('acme'), { shown: 'window' });
  assert.deepEqual(opened, [['vscode.openFolder', dirs.acme]]);
  mode = 'off'; calls = [];
  assert.deepEqual(await p.showClientProject('globex'), { shown: false });
  assert.equal(calls.length, 0);
  mode = 'explorer';
});

test('D54: a ONE-folder window is never turned into a workspace silently (VS Code would restart the agent)', async () => {
  wsFile = undefined; mode = 'explorer';
  folders = [{ uri: uri(dirs.mine), name: 'mine' }]; calls = []; opened = []; asked = [];
  const p = panel();
  answer = 'Not now';
  assert.deepEqual(await p.showClientProject('globex'), { shown: false });
  assert.equal(calls.length, 0, 'nothing added without asking');
  assert.deepEqual(asked[0], ['Open in new window', 'Add to this window', 'Not now']);
  assert.equal(p.gs.get(Panel.REOPEN_KEY), undefined);
  answer = 'Open in new window';
  assert.deepEqual(await p.showClientProject('globex'), { shown: 'window' });
  assert.deepEqual(opened, [['vscode.openFolder', dirs.globex]]);
  assert.equal(calls.length, 0);
  answer = 'Add to this window'; const posts = []; p.post = (m) => posts.push(m);
  const r = await p.showClientProject('globex');
  assert.deepEqual(posts.map((m) => m.type), ['notice', 'notice', 'restarting'], 'the panel shows what it is waiting for, then a reloading screen');
  assert.match(posts[0].text, /bottom right/);
  assert.deepEqual(r, { shown: 'explorer', restart: true });
  assert.deepEqual(folders.map((f) => f.uri.fsPath), [dirs.mine, dirs.globex]);
  const re = p.gs.get(Panel.REOPEN_KEY);
  assert.ok(re && re.section === 'clients' && Date.now() - re.at < 5000, 'the panel is reopened after the restart');
  // after the restart the window has a workspace file: the next client swaps silently, no question, no restart
  wsFile = { fsPath: 'Untitled.code-workspace' }; asked = []; calls = [];
  assert.deepEqual(await p.showClientProject('acme'), { shown: 'explorer' });
  assert.deepEqual(folders.map((f) => f.uri.fsPath), [dirs.mine, dirs.acme]);
  assert.equal(asked.length, 0);
  assert.equal(calls[0][0], 1, 'first folder untouched');
});

test('D54: choosing a client answers the panel before any folder question', async () => {
  wsFile = undefined; folders = [{ uri: uri(dirs.mine), name: 'mine' }]; asked = [];
  const p = panel();
  let shown = 0; p.showClientProject = async () => { shown++; };
  p.state = () => ({ ok: true });
  const r = await Panel.prototype.handlers.selectClient.call(p, { id: 'globex' });
  assert.deepEqual(r, { ok: true });
  assert.equal(shown, 0, 'folder step not yet started when the answer is returned');
  await new Promise((res) => setTimeout(res, 400));
  assert.equal(shown, 1);
  assert.equal(p.gs.get('mobileAgent.activeClient'), 'globex', 'the choice is saved at once');
  wsFile = { fsPath: 'x.code-workspace' };
});

test('D54: a project is never created for a different client than the page shows', async () => {
  const p = panel();
  p.activeId = () => 'globex';
  let dialogs = 0; vscodeMock.window.showOpenDialog = async () => { dialogs++; return undefined; };
  await assert.rejects(() => Panel.prototype.handlers.createFramework.call(p, { clientId: 'acme' }), /page shows ACME, but the active client is GLOBEX.*Nothing was created/);
  await assert.rejects(() => Panel.prototype.handlers.createFrameworkFrom.call(p, { sourceId: 'acme', clientId: 'acme' }), /active client is GLOBEX/);
  assert.equal(dialogs, 0, 'stopped before any folder is chosen');
  const r = await Panel.prototype.handlers.createFramework.call(p, { clientId: 'globex' });
  assert.deepEqual(r, { cancelled: true }); assert.equal(dialogs, 1, 'same client: goes on to the folder choice');
});
