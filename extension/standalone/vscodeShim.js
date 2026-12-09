'use strict';
/**
 * Stand-in for the `vscode` module so the SAME host code (src/panel.js) runs outside VS Code (IntelliJ / browser mode, C59).
 *
 * - Questions that need a person (confirmations, "Upload this?") are shown in the browser page and WAIT for a click.
 *   Nothing is ever auto-confirmed.
 * - File/folder pickers are the real Windows dialogs (PowerShell + WinForms); elsewhere the page asks for a path.
 * - Secrets (cloud keys) are encrypted with Windows DPAPI for this Windows user (never stored as plain text);
 *   on other systems they are kept in memory for the session only. Values come and go through environment
 *   variables of a child process, never command-line arguments.
 * - "Open file" opens it in IntelliJ IDEA when it is installed (or MAA_IDE), otherwise with the system default.
 * - GitHub Copilot is a VS Code feature: here AI-only steps are skipped, everything else works.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';

function createShim({ home, extPath, bus }) {
  const saDir = path.join(home, '.standalone');
  fs.mkdirSync(saDir, { recursive: true });

  // ---------- settings: package.json defaults, overridden by <home>/.standalone/settings.json ----------
  const pkg = JSON.parse(fs.readFileSync(path.join(extPath, 'package.json'), 'utf8'));
  const defaults = {};
  for (const [k, v] of Object.entries((pkg.contributes && pkg.contributes.configuration && pkg.contributes.configuration.properties) || {})) defaults[k] = v.default;
  // the server's home (MAA_HOME or the standalone settings) is the agent's home: without this the panel used the default folder
  if (home) defaults['mobileAgent.homeDirectory'] = home;
  const readSettings = () => { try { return JSON.parse(fs.readFileSync(path.join(saDir, 'settings.json'), 'utf8')); } catch { return {}; } };

  // ---------- small helpers ----------
  let seq = 0;
  const ask = (q) => bus.ask(q);                         // shows a question in the page, resolves with the answer
  const note = (m) => bus.broadcast({ type: '__sa', kind: 'toast', message: String(m) });

  function ps(script, env = {}) {
    return new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`],
      { env: { ...process.env, ...env }, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(String(out).trim())));
    });
  }

  function findIde() {
    if (process.env.MAA_IDE && fs.existsSync(process.env.MAA_IDE)) return process.env.MAA_IDE;
    if (!IS_WIN) return null;
    const roots = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'JetBrains'), path.join(process.env.LOCALAPPDATA || '', 'Programs')];
    for (const r of roots) {
      let dirs = []; try { dirs = fs.readdirSync(r).filter((d) => /intellij idea/i.test(d)).sort().reverse(); } catch { /* none */ }
      for (const d of dirs) { const exe = path.join(r, d, 'bin', 'idea64.exe'); if (fs.existsSync(exe)) return exe; }
    }
    const tb = path.join(process.env.LOCALAPPDATA || '', 'JetBrains', 'Toolbox', 'scripts', 'idea.cmd');
    return fs.existsSync(tb) ? tb : null;
  }
  const ide = findIde();

  function openWithSystem(target) {
    if (IS_WIN) spawn(/^https?:/i.test(target) ? 'rundll32.exe' : 'explorer.exe', /^https?:/i.test(target) ? ['url.dll,FileProtocolHandler', target] : [target], { detached: true, stdio: 'ignore' }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
  }
  function openFile(file, line) {
    if (ide && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const args = line ? ['--line', String(line), file] : [file];
      if (/\.cmd$/i.test(ide)) spawn('cmd.exe', ['/d', '/c', ide, ...args], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      else spawn(ide, args, { detached: true, stdio: 'ignore' }).unref();
    } else openWithSystem(file);
  }

  // ---------- file pickers ----------
  function filterString(filters) {
    const parts = Object.entries(filters || {}).map(([name, exts]) => `${name}|${exts.map((e) => `*.${e}`).join(';')}`);
    parts.push('All files|*.*');
    return parts.join('|');
  }
  async function showOpenDialog(o = {}) {
    // tests only: MAA_TEST_PICK = a JSON file with the paths to "pick", in order (no Windows dialog is opened)
    if (process.env.MAA_TEST_PICK) {
      let list = []; try { list = JSON.parse(fs.readFileSync(process.env.MAA_TEST_PICK, 'utf8')); } catch { /* none left */ }
      const next = list.shift(); fs.writeFileSync(process.env.MAA_TEST_PICK, JSON.stringify(list));
      return next ? [uriFile(next)] : undefined;
    }
    const folders = o.canSelectFolders && o.canSelectFiles === false;
    if (IS_WIN) {
      const spec = { title: o.title || o.openLabel || 'Choose', filter: filterString(o.filters), multi: !!o.canSelectMany,
        dir: o.defaultUri && o.defaultUri.fsPath ? o.defaultUri.fsPath : '' };
      const script = folders
        ? `Add-Type -AssemblyName System.Windows.Forms; $s=$env:MAA_DLG|ConvertFrom-Json; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description=$s.title; $d.ShowNewFolderButton=$true; if($s.dir){$d.SelectedPath=$s.dir}; $w=New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; if($d.ShowDialog($w) -eq 'OK'){ ConvertTo-Json @($d.SelectedPath) }`
        : `Add-Type -AssemblyName System.Windows.Forms; $s=$env:MAA_DLG|ConvertFrom-Json; $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Title=$s.title; $d.Filter=$s.filter; $d.Multiselect=$s.multi; if($s.dir){$d.InitialDirectory=$s.dir}; $w=New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; if($d.ShowDialog($w) -eq 'OK'){ ConvertTo-Json @($d.FileNames) }`;
      note(folders ? 'A folder picker opened (it may be behind this window).' : 'A file picker opened (it may be behind this window).');
      try {
        const out = await ps(script, { MAA_DLG: JSON.stringify(spec) });
        if (!out) return undefined;
        const list = [].concat(JSON.parse(out)).filter(Boolean);
        return list.length ? list.map((p) => uriFile(p)) : undefined;
      } catch { /* fall back to typing the path */ }
    }
    const typed = await ask({ kind: 'path', message: o.title || o.openLabel || 'Path', folders });
    if (!typed) return undefined;
    const p = String(typed).trim().replace(/^"|"$/g, '');
    return fs.existsSync(p) ? [uriFile(p)] : (note(`Not found: ${p}`), undefined);
  }
  async function showSaveDialog(o = {}) {
    if (process.env.MAA_TEST_PICK) {   // tests only (see showOpenDialog)
      let list = []; try { list = JSON.parse(fs.readFileSync(process.env.MAA_TEST_PICK, 'utf8')); } catch { /* none left */ }
      const next = list.shift(); fs.writeFileSync(process.env.MAA_TEST_PICK, JSON.stringify(list));
      return next ? uriFile(next) : undefined;
    }
    if (IS_WIN) {
      const spec = { title: o.title || o.saveLabel || 'Save', filter: filterString(o.filters), file: o.defaultUri && o.defaultUri.fsPath ? o.defaultUri.fsPath : '' };
      try {
        const out = await ps(`Add-Type -AssemblyName System.Windows.Forms; $s=$env:MAA_DLG|ConvertFrom-Json; $d=New-Object System.Windows.Forms.SaveFileDialog; $d.Title=$s.title; $d.Filter=$s.filter; if($s.file){$d.FileName=[IO.Path]::GetFileName($s.file); $d.InitialDirectory=[IO.Path]::GetDirectoryName($s.file)}; $w=New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; if($d.ShowDialog($w) -eq 'OK'){ ConvertTo-Json $d.FileName }`, { MAA_DLG: JSON.stringify(spec) });
        return out ? uriFile(JSON.parse(out)) : undefined;
      } catch { /* fall back */ }
    }
    const typed = await ask({ kind: 'path', message: o.title || 'Save as (full path)', save: true });
    return typed ? uriFile(String(typed).trim().replace(/^"|"$/g, '')) : undefined;
  }

  // ---------- messages ----------
  function message(level) {
    return async (msg, ...rest) => {
      let opts = {}; let buttons = rest;
      if (rest[0] && typeof rest[0] === 'object' && !Array.isArray(rest[0])) { opts = rest[0]; buttons = rest.slice(1); }
      buttons = buttons.map((b) => (typeof b === 'string' ? b : b && b.title)).filter(Boolean);
      if (!buttons.length && !opts.modal) { bus.broadcast({ type: '__sa', kind: 'toast', level, message: String(msg), detail: opts.detail || '' }); return undefined; }
      const answer = await ask({ kind: 'confirm', level, message: String(msg), detail: opts.detail || '', buttons });
      return buttons.includes(answer) ? answer : undefined;      // closing the box = Cancel
    };
  }

  // ---------- terminals: a new console window ----------
  function createTerminal(o = {}) {
    const name = typeof o === 'string' ? o : (o.name || 'Mobile Automation Agent');
    const env = { ...process.env, ...((o && o.env) || {}) };
    return {
      show() {}, dispose() {},
      sendText(text) {
        if (IS_WIN) {
          const cmd = `$host.UI.RawUI.WindowTitle = ${JSON.stringify(name).replace(/"/g, "'")}; ${text}`;
          spawn('powershell.exe', ['-NoExit', '-NoProfile', '-EncodedCommand', Buffer.from(cmd, 'utf16le').toString('base64')],
            { env, detached: true, stdio: 'ignore' }).unref();
        } else {
          spawn('sh', ['-c', text], { env, detached: true, stdio: 'ignore' }).unref();
          note(`Started in the background: ${name}`);
        }
      },
    };
  }

  // ---------- state + secrets ----------
  const stateFile = path.join(saDir, 'state.json');
  let state = {}; try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* new */ }
  const globalState = {
    get: (k, d) => (k in state ? state[k] : d), keys: () => Object.keys(state),
    update: async (k, v) => { if (v === undefined) delete state[k]; else state[k] = v; fs.writeFileSync(stateFile, JSON.stringify(state, null, 1)); },
  };

  const secretFile = path.join(saDir, 'secrets.dpapi.json');
  const mem = new Map();
  for (const pair of String(process.env.MAA_SECRETS || '').split(';').filter(Boolean)) {
    const [k, envName] = pair.split('='); if (k && envName && process.env[envName]) mem.set(k, process.env[envName]);
  }
  const readBlobs = () => { try { return JSON.parse(fs.readFileSync(secretFile, 'utf8')); } catch { return {}; } };
  const writeBlobs = (b) => fs.writeFileSync(secretFile, JSON.stringify(b, null, 1));
  const secrets = {
    async get(k) {
      if (mem.has(k)) return mem.get(k);
      const blob = IS_WIN && readBlobs()[k];
      if (!blob) return undefined;
      try {
        const v = await ps('$s=ConvertTo-SecureString $env:MAA_BLOB; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))', { MAA_BLOB: blob });
        mem.set(k, v); return v;
      } catch { return undefined; }
    },
    async store(k, v) {
      mem.set(k, v);
      if (!IS_WIN) return;
      const blob = await ps('ConvertTo-SecureString $env:MAA_VAL -AsPlainText -Force | ConvertFrom-SecureString', { MAA_VAL: String(v) });
      const b = readBlobs(); b[k] = blob; writeBlobs(b);
    },
    async delete(k) { mem.delete(k); if (IS_WIN) { const b = readBlobs(); if (k in b) { delete b[k]; writeBlobs(b); } } },
  };

  // ---------- the module ----------
  function uriFile(p) { return { scheme: 'file', fsPath: p, path: p, toString() { return p; } }; }
  function uriParse(s) { const m = /^([a-z][a-z0-9+.-]*):/i.exec(String(s)); return { scheme: m ? m[1].toLowerCase() : 'file', fsPath: String(s), path: String(s), toString() { return String(s); } }; }
  let webviewPost = () => {}; let onMsg = null;

  const vscode = {
    __standalone: true,
    version: 'standalone',
    commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => undefined },
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createWebviewPanel: () => {
        const disposers = [];
        return {
          webview: { cspSource: "'self'", html: '', asWebviewUri: (u) => u, postMessage: async (m) => { webviewPost(m); return true; }, onDidReceiveMessage: (f) => { onMsg = f; return { dispose() {} }; } },
          reveal() {}, onDidDispose: (f) => { disposers.push(f); return { dispose() {} }; }, dispose() {},
        };
      },
      showOpenDialog, showSaveDialog,
      showWarningMessage: message('warning'), showInformationMessage: message('info'), showErrorMessage: message('error'),
      withProgress: async (o, f) => {
        const id = `p${++seq}`; const title = (o && o.title) || '';
        bus.broadcast({ type: '__sa', kind: 'progress', id, title, message: '' });
        try {
          return await f({ report: (p) => bus.broadcast({ type: '__sa', kind: 'progress', id, title, message: (p && p.message) || '' }) },
            { isCancellationRequested: false, onCancellationRequested() { return { dispose() {} }; } });
        } finally { bus.broadcast({ type: '__sa', kind: 'progress', id, done: true }); }
      },
      createTerminal,
      showTextDocument: async (d, o) => {
        const f = d && (d.fileName || d.fsPath || (d.uri && d.uri.fsPath));
        const sel = o && o.selection && o.selection.start;
        if (f) openFile(f, sel && Number.isInteger(sel.line) ? sel.line + 1 : undefined);   // IntelliJ: idea64 --line N file
        return {};
      },
    },
    workspace: {
      getConfiguration: (section) => ({
        get: (k, d) => { const key = section ? `${section}.${k}` : k; const s = readSettings(); const v = key in s ? s[key] : defaults[key]; return v === undefined || v === '' ? (d !== undefined ? d : v) : v; },
        update: async () => undefined,
      }),
      openTextDocument: async (f) => { const p = typeof f === 'string' ? f : (f && f.fsPath); return { fileName: p, uri: uriFile(p) }; },
      workspaceFolders: undefined,
    },
    env: {
      appName: 'Mobile Automation Agent (IntelliJ / browser)',
      openExternal: async (u) => { const s = String(u && u.fsPath && u.scheme === 'file' ? u.fsPath : u); if (/^(https?:|file:)/i.test(s) || fs.existsSync(s)) openWithSystem(s); return true; },
      clipboard: { writeText: async () => undefined },
    },
    extensions: { getExtension: () => null },
    lm: undefined,
    StatusBarAlignment: { Left: 1, Right: 2 }, ViewColumn: { One: 1, Beside: -2, Active: -1 }, ProgressLocation: { Notification: 15, Window: 10 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Position: class { constructor(line, character) { this.line = line; this.character = character; } },
    Range: class { constructor(a, b, c, d) { if (typeof a === 'number') { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } else { this.start = a; this.end = b; } } },
    TreeItem: class { constructor(label) { this.label = label; } }, ThemeIcon: class { constructor(id) { this.id = id; } },
    Uri: { file: uriFile, parse: uriParse, joinPath: (u, ...p) => uriFile(path.join(u.fsPath, ...p)) },
  };

  return {
    vscode, ide, globalState, secrets,
    connect(post) { webviewPost = post; },
    deliver: (m) => (onMsg ? onMsg(m) : Promise.reject(new Error('The agent is still starting.'))),
    openFile, home: os.homedir(),
  };
}

module.exports = { createShim };
