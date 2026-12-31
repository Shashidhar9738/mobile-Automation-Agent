'use strict';
/**
 * Webview host: shows the UI and routes its requests to the core modules.
 * Protocol: webview -> {type, reqId, ...args}; host -> {type:'reply', reqId, ok, data|error}; host may push {type:'...'}.
 */
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { ClientStore, defaultHome } = require('./core/clientStore');
const { scanFramework, ROLE_INFO } = require('./core/frameworkScanner');
const { scanDoctor } = require('./core/frameworkDoctor');
const { proveFix, applyPlan, history, undoFix } = require('./core/doctorFix');
/** The saved locators of every client that uses this project follow the moved fields. */
function fdRescan(panel, root) {
  for (const c of panel.store.list()) if (c && c.framework && c.framework.path && path.resolve(c.framework.path) === path.resolve(root)) { try { panel.scanAndSave(c.id, c.framework); } catch { /* the project itself is done; the locator list can be rescanned from Automation framework */ } }
}
const { extractZip } = require('./core/archive');
const lf = require('./integrations/locatorForge');
const { checkLocatorForge } = lf;
const { CopilotProvider } = require('./ai/copilot');
const { readSpreadsheet, parseCsv } = require('./import/sheets');
const TC = require('./import/testCases');
const { CaseStore, STATUSES, findIdsInProject, EDITABLE: CS_EDITABLE } = require('./import/caseStore');
const doctor = require('./env/doctor');
const MAVENPREP = require('./env/mavenPrep');
const APPINSTALL = require('./env/appInstall');
const DEVACT = require('./env/deviceActions');
const tools = require('./env/tools');
const SPEED = require('./env/deviceSpeed');
const REC = require('./gen/recorder');
const LANGSTEPS = require('./gen/languageSteps');
const { generateStandardFramework, writeFramework, packageSegment, classSegment, testDataJava, installRuntime, runDraftsJava, RUN_DRAFTS_SERVICE, restoreMissingFramework, upgradeFramework, frameworkVersionOf, GENERATOR_VERSION } = require('./generator/standardFramework');

/** 0.10.28: true when the project's config leaves app.session at its default ("method" or not set). */
function sessionSettingIsDefault(root, envName) {
  const dir = path.join(root, 'src', 'test', 'resources', 'config');
  let files = []; try { files = fs.readdirSync(dir).filter((f) => /\.properties$/.test(f)); } catch { return true; }
  const env = String(envName || '').trim();
  if (env) files = files.filter((f) => f === `${env}.properties` || !/^(dev|qa|uat|sit|staging|prod|preprod|test)\.properties$/i.test(f));
  for (const f of files) {
    let t = ''; try { t = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
    const m = /^\s*app\.session\s*[=:]\s*(\S*)/m.exec(t);
    if (m && m[1] && !/^method$/i.test(m[1])) return false;
  }
  return true;
}
const { cloneFramework, copyFrameworkAsIs, writeClone, inheritStyle, addHealing } = require('./generator/frameworkClone');
const U = require('./gen/understand');
const AI = require('./gen/aiUnderstand');
const REVIEW = require('./ai/codeReview');
const CG = require('./gen/codegen');
const DF = require('./gen/dataFiles');
const { lint } = require('./gen/lint');
const SCRIPTS = require('./gen/scriptIndex');
const { aiGenerate } = require('./gen/aiGenerate');
/** "src/test/java/tests/acme/Consumer/LoginTest.java" -> "tests.acme.Consumer.LoginTest" */
const pkgOf = (rel, cls) => { const m = /(?:^|\/)src\/test\/java\/(.+)\.java$/.exec(rel || ''); return m ? m[1].split('/').join('.') : cls; };
const { LocatorRepo, SOURCES, humanize } = require('./gen/locatorRepo');
const { learnStyle } = require('./gen/styleLearner');
const { generateStyled } = require('./gen/styledCodegen');
const RUN = require('./run/runner');
const INSIGHT = require('./run/insights');
const REPORT = require('./run/report');
const { RunStore } = require('./run/runStore');
const CODEHIST = require('./run/codeHistory');
const CATS = require('./core/categories');
const IDS = require('./core/ids');
const os = require('os');
const REVIEWER = require('./review/reviewer');
const { ReviewStore } = require('./review/workSession');
const LANG = require('./gen/languageCheck');
const HEALCMP = require('./run/healingCompare');
const http = require('http');
const CLOUD = require('./integrations/cloud');
const LTTUNNEL = require('./integrations/ltTunnel');
const OTP = require('./integrations/otp');
const EXPLORE = require('./integrations/explorer');
const CLOUDSCREEN = require('./integrations/cloudScreen');
const { buildStatusReport, STATUS_FILE } = require('./gen/statusReport');
const { WebDriver } = require('./integrations/webdriver');
const runManager = new RUN.RunManager();

const ACTIVE_KEY = 'mobileAgent.activeClient';
/** D64: Copilot limits from the settings (read again before each use, so a changed setting applies at once). */
function aiLimits() {
  const c = vscode.workspace.getConfiguration('mobileAgent');
  return { maxRequestsPerDay: c.get('ai.maxRequestsPerDay'), maxTokensPerDay: c.get('ai.maxTokensPerDay'), maxTokensPerRequest: c.get('ai.maxTokensPerRequest') };
}

class Panel {
  constructor(context) {
    this.context = context;
    this.view = null;
    this.copilot = new CopilotProvider(vscode, context.globalState, aiLimits());
  }

  get store() {
    const home = vscode.workspace.getConfiguration('mobileAgent').get('homeDirectory') || defaultHome();
    if (!this._store || this._store.home !== home) this._store = new ClientStore(home);
    return this._store;
  }

  show(section) {
    if (this.view) { this.view.reveal(); if (section) this.post({ type: 'navigate', section }); return; }
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    this.view = vscode.window.createWebviewPanel('mobileAgent', 'Mobile Automation Agent', vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
    this.view.iconPath = vscode.Uri.joinPath(media, 'icon.svg');
    this.view.webview.html = this.html(this.view.webview, media, section);
    this.view.onDidDispose(() => { this.view = null; });
    this.view.webview.onDidReceiveMessage((m) => this.onMessage(m));
  }

  html(webview, media, section) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const tpl = fs.readFileSync(path.join(this.context.extensionPath, 'media', 'panel.html'), 'utf8');
    return tpl
      .replace(/\{\{nonce\}\}/g, nonce)
      .replace(/\{\{csp\}\}/g, webview.cspSource)
      .replace('{{css}}', webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.css')).toString())
      .replace('{{js}}', webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.js')).toString())
      .replace('{{section}}', section || '');
  }

  post(msg) { if (this.view) this.view.webview.postMessage(msg); }

  /**
   * The cloud access key: VS Code secret storage first, else the provider's standard environment variable
   * (e.g. LT_ACCESS_KEY, as CI machines and LambdaTest's own docs use). Never written anywhere by this method.
   */
  async cloudKey(clientId, providerId) { return (await this.resolveCloudKey(clientId, providerId)).key; }

  /** 'saved' | 'file' | 'env' | null — where the key comes from (shown on the page, never the key itself). */
  async cloudKeySource(clientId, providerId) { return (await this.resolveCloudKey(clientId, providerId)).source; }

  /** Order: VS Code secret storage → the agent's key file (secrets.json in the agent home) → environment variable. */
  async resolveCloudKey(clientId, providerId) {
    const saved = this.context.secrets ? await this.context.secrets.get(CLOUD.secretKey(clientId, providerId)) : null;
    if (saved) return { key: saved, source: 'saved' };
    const fromFile = CLOUD.keyFromFile(this.store.home, clientId, providerId);
    if (fromFile) return { key: fromFile, source: 'file' };
    const p = CLOUD.PROVIDERS[providerId];
    const env = p && process.env[p.env.key];
    return env ? { key: env, source: 'env' } : { key: null, source: null };
  }

  /** Cloud settings for the page - never includes the access key itself, only whether one is saved. */
  async cloudSummary(clientId) {
    const c = clientId && this.store.get(clientId); const cfg = (c && c.cloud) || null;
    if (!cfg || !cfg.provider) return { configured: false };
    const p = CLOUD.PROVIDERS[cfg.provider];
    const keySource = await this.cloudKeySource(clientId, cfg.provider); const hasKey = !!keySource;
    return { configured: true, provider: cfg.provider, providerName: p ? p.name : cfg.provider, username: cfg.username, region: cfg.region || null, build: cfg.build || '',
      hasKey, keySource, keyEnv: p ? p.env.key : null, keyFile: path.join(this.store.home, CLOUD.KEY_FILE), device: cfg.device || null, apps: cfg.apps || {}, ready: !!(hasKey && cfg.username && cfg.device && cfg.device.name) };
  }

  async onMessage(m) {
    const handler = this.handlers[m.type];
    if (!handler) return;
    try {
      const data = await handler.call(this, m);
      this.post({ type: 'reply', reqId: m.reqId, ok: true, data });
    } catch (e) {
      this.post({ type: 'reply', reqId: m.reqId, ok: false, error: e.message || String(e) });
    }
  }

  activeId() {
    const id = this.context.globalState.get(ACTIVE_KEY);
    return id && this.store.exists(id) ? id : (this.store.list()[0] || {}).id || null;
  }

  state() {
    const clients = this.store.list();
    const id = this.activeId();
    const client = id ? this.store.get(id) : null;
    const scan = id ? this.store.readJson(id, 'framework-scan.json') : null;
    return {
      version: this.context.extension ? this.context.extension.packageJSON.version : '',
      home: this.store.home,
      standalone: !!vscode.__standalone,
      clients: clients.map((c) => ({ id: c.id, name: c.name, framework: !!c.framework, copySource: !!(c.framework && !['generated', 'cloned'].includes(c.framework.sourceType)) })),
      activeClientId: id,
      client,
      scan: scan ? summarise(scan) : null,
      caseCount: id ? Object.keys(new CaseStore(this.store.dir(id)).load().cases).length : 0,
      defaults: { locatorForgeUrl: vscode.workspace.getConfiguration('mobileAgent').get('defaultLocatorForgeUrl') },
    };
  }
}

Panel.prototype.handlers = {
  getState() { return this.state(); },

  createClient({ name }) {
    const c = this.store.create(name, { locatorForgeUrl: vscode.workspace.getConfiguration('mobileAgent').get('defaultLocatorForgeUrl') });
    this.context.globalState.update(ACTIVE_KEY, c.id);
    return this.state();
  },

  async selectClient({ id }) {
    await this.context.globalState.update(ACTIVE_KEY, id);
    // after the answer has reached the panel: the folder step may ask a question or (if the person agrees) restart
    // the extension host, and must never leave the client menu waiting (D54)
    setTimeout(() => this.showClientProject(id).catch(() => { /* opening the folder is a convenience only */ }), 300);
    return this.state();
  },

  /**
   * Remove the active client (MAA-028): its folder is MOVED to <agent home>/archive (restorable), its saved cloud keys
   * are deleted, its automation project is not touched. A person confirms first.
   */
  async archiveClient() {
    const id = this.activeId(); const c = id && this.store.get(id);
    if (!c) throw new Error('Create or choose a client first.');
    if ([...runManager.active.keys()].some((k) => k.startsWith(`${id}/`))) throw new Error('A run is going for this client. Stop it first.');
    const ok = await vscode.window.showWarningMessage(`Remove the client "${c.name}"? Its settings, test cases, locators and run history are moved to the archive folder (${path.join(this.store.home, 'archive')}) and can be restored by moving them back. Its saved cloud access keys are deleted.${c.framework ? ` The automation project ${c.framework.path} is not touched.` : ''}`, { modal: true }, 'Remove client');
    if (ok !== 'Remove client') return { cancelled: true };
    const dest = path.join(this.store.home, 'archive', `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(this.store.dir(id), dest);
    for (const pid of Object.keys(CLOUD.PROVIDERS)) { try { await this.context.secrets.delete(CLOUD.secretKey(id, pid)); } catch { /* none */ } }
    const rest = this.store.list();
    await this.context.globalState.update(ACTIVE_KEY, rest.length ? rest[0].id : undefined);
    return { name: c.name, archived: dest, state: this.state() };
  },

  updateClient({ client }) {
    const current = this.store.get(client.id);
    if (!current) throw new Error('This client no longer exists.');
    // only editable sections are taken from the UI; ids and history stay as stored
    const next = { ...current, name: client.name, projects: client.projects || [], environments: client.environments || [],
      locatorForge: { ...current.locatorForge, ...(client.locatorForge || {}) }, ai: { ...current.ai, ...(client.ai || {}), allowScreenshots: !!(current.ai && current.ai.allowScreenshots), screenshotConsent: (current.ai || {}).screenshotConsent || null } };
    this.store.save(next);
    this.fillAppIdInProject(next.id);
    return this.state();
  },

  async uploadFramework({ kind }) {
    const id = this.activeId();
    if (!id) throw new Error('Create or choose a client first.');
    const zip = kind === 'zip';
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: zip, canSelectFolders: !zip, canSelectMany: false,
      openLabel: zip ? 'Upload this ZIP' : 'Use this folder',
      title: zip ? 'Choose a ZIP file of your existing automation project' : 'Choose the folder of your existing automation project',
      filters: zip ? { 'ZIP archive': ['zip'] } : undefined,
    });
    if (!picked || !picked.length) return { cancelled: true, state: this.state() };
    const chosen = picked[0].fsPath;
    // an empty or wrong folder is not an automation project (MAA-011)
    if (!zip && !looksLikeProject(chosen)) throw new Error(`${chosen} has no Java or Maven/Gradle project (no pom.xml, build.gradle or .java files). Choose the project's top folder — the one with pom.xml and src — or create a standard framework instead.`);
    if (!(await this.confirmProjectChange(this.store.get(id), chosen))) return { cancelled: true, state: this.state() };
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Mobile Automation Agent', cancellable: false }, async (p) => {
      let root = chosen;
      if (zip) {
        p.report({ message: 'Unzipping...' });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        root = await extractZip(chosen, path.join(this.store.dir(id), 'framework', stamp));
        if (!looksLikeProject(root)) throw new Error('That ZIP file has no Java or Maven/Gradle project inside (no pom.xml, build.gradle or .java files).');
      }
      p.report({ message: 'Reading your automation project (nothing in it is changed)...' });
      return this.scanAndSave(id, { sourceType: zip ? 'zip' : 'folder', path: root, originalName: path.basename(chosen) });
    });
  },

  async rescan() {
    const id = this.activeId(); const c = id && this.store.get(id);
    if (!c || !c.framework) throw new Error('No framework uploaded yet for this client.');
    if (!fs.existsSync(c.framework.path)) throw new Error(`The framework folder is no longer there: ${c.framework.path}. Please upload it again.`);
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Re-reading your automation project...' },
      async () => this.scanAndSave(id, c.framework));   // VS Code needs a promise here ("s.then is not a function")
  },

  async openFile({ which }) {
    const id = this.activeId();
    if (which === 'home') { fs.mkdirSync(this.store.home, { recursive: true }); return vscode.env.openExternal(vscode.Uri.file(this.store.home)); }
    if (which === 'frameworkFolder') {
      const c = id && this.store.get(id);
      if (!c || !c.framework || !c.framework.path) throw new Error('No framework folder for this client yet.');   // MAA-015
      if (!fs.existsSync(c.framework.path)) throw new Error(`The project folder ${c.framework.path} is no longer there. Upload it again or choose its new place.`);
      return vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(c.framework.path));
    }
    if (!id) throw new Error('Create or choose a client first.');
    const file = path.join(this.store.dir(id), which === 'profile' ? 'framework-profile.json' : 'framework-scan.json');
    const doc = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
    return true;
  },

  async copilotStatus() {
    this.copilot.setLimits(aiLimits());
    const models = await this.copilot.models();
    const preferred = this.context.globalState.get('mobileAgent.model') || null;
    // what the agent will really use (D55): text = preferred or automatic; pictures = a model known to see pictures
    const text = models.length ? (await this.copilot.pick()) : null;
    const pic = this.copilot._ranked(models, this.copilot.preferredId()).find((m) => m.vision === true);
    return { status: await this.copilot.status(), models, preferred, usage: this.copilot.usage(),
      inUse: models.length ? { text: text && (text.name || text.id), pictures: pic ? pic.name || pic.id : null } : null };
  },

  /** Open VS Code's settings at the given search (e.g. the Copilot limits). */
  async openSettings({ query }) {
    try { await vscode.commands.executeCommand('workbench.action.openSettings', String(query || 'mobileAgent')); return true; } catch { throw new Error(`Open your editor's settings and search for "${query}".`); }
  },

  async copilotClearCache() { await this.copilot.clearCache(); return true; },

  async setModel({ modelId }) { await this.context.globalState.update('mobileAgent.model', modelId); return true; },

  async copilotTest({ modelId }) {
    const r = await this.copilot.complete('Reply with exactly this sentence: Copilot is connected to Mobile Automation Agent.',
      { modelId, exact: !!modelId, cache: false, justification: 'Testing the connection between Mobile Automation Agent and your GitHub Copilot.' });
    return r;
  },

  async copilotProbe({ modelId }) { return this.copilot.probeVision(modelId); },

  async checkLocatorForge({ url }) {
    const r = await checkLocatorForge(url);
    // remembered per client, so "Getting started" does not ask again after every restart (MAA-024)
    const id = this.activeId(); const c = id && this.store.get(id);
    if (c) { c.locatorForge = { ...(c.locatorForge || {}), lastCheck: { ok: !!r.ok, at: new Date().toISOString() } }; try { this.store.save(c); } catch { /* not critical */ } }
    return r;
  },

  // ---------------------------------------------------------------- test-case import (C10–C12)
  async importPick() {
    const id = this.activeId(); if (!id) throw new Error('Create or choose a client first.');
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Import this file', title: 'Choose your test-case file',
      filters: { 'Test-case files': ['xlsx', 'xlsm', 'ods', 'csv', 'tsv', 'txt'] } });
    if (!picked || !picked.length) return { cancelled: true };
    const filePath = picked[0].fsPath;
    const parsed = readSpreadsheet(filePath);
    if (!parsed.sheets.length) throw new Error('This file has no visible sheets with data.');
    // pick the first sheet that looks like test cases
    let sheetIndex = parsed.sheets.findIndex((s) => { const h = TC.detectHeaderRow(s.rows); return h >= 0 && TC.autoMap(s.rows[h] || []).some((m) => m.field === 'steps'); });
    if (sheetIndex < 0) sheetIndex = 0;
    this.pending = { clientId: id, filePath, parsed, sheetIndex };
    this.resetSheet();
    return this.preview();
  },

  importConfigure({ sheetIndex, headerRow, mapping }) {
    const p = this.pending; if (!p) throw new Error('Please choose a file first.');
    if (sheetIndex !== undefined && sheetIndex !== p.sheetIndex) { p.sheetIndex = sheetIndex; this.resetSheet(); }
    if (headerRow !== undefined && headerRow - 1 !== p.headerRow) {
      p.headerRow = Math.max(0, Math.min(headerRow - 1, p.parsed.sheets[p.sheetIndex].rows.length - 1));
      p.mapping = TC.autoMap(p.parsed.sheets[p.sheetIndex].rows[p.headerRow] || []);
    }
    if (mapping) {
      // one column per field: the newly chosen column wins
      for (const { col, field } of mapping) {
        if (field) p.mapping.forEach((m) => { if (m.field === field && m.col !== col) { m.field = ''; m.confidence = 0; } });
        const m = p.mapping.find((x) => x.col === col); if (m) { m.field = field; m.confidence = field ? 1 : 0; m.byUser = true; }
      }
    }
    return this.preview();
  },

  async importSuggest() {
    const p = this.pending; if (!p) throw new Error('Please choose a file first.');
    const headers = p.mapping.map((m) => m.header);
    const r = await this.copilot.complete(TC.mappingPrompt(headers), { feature: 'import', justification: 'Suggesting which column of your test-case file holds which information (only the column names are sent).' });
    const sugg = TC.parseMappingAnswer(r.text, headers.length);
    let applied = 0; const used = new Set(p.mapping.filter((m) => m.field).map((m) => m.field));
    for (const [col, field] of Object.entries(sugg)) {
      const m = p.mapping[Number(col)];
      if (m && !m.field && !used.has(field)) { m.field = field; m.confidence = 0.5; m.byAi = true; used.add(field); applied++; }
    }
    return { ...this.preview(), aiApplied: applied };
  },

  importCancel() { this.pending = null; return true; },

  importCommit({ onClash } = {}) {
    const p = this.pending; if (!p) throw new Error('Please choose a file first.');
    const b = this.buildPending();
    if (!b.cases.length) {
      const idCol = p.mapping.find((m) => m.field === 'id');
      throw new Error(idCol ? `No test cases were found. The "${idCol.header}" column is chosen as the test case ID: rows without an ID there are skipped (see the warnings), or choose another column.` : 'No test cases were found with the current column choices.');
    }
    if (!p.mapping.some((m) => m.field === 'steps')) throw new Error('Please choose which column contains the test steps.');
    const cs = new CaseStore(this.store.dir(p.clientId));
    const sheet = p.parsed.sheets[p.sheetIndex].name;
    // the same IDs already came from another file or sheet: ask before replacing anything (MAA-003)
    const clashes = cs.clashes(b.cases, { originalName: path.basename(p.filePath), sheet });
    if (clashes.length && !['keep-both', 'replace'].includes(onClash)) return { needsChoice: true, clashes: clashes.slice(0, 50), total: clashes.length, sheet };
    if (clashes.length && onClash === 'keep-both') {
      // kept apart: the new cases' keys get the sheet name in front; the ID shown stays as in the file
      const tag = String(sheet || path.basename(p.filePath, path.extname(p.filePath))).replace(/[^\w-]+/g, '_').slice(0, 30);
      const clashing = new Set(clashes.map((x) => x.key));
      b.cases.forEach((c) => { if (clashing.has(c.key)) c.key = `${tag}::${c.key}`; });
    }
    const storedCopy = cs.keepSource(p.filePath);
    const diff = cs.commit(b.cases, { originalName: path.basename(p.filePath), sheet, storedCopy });
    const c = this.store.get(p.clientId);
    let alreadyAutomated = 0;
    if (c && c.framework && fs.existsSync(c.framework.path)) {
      const db = cs.load(); const found = findIdsInProject(c.framework.path, Object.values(db.cases).map((x) => x.id));
      cs.markExistingAutomation(found); alreadyAutomated = Object.keys(found).length;
    }
    this.pending = null;
    return { diff: { added: diff.added.length, changed: diff.changed.length, unchanged: diff.unchanged.length, missing: diff.missing.length }, alreadyAutomated, frameworkChecked: !!(c && c.framework) };
  },

  casesList() {
    const id = this.activeId(); if (!id) return { cases: [], suites: [], imports: [], statuses: STATUSES };
    const db = new CaseStore(this.store.dir(id)).load();
    const results = new RunStore(this.store.dir(id)).caseResults();
    // where each case's generated script is, read from the project itself (C61)
    const fwPath = ((this.store.get(id) || {}).framework || {}).path;
    const map = new RunStore(this.store.dir(id)).readMap();
    const index = SCRIPTS.createIndex(fwPath && fs.existsSync(fwPath) ? fwPath : null);
    const cases = Object.values(db.cases).map((c) => ({
      script: SCRIPTS.scriptFor(index, map[c.key], c.id),
      existingAt: c.existingAutomation && c.existingAutomation[0] ? { file: c.existingAutomation[0].file, line: c.existingAutomation[0].line } : null,
      lastResult: results[c.key] ? results[c.key][0] : null,
      key: c.key, id: c.id, title: c.fields.title || c.fields.description || '', module: c.fields.module || '', subModule: c.fields.subModule || '',
      priority: c.fields.priority || '', type: c.fields.type || c.fields.polarity || '', platform: c.fields.platform || '',
      steps: c.steps.length, hasExpected: !!c.fields.expected, data: c.data ? { mobile: !!c.data.mobile_number, pin: !!c.data.pin, amount: !!c.data.amount } : null, edited: !!c.edited, status: c.status, statusNote: c.statusNote || '', missingInSource: !!c.missingInSource,
      existing: c.existingAutomation ? c.existingAutomation.length : 0, source: c.source && (c.source.rows || [])[0] ? `${c.source.originalName} › ${c.source.sheet} › row ${c.source.rows[0]}` : `${(c.source || {}).originalName || 'Made in the agent'}${(c.source || {}).sheet && c.source.sheet !== c.source.originalName ? ` › ${c.source.sheet}` : ''}`,
      suites: Object.values(db.suites).filter((s) => s.keys.includes(c.key)).map((s) => s.name),
    }));
    for (const c of cases) c.categories = CATS.categoriesOf(c);   // D63
    return { cases, categories: CATS.categoryList(cases), aiDirect: !vscode.__standalone && !!vscode.lm, suites: Object.values(db.suites).map((s) => ({ name: s.name, count: s.keys.length })), imports: db.imports.slice(0, 10), statuses: STATUSES };
  },

  /** Open the generated script of a test case (or its test in the team's existing automation) at the method. */
  async aiGenerate({ ids }) {
    const id = this.activeId(); if (!id) throw new Error('Choose a client first.');
    return this.runAiGenerate(id, ids);
  },

  async openCaseScript({ key, which }) {
    const id = this.activeId(); if (!id) throw new Error('Choose a client first.');
    const fw = ((this.store.get(id) || {}).framework || {}).path;
    if (!fw || !fs.existsSync(fw)) throw new Error('This client has no automation project on this computer.');
    const root = path.resolve(fw);
    let file; let line;
    if (which === 'existing') {
      const c = new CaseStore(this.store.dir(id)).load().cases[key];
      const h = c && c.existingAutomation && c.existingAutomation[0];
      if (!h) throw new Error('This test case was not found in the existing automation.');
      file = path.resolve(root, h.file); line = h.line;
    } else {
      const c = new CaseStore(this.store.dir(id)).load().cases[key];
      const entry = { ...(new RunStore(this.store.dir(id)).readMap()[key] || {}), id: c && c.id };
      const hit = SCRIPTS.createIndex(root).locate(entry);
      if (!hit) throw new Error(entry.method ? `The script for ${key} (${String(entry.testClass).split('.').pop()}.${entry.method}) is no longer in the project. Generate it again.` : `No script has been generated for ${key} yet. Generate it on Generate scripts.`);
      file = hit.file; line = hit.line;
    }
    if (!(file === root || file.startsWith(root + path.sep)) || !fs.existsSync(file)) throw new Error('File not found in the project.');
    const pos = new vscode.Position(Math.max(0, (line || 1) - 1), 0);
    const doc = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(doc, { preview: false, selection: new vscode.Range(pos, pos) });
    return { file: path.relative(root, file).split(path.sep).join('/'), line };
  },

  caseDetail({ key }) {
    const db = new CaseStore(this.caseDir()).load();
    const c = db.cases[key]; if (!c) throw new Error('Test case not found.');
    const fwPath = ((this.store.get(this.activeId()) || {}).framework || {}).path;
    const entry = new RunStore(this.caseDir()).readMap()[key];
    const script = SCRIPTS.scriptFor(SCRIPTS.createIndex(fwPath && fs.existsSync(fwPath) ? fwPath : null), entry, c.id);
    return { ...c, script, labels: Object.fromEntries(TC.FIELDS.map((f) => [f.key, f.label])), editable: CS_EDITABLE };
  },

  /** 0.10.26: the case's own Mobile number / PIN / Amount, for one case or every selected case. A plain PIN is accepted. */
  caseSetData({ keys, values }) {
    const ks = (Array.isArray(keys) ? keys : []).filter(Boolean); if (!ks.length) throw new Error('Choose at least one test case.');
    const v = values || {};
    if (v.mobile_number && !/^\+?[\d\s-]{4,20}$/.test(String(v.mobile_number).trim()) && !/^env:[A-Za-z_]\w*$/.test(String(v.mobile_number).trim())) throw new Error('The mobile number can only have digits (and a leading +).');
    if (v.amount && !/^-?\d[\d,]*(\.\d+)?$/.test(String(v.amount).trim())) throw new Error('The amount must be a number, e.g. 100 or 25.50.');
    if (v.pin && /\s/.test(String(v.pin).trim())) throw new Error('The PIN cannot contain spaces.');
    return { changed: new CaseStore(this.caseDir()).setData(ks, v) };
  },

  /** 0.10.26: change an imported test case. The file's version stays in the history. */
  caseEdit({ key, fields }) {
    const r = new CaseStore(this.caseDir()).editCase(key, fields);
    return { changed: r.changed, detail: Panel.prototype.handlers.caseDetail.call(this, { key }) };
  },

  /** 0.10.26: every value of the project's test data file(s), to see and edit in one place. */
  dataFilesGet({ file } = {}) {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) return { files: [], file: null, entries: [], noProject: true };
    const st = this.styleFor(ctx.id);
    const files = DF.findDataFiles(fw.path, st && st.testData ? st.testData.file : null);
    const cur = file && files.includes(file) ? file : files[0] || null;
    return { files, file: cur, entries: cur ? DF.readDataFile(path.join(fw.path, ...cur.split('/'))) : [], project: path.basename(fw.path) };
  },

  dataFileSave({ file, set, remove }) {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project on this computer.');
    const root = path.resolve(fw.path); const abs = path.resolve(root, ...String(file || '').split('/'));
    if (!/\.properties$/i.test(abs) || !abs.startsWith(root + path.sep)) throw new Error('Only a .properties file inside the project can be edited here.');
    const bad = Object.keys(set || {}).filter((k) => !/^[A-Za-z0-9_.\-]+$/.test(k.trim()));
    if (bad.length) throw new Error(`Not saved: "${bad[0]}" is not a usable name (letters, digits, dot, dash and underscore).`);
    const r = DF.writeDataFile(abs, { set: set || {}, remove: Array.isArray(remove) ? remove : [] });
    return { ...r, ...Panel.prototype.handlers.dataFilesGet.call(this, { file }) };
  },

  caseRevertEdit({ key }) {
    new CaseStore(this.caseDir()).revertEdit(key);
    return Panel.prototype.handlers.caseDetail.call(this, { key });
  },

  casesSetStatus({ keys, status, note }) { return new CaseStore(this.caseDir()).setStatus(keys, status, note); },
  suiteAdd({ name, keys }) { return new CaseStore(this.caseDir()).addToSuite(name, keys); },
  suiteRemove({ name, keys }) { return new CaseStore(this.caseDir()).removeFromSuite(name, keys); },
  suiteDelete({ name }) { new CaseStore(this.caseDir()).deleteSuite(name); return true; },

  // ---------------------------------------------------------------- computer setup (C17)
  async doctor() { this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }); return this.lastDoctor; },

  async toolAction({ action }) {
    const toolsDir = this.toolsDir();
    if (action === 'downloadMaven' || action === 'downloadPlatformTools') {
      const label = action === 'downloadMaven' ? 'Apache Maven' : 'Android platform-tools (adb)';
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Downloading ${label}…` }, async (p) => {
        let last = 0;
        const onProgress = (n) => { if (n > last) { p.report({ increment: n - last, message: `${n}% — checking the official fingerprint after download` }); last = n; } };
        await (action === 'downloadMaven' ? tools.downloadMaven(toolsDir, { onProgress }) : tools.downloadPlatformTools(toolsDir, { onProgress }));
      });
      return this.handlers.doctor.call(this);
    }
    if (action === 'startEmulator') {
      // start the first emulator again with the same options it was last started with (keeps e.g. -writable-system)
      const d = this.lastDoctor || await doctor.diagnose({ toolsDir });
      const dev = d.checks.find((c) => c.key === 'device');
      const avd = (dev.avdInfo || [])[0]; if (!avd) throw new Error('No emulator is set up on this computer. Create one in Android Studio (Device Manager).');
      const base = SPEED.fastEmulatorArgs(avd.launch ? avd.launch.args.filter((a) => a !== '-no-window') : ['-avd', avd.name, '-no-boot-anim']);   // 0.10.16: quick boot
      const args = doctor.withDnsServer(base, await doctor.hostDnsServer());   // company VPN/DNS: give the emulator the working DNS server
      const term = vscode.window.createTerminal({ name: `Emulator ${avd.name}` });
      term.show();
      term.sendText(`${process.platform === 'win32' ? '& ' : ''}"${dev.emulator}" ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
      return { terminal: `Emulator ${avd.name}` };
    }
    const commands = {
      installAppium: { name: 'Install Appium', text: 'npm install -g appium' },
      installUia2: { name: 'Install Android driver', text: 'appium driver install uiautomator2' },
      startAppium: { name: 'Appium server', text: 'appium' },
    }[action];
    if (!commands) throw new Error(`Unknown action ${action}`);
    const env = {};
    const sdk = doctor.sdkRoot();
    if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) env.ANDROID_HOME = sdk || toolsDir;   // toolsDir contains platform-tools/
    const term = vscode.window.createTerminal({ name: commands.name, env });
    term.show(); term.sendText(commands.text);
    return { terminal: commands.name };
  },

  // ---------------------------------------------------------------- standard framework (C25)
  async createFramework({ clientId } = {}) {
    const id = this.activeId(); const c = id && this.store.get(id);
    if (!c) throw new Error('Create or choose a client first.');
    sameClient(this, clientId, c);
    const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, openLabel: `Create ${c.name}'s project here`,
      title: `Choose where to create ${c.name}'s automation project (a new folder ${packageSegment(c.id)}-mobile-automation will be made inside)` });
    if (!picked || !picked.length) return { cancelled: true };
    const target = path.join(picked[0].fsPath, `${packageSegment(c.id)}-mobile-automation`);
    if (fs.existsSync(target)) throw new Error(`A folder called ${path.basename(target)} already exists there. Choose another place, or remove that folder first.`);
    if (!(await this.confirmProjectChange(c, target))) return { cancelled: true };
    const d = this.lastDoctor || await doctor.diagnose({ toolsDir: this.toolsDir() });
    const javaMajor = Number((/Java (\d+)/.exec((d.checks.find((x) => x.key === 'java') || {}).found || '') || [])[1]) || 17;
    const app = ((c.projects || [])[0] || {}).apps ? (c.projects[0].apps[0] || {}) : {};
    const result = generateStandardFramework({ clientName: c.name, clientId: c.id, javaVersion: javaMajor, app, environments: c.environments });
    writeFramework(target, result, { runtimeJar: this.runtimeJar() });
    let compile = { ran: false };
    const mvn = d.paths.maven;
    if (mvn) {
      compile = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking that the new project compiles (first time downloads libraries, can take a few minutes)…' },
        async () => { const m = await this.mavenFor(target, { clientId: c.id }); const r = await doctor.run(mvn, ['-B', '-q', 'test-compile'], { cwd: m.cwd, timeout: 900000, env: m.env }); return { ran: true, ok: r.ok, output: r.ok ? '' : r.out.slice(-4000) }; });
    }
    const scan = this.scanAndSave(id, { sourceType: 'generated', path: target, originalName: path.basename(target) });
    return { target, basePackage: result.basePackage, files: result.files.length, javaVersion: result.javaVersion, compile, missingApp: !app.androidPackage && !app.iosBundleId, state: scan.state };
  },

  /**
   * New project for this client as a copy of ANOTHER client's framework (C44): same base classes and structure, the
   * other client's screens/tests left out, this client's login (OTP only on the OTP screen), secrets as env:, healing.
   * Generated tests then follow the other framework's learned style.
   */
  async createFrameworkFrom({ sourceId, dir, clientId }) {
    const id = this.activeId(); const c = id && this.store.get(id);
    if (!c) throw new Error('Create or choose a client first.');
    sameClient(this, clientId, c);
    const sc = this.store.get(sourceId);
    // the real reason first (MAA-022)
    if (sourceId === id) throw new Error(`A client cannot copy its own framework. Choose another client whose framework ${c.name} should follow.`);
    if (!sc || !sc.framework) throw new Error('Choose a client whose framework the agent has already read.');
    if (['generated', 'cloned'].includes(sc.framework.sourceType)) throw new Error(`${sc.name}'s project was created by the agent, so there is no team framework to copy. Use "Create a standard framework" instead, or copy the framework ${sc.name}'s project was made from.`);
    if (!fs.existsSync(sc.framework.path)) throw new Error(`${sc.name}'s project folder ${sc.framework.path} is no longer there. Open ${sc.name} and upload it again first.`);
    const srcStyle = this.store.readJson(sourceId, 'style.json');
    if (!srcStyle) throw new Error(`The agent has not learned ${sc.name}'s framework style yet. Open that client's "Automation framework" page and press "Read again".`);
    let target = dir;
    if (!target) {
      const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, openLabel: 'Create it here', title: `Choose where to create ${c.name}'s project (a new folder will be made inside)` });
      if (!picked || !picked.length) return { cancelled: true };
      target = path.join(picked[0].fsPath, `${packageSegment(c.id)}-mobile-automation`);
    }
    if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`The folder ${target} is not empty. Choose another place, or move that folder first.`);
    if (!(await this.confirmProjectChange(c, target))) return { cancelled: true };
    const fwDirs = (() => { try { return fs.readdirSync(path.join(sc.framework.path, 'src', 'test', 'java', 'framework')).filter((n) => /Framework$/.test(n) && fs.existsSync(path.join(sc.framework.path, 'src', 'test', 'java', 'framework', n, 'common'))); } catch { return []; } })();
    if (!fwDirs.length) {
      // 0.10.4: any other layout is copied as it is (base classes, utilities, settings; the other client's tests left out)
      const result = copyFrameworkAsIs({ sourceRoot: sc.framework.path, from: { name: sc.name }, to: { name: c.name || c.id } });
      writeClone(target, result);
      const compile = await this.compileCheck(c, target);
      const scan = this.scanAndSave(id, { sourceType: 'folder', clonedFrom: sourceId, copiedAsIs: true, path: target, originalName: path.basename(target) });
      return { target, from: sc.name, asIs: true, files: result.files.length, report: result.report, compile, state: scan.state };
    }
    const fromName = fwDirs[0].replace(/Framework$/, '');
    const fromEnv = ((srcStyle.packages.tests || '').split('.')[1] || fromName).toLowerCase();
    const toName = classSegment(c.name || c.id);   // valid Java: "123 Pay" -> C123Pay (MAA-002)
    const m = { from: { name: fromName, env: fromEnv }, to: { name: toName, env: packageSegment(c.id) } };
    const ctx = this.genCtx(); const db = ctx.repo.load();
    const resolve = (p2, sc2) => ctx.repo.match(p2, { screen: sc2, db });
    const login = CG.findLoginElements(resolve, db);
    const homeHit = ['Send Money', 'Home', 'Hamburger Menu'].map((p2) => (resolve(p2, 'Home') || [])[0]).find((x) => x && x.score >= 0.8);
    login.home = homeHit ? db.elements[homeHit.key] : null;
    const app = ((c.projects || [])[0] || {}).apps ? (c.projects[0].apps[0] || {}) : {};
    const cloud = c.cloud || {};
    const lg = ctx.answers.client.login || {};
    const result = cloneFramework({ sourceRoot: sc.framework.path, ...m, product: 'consumer', login, loginData: { msisdn: lg.user || '', pin: lg.secret || '' }, otp: c.otp || null,
      app: { package: app.androidPackage, activity: app.androidActivity, appId: ((cloud.apps || {}).android || {}).appId, deviceName: (cloud.device || {}).name, deviceVersion: (cloud.device || {}).version } });
    writeClone(target, result);
    if (fs.existsSync(this.runtimeJar())) installRuntime(target, this.runtimeJar());
    // tests follow the source framework's learned style, with this client's packages and login
    const inherit = { m, login: 'Consumerlogin(TestData.getProperty("login.msisdn"), TestData.getProperty("login.pin"));' };
    const compile = await this.compileCheck(c, target);
    const scan = this.scanAndSave(id, { sourceType: 'cloned', clonedFrom: sourceId, inherit, path: target, originalName: path.basename(target) });
    return { target, from: sc.name, files: result.files.length, report: result.report, compile, state: scan.state };
  },

  /**
   * Opt-in (a person confirms): add self-healing to THIS existing framework's tap/type helpers, mask PINs/OTPs in its
   * logs and allow env: values in its settings. Every changed file keeps a .agent-backup copy.
   */
  /** Which rules files (framework spec, Copilot agent instructions) Copilot gets for this client. */
  frameworkRulesInfo() {
    const ctx = this.genCtx();
    return { files: this.frameworkRulesFiles(ctx).map((x) => ({ file: x.file, chosen: x.chosen, name: path.basename(x.file) })) };
  },

  /** Choose the rules files for this client (e.g. an updated spec kept outside the project); empty choice = automatic. */
  async frameworkChooseRules({ reset } = {}) {
    const ctx = this.genCtx(); const c = this.store.get(ctx.id);
    if (!c.framework) throw new Error('Upload or create this client\'s framework first.');
    if (reset) { delete c.framework.rulesFiles; this.store.save(c); return Panel.prototype.handlers.frameworkRulesInfo.call(this); }
    const picked = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Use these rules files', title: 'Choose the framework spec and Copilot agent instructions (.md) for this client', filters: { Markdown: ['md'] } });
    if (!picked || !picked.length) return { cancelled: true };
    c.framework.rulesFiles = picked.map((u) => u.fsPath).slice(0, 4);
    this.store.save(c);
    return Panel.prototype.handlers.frameworkRulesInfo.call(this);
  },

  async frameworkAddHealing() {
    const id = this.activeId(); const c = id && this.store.get(id);
    if (!c || !c.framework || !fs.existsSync(c.framework.path)) throw new Error("Upload or create this client's framework first.");
    if (c.framework.sourceType === 'generated') throw new Error('Projects created by the agent already have self-healing.');
    const ok = await vscode.window.showWarningMessage(`Add self-healing to ${c.name}'s framework? This CHANGES files in ${c.framework.path}: the tap and type helpers (clickOnElement / setText) ask the agent's healer before giving up on an element, PINs and one-time codes are no longer written to the logs, and settings may hold env:NAME instead of a secret. A copy of every changed file is kept as <file>.agent-backup.`, { modal: true }, 'Add self-healing');
    if (ok !== 'Add self-healing') return { cancelled: true };
    const reviewId = this.reviewSnapshot('healing', 'Self-healing added to the framework');
    const r = addHealing(c.framework.path); r.reviewId = reviewId;
    if (r.patched.length && fs.existsSync(this.runtimeJar())) installRuntime(c.framework.path, this.runtimeJar());
    this.scanAndSave(id, c.framework);
    return r;
  },

  // ---------------------------------------------------------------- Framework Doctor
  /** Where the Doctor looks: the folder a person picked, else the client's project. */
  fdTarget() {
    const c = this.store.get(this.activeId());
    const own = c && c.framework && c.framework.path && fs.existsSync(c.framework.path) ? c.framework.path : null;
    const root = this.fdFolder && fs.existsSync(this.fdFolder) ? this.fdFolder : own;
    return { root, own: !!root && root === own, name: root ? path.basename(root) : null, client: c ? c.name : null, history: history(this.store.home).slice(0, 20) };
  },
  async fdChooseFolder({ reset } = {}) {
    if (reset) { this.fdFolder = null; return Panel.prototype.handlers.fdTarget.call(this); }
    const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Check this project', title: 'Choose the automation project to check (nothing in it is changed)' });
    if (picked && picked[0]) {
      const p = picked[0].fsPath;
      if (!looksLikeProject(p)) throw new Error('That folder has no Java project inside (no pom.xml, build.gradle or .java files).');
      this.fdFolder = p;
    }
    return Panel.prototype.handlers.fdTarget.call(this);
  },
  fdScan() {
    const t = Panel.prototype.handlers.fdTarget.call(this);
    if (!t.root) throw new Error('Choose a project folder, or upload this client\'s automation project first.');
    const r = scanDoctor(t.root); this.fdPlan = null;
    return { target: t, ...r };
  },
  async fdOpen({ file, line }) {
    const t = Panel.prototype.handlers.fdTarget.call(this); if (!t.root) throw new Error('Choose a project first.');
    const root = path.resolve(t.root); const f = path.resolve(root, String(file));
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) throw new Error('File not found in the project.');
    const pos = new vscode.Position(Math.max(0, (line || 1) - 1), 0);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(f), { preview: false, selection: new vscode.Range(pos, pos) });
    return true;
  },
  /** Prove a fix on a private copy. The project itself is not touched. */
  async fdProve({ ids }) {
    const t = Panel.prototype.handlers.fdTarget.call(this); if (!t.root) throw new Error('Choose a project first.');
    const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
    const mvn = d.paths.maven; const java = d.paths.java;
    if (!mvn || !java) throw new Error('Java and Maven are needed to prove a fix. Open Computer setup to get them.');
    const env = (await this.mavenFor(t.root)).env; const exe = process.platform === 'win32' ? '.exe' : '';
    const javap = [env.JAVA_HOME && path.join(env.JAVA_HOME, 'bin', `javap${exe}`), path.join(path.dirname(java), `javap${exe}`)].find((f) => f && fs.existsSync(f));
    if (!javap) throw new Error('This Java has no "javap" tool (a JDK is needed, not only a JRE).');
    const compile = async (dir) => {
      let r = await doctor.run(mvn, ['-o', '-B', '-q', 'test-compile'], { cwd: dir, timeout: 900000, env });   // offline first: quick, no network
      if (!r.ok && /offline/i.test(`${r.out}${r.err || ''}`)) r = await doctor.run(mvn, ['-B', '-q', 'test-compile'], { cwd: dir, timeout: 900000, env });
      return { ok: r.ok, output: `${r.out || ''}${r.err || ''}` };
    };
    const plan = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Framework Doctor: proving the fix on a private copy' },
      async (p) => proveFix({ root: t.root, ids, compile, javap, step: (m) => { p.report({ message: m }); this.post({ type: 'fdStep', text: m }); } }));
    this.fdPlan = plan;
    return { ...plan, files: plan.files.map((f) => ({ rel: f.rel, diff: f.diff })) };
  },
  async fdApply() {
    const plan = this.fdPlan; if (!plan) throw new Error('Prove the fix first.');
    const ok = await vscode.window.showWarningMessage(`Apply the proved fix to ${path.basename(plan.root)}? This CHANGES ${plan.files.length} files in ${plan.root}. A backup is made first, and you can undo it.`, { modal: true }, 'Apply the fix');
    if (ok !== 'Apply the fix') return { cancelled: true };
    const backup = path.join(this.store.home, 'doctor-backups', new Date().toISOString().replace(/[:.]/g, '-'));
    const reviewId = this.reviewSnapshot('doctor', 'Framework Doctor fix');
    const r = { ...applyPlan(plan, backup), reviewId, historyId: path.basename(backup) }; this.fdPlan = null;
    fdRescan(this, plan.root);
    return r;
  },
  async fdUndo({ id }) {
    const h = history(this.store.home).find((x) => x.id === id); if (!h) throw new Error('That fix is not in the history.');
    const ok = await vscode.window.showWarningMessage(`Undo this fix in ${h.name}? ${h.files.length} files in ${h.root} go back to how they were. If any of them changed since, nothing is undone.`, { modal: true }, 'Undo the fix');
    if (ok !== 'Undo the fix') return { cancelled: true };
    const r = undoFix(this.store.home, id); this.fdPlan = null;
    fdRescan(this, r.root);
    return r;
  },

  async openFolderInVsCode({ which }) {
    const c = this.store.get(this.activeId());
    const p = which === 'framework' && c && c.framework ? c.framework.path : null;
    if (!p) throw new Error('No framework folder for this client yet.');
    return vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(p), { forceNewWindow: true });
  },
};

/** A client that already has a project: ask before switching it to another one (MAA-004). True = go ahead. */
Panel.prototype.confirmProjectChange = async function confirmProjectChange(c, newPath) {
  if (!c || !c.framework || !c.framework.path || path.resolve(c.framework.path) === path.resolve(newPath)) return true;
  const ok = await vscode.window.showWarningMessage(`${c.name} already has an automation project:
${c.framework.path}

Use ${newPath} instead? The tests generated so far and the run history stay with the old project; nothing is moved or deleted.`, { modal: true }, 'Use the new project');
  return ok === 'Use the new project';
};
/** True when a folder holds a Java project: a build file at the top, or .java files somewhere below (MAA-011). */
/** D66: copy the run's healing records (+ their screens) and failure dumps into the run folder. */
function keepEvidence(root, runDir, since) {
  const out = { healing: [], dumps: [] };
  for (const [from, kind] of [[path.join(root, 'target', 'healing'), 'healing'], [path.join(root, 'target', 'failure-dumps'), 'dumps']]) {
    let names = []; try { names = fs.readdirSync(from); } catch { continue; }
    for (const n of names) {
      const f = path.join(from, n);
      try { if (fs.statSync(f).mtimeMs < since - 2000 || !/\.(json|xml|png)$/i.test(n)) continue; } catch { continue; }
      const to = path.join(runDir, kind, n); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(f, to);
      if (!/\.png$/i.test(n)) out[kind].push(n);
    }
  }
  return out;
}

function looksLikeProject(root) {
  try {
    if (['pom.xml', 'build.gradle', 'build.gradle.kts'].some((f) => fs.existsSync(path.join(root, f)))) return true;
    let seen = 0; const stack = [root];
    while (stack.length && seen < 5000) {
      const d = stack.pop();
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        seen++;
        if (e.isDirectory()) { if (!/^(\.git|node_modules|target|build)$/.test(e.name)) stack.push(path.join(d, e.name)); } else if (/\.java$/.test(e.name)) return true;
      }
    }
  } catch { /* unreadable */ }
  return false;
}
/** The active client's case folder; a plain message when no client is chosen (MAA-017). */
/**
 * An agent-created project whose settings files were written before the app id was known has an empty
 * android.appPackage / ios.bundleId, and fails when run straight from the IDE. Once the id is known (saved in
 * Clients & apps, or read from an installed .apk) fill the empty lines in; values a person typed are never changed.
 */
Panel.prototype.fillAppIdInProject = function fillAppIdInProject(clientId) {
  try {
    const c = this.store.get(clientId); const fw = (c && c.framework) || {};
    const profile = this.store.readJson(clientId, 'framework-profile.json') || {};
    if (!fw.path || profile.source !== 'generated') return [];
    const app = ((c.projects || [])[0] || {}).apps ? (c.projects[0].apps[0] || {}) : {};
    const want = { 'android.appPackage': app.androidPackage, 'android.appActivity': app.androidActivity, 'ios.bundleId': app.iosBundleId };
    const dir = path.join(fw.path, 'src', 'test', 'resources', 'config'); const changed = [];
    for (const file of (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((x) => /\.properties$/.test(x))) {
      const p = path.join(dir, file); const before = fs.readFileSync(p, 'utf8');
      const after = before.split(/(\r?\n)/).map((line) => {
        const m = /^(\s*)([\w.]+)(\s*=)[ \t]*$/.exec(line);
        const v = m && want[m[2]];
        return v && /^[\w.$]+$/.test(String(v)) ? m[1] + m[2] + m[3] + v : line;
      }).join('');
      if (after !== before) { fs.writeFileSync(p, after); changed.push(file); }
    }
    return changed;
  } catch { return []; }
};

/** D82: write the run's own HTML report into the run's folder. */
Panel.prototype.makeRunReport = function makeRunReport(ctx, rs, r, root) {
  const db = ctx.cases.load(); const caseIds = {};
  for (const t of r.tests || []) if (t.caseKey && db.cases[t.caseKey]) caseIds[t.caseKey] = db.cases[t.caseKey].id;
  const shots = root ? REPORT.loadShots(root, (r.artifacts || {}).screenshots) : [];
  REPORT.writeRunReport(rs.runDir(r.id), r, { clientName: (ctx.client && ctx.client.name) || '', shots, caseIds });
  r.report = 'report.html';
};

Panel.prototype.caseDir = function caseDir() {
  const id = this.activeId(); if (!id) throw new Error('Create or choose a client first.');
  return this.store.dir(id);
};
/** The project's self-healing records folder; plain messages when there is no project (MAA-016). */
Panel.prototype.healingDir = function healingDir() {
  const ctx = this.genCtx(); const fw = ctx.client.framework;
  if (!fw || !fw.path) throw new Error('This client has no automation project yet, so there are no self-healing records.');
  return path.join(fw.path, 'target', 'healing');
};
Panel.prototype.toolsDir = function toolsDir() { return path.join(this.store.home, 'tools'); };
/**
 * One cloud-phone session shared by the explorer and the flow recorder: start the phone, (optionally) record the
 * Login screen's links, log in with the client's login and OTP link, run `work`, then log out (recording the logout
 * question) and close the session. Returns the recorded screens and keeps them as the open recording.
 */
/**
 * 0.10.5: before a run on this computer, make sure there is something to watch: Appium running, an emulator or phone
 * connected (the emulator is started in its own window when none is), and the emulator window in front.
 */
Panel.prototype.prepareLocalDevice = async function prepareLocalDevice(udid, { appPackage } = {}) {
  const toolsDir = this.toolsDir();
  this.lastTune = null;
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Getting the device ready for the run' }, async (progress) => {
    let d = this.lastDoctor = await doctor.diagnose({ toolsDir });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const online = (x) => x.devices.filter((v) => v.state === 'device');
    if (!online(d).length) {
      const dev = d.checks.find((c) => c.key === 'device') || {};
      const avd = (dev.avdInfo || [])[0];
      if (!avd || !dev.emulator) throw new Error('No phone or emulator is connected, and no emulator is set up on this computer. Connect a phone with USB debugging, or create an emulator (Computer setup), then run again.');
      progress.report({ message: `starting the emulator ${avd.name} (1–3 minutes)…` });
      const base = SPEED.fastEmulatorArgs(avd.launch ? avd.launch.args.filter((a) => a !== '-no-window') : ['-avd', avd.name, '-no-boot-anim']);   // 0.10.16: quick boot
      const args = doctor.withDnsServer(base, await doctor.hostDnsServer());
      const term = vscode.window.createTerminal({ name: `Emulator ${avd.name}` });
      term.sendText(`${process.platform === 'win32' ? '& ' : ''}"${dev.emulator}" ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
      const until = Date.now() + 5 * 60000;
      for (;;) {
        await sleep(5000);
        d = this.lastDoctor = await doctor.diagnose({ toolsDir });
        const on = online(d)[0];
        if (on && d.paths.adb) {
          const r = await doctor.run(d.paths.adb, ['-s', on.id, 'shell', 'getprop', 'sys.boot_completed'], { timeout: 15000 });
          if (r.ok && r.out.trim() === '1') break;
        }
        if (Date.now() > until) throw new Error(`The emulator ${avd.name} did not finish starting within 5 minutes. Look at its window (or the "Emulator ${avd.name}" terminal), then run again.`);
      }
      await sleep(3000);   // the home screen settles
    }
    const appium = d.checks.find((c) => c.key === 'appiumServer');
    if (!appium || appium.status !== 'ok') {
      progress.report({ message: 'starting Appium…' });
      const env = {}; const sdk = doctor.sdkRoot();
      if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) env.ANDROID_HOME = sdk || toolsDir;
      const term = vscode.window.createTerminal({ name: 'Appium server', env });
      term.sendText('appium');
      const until = Date.now() + 90000;
      for (;;) {
        await sleep(3000);
        d = this.lastDoctor = await doctor.diagnose({ toolsDir });
        const a = d.checks.find((c) => c.key === 'appiumServer');
        if (a && a.status === 'ok') break;
        if (Date.now() > until) throw new Error('Appium did not start within 90 seconds. Look at the "Appium server" terminal (is Appium installed? see Computer setup), then run again.');
      }
    }
    const target = (udid && online(d).find((v) => v.id === udid)) || online(d)[0];
    // 0.10.16 (D87): a faster app start - animations off, app compiled once per version; too little free memory is said plainly
    if (target && d.paths.adb && !/^ios/i.test(target.platform || '')) {
      progress.report({ message: 'making the app start faster…' });
      this.speedMemo = this.speedMemo || {};
      try { this.lastTune = await SPEED.tuneDevice(doctor.run, d.paths.adb, target.id, { appPackage, memo: this.speedMemo }); } catch { /* best effort */ }
    }
    const mem = SPEED.hostMemory();
    if (mem.low) vscode.window.showWarningMessage(SPEED.lowMemoryText(mem));
    if (target && /^emulator-/.test(target.id)) bringEmulatorToFront();
    return target ? target.id : null;
  });
};

/** 0.10.17 (D89): what is being recorded, for the Screen analyzer (typed values are not sent back). */
Panel.prototype.recordingView = function recordingView() {
  const R = this.recording; if (!R) return null;
  return { caseKey: R.caseKey, caseId: R.caseId, title: R.title, startedAt: R.startedAt,
    steps: R.steps.map((x) => ({ kind: x.kind, text: x.text, name: x.name || '', screen: x.screen || '', skipped: !!x.skipped, note: x.note || '', secretAsked: !!x.secretAsked, valueKept: !!x.value, hasLocator: (x.locators || []).length > 0 })) };
};

/** Windows: put the emulator window in front so the run can be watched (best effort, nothing happens elsewhere). */
function bringEmulatorToFront() {
  if (process.platform !== 'win32') return;
  const ps = "$p = Get-Process qemu-system-x86_64,emulator -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $s = New-Object -ComObject WScript.Shell; [void]$s.AppActivate($p.Id) }";
  try { require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, () => {}); } catch { /* only a convenience */ }
}

/**
 * The saved cloud phone against the provider's own device list (kept for an hour). A name that differs only in
 * spelling is corrected; a phone or OS version the service does not have stops before Maven or a session starts,
 * with the closest choices. When the list cannot be loaded nothing is blocked.
 */
Panel.prototype.cloudDeviceCheck = async function cloudDeviceCheck(clientId, cfg, key, dev) {
  if (!cfg || !cfg.provider || !key || !CLOUD.provider(cfg.provider).devices) return null;
  this.cloudDevCache = this.cloudDevCache || {};
  const ck = `${clientId}|${cfg.provider}|${cfg.username}`; const hit = this.cloudDevCache[ck];
  let devices = hit && Date.now() - hit.at < 3600000 ? hit.devices : null;
  if (!devices) {
    try { devices = (await CLOUD.listDevices(cfg, key, { timeoutMs: 10000 })).devices; this.cloudDevCache[ck] = { at: Date.now(), devices }; } catch { return null; }
  }
  return CLOUD.matchDevice(devices, dev || cfg.device, CLOUD.provider(cfg.provider).name);
};
Panel.prototype.checkCloudDevice = async function checkCloudDevice(clientId, cfg, key) {
  const r = await this.cloudDeviceCheck(clientId, cfg, key);
  if (!r || r.ok) return;
  if (r.fix) {
    const cl = this.store.get(clientId);
    if (cl && cl.cloud && cl.cloud.device) { cl.cloud.device.name = r.fix.name; this.store.save(cl); }
    cfg.device = { ...cfg.device, name: r.fix.name };
    this.post({ type: 'notice', text: `${r.message} The saved phone name was corrected.` });
    return;
  }
  throw new Error(`${r.message} Change it on the Cloud devices page, then run again.`);
};

/**
 * 0.10.28: a login the tests already use, from the project's testdata.properties: one test case's (or a shared) mobile
 * number + PIN, never a deliberately wrong one ("invalid", "wrong", "new" ...). PINs given as env:NAME are read from the
 * environment. Returns { user, secret, userKey, secretKey } or null; { missingEnv } when the PIN's variable is not set.
 */
function loginFromTestData(root) {
  if (!root) return null;
  let text = ''; try { text = fs.readFileSync(path.join(root, 'src', 'test', 'resources', 'testdata', 'testdata.properties'), 'utf8'); } catch { return null; }
  const BAD = /invalid|wrong|incorrect|new|old|confirm|other|second|receiver|payee|blocked|locked/i;
  const groups = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([^#!=\s][^=]*?)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || !m[2] || BAD.test(m[1])) continue;
    const i = m[1].indexOf('.'); const g = i > 0 ? m[1].slice(0, i) : ''; const name = i > 0 ? m[1].slice(i + 1) : m[1];
    const e = groups.get(g) || {}; groups.set(g, e);
    if (!e.user && /mobile|msisdn|phone|user/i.test(name)) e.user = [m[1], m[2]];
    else if (!e.secret && /(^|_|\.)(pin|password|passcode|mpin)($|_)/i.test(name)) e.secret = [m[1], m[2]];
  }
  const pick = [...groups.values()].find((e) => e.user && e.secret);
  if (!pick) return null;
  let secret = pick.secret[1];
  if (/^env:/.test(secret)) { const n = secret.slice(4); secret = process.env[n]; if (!secret) return { missingEnv: n }; }
  return { user: pick.user[1], secret, userKey: pick.user[0], secretKey: pick.secret[0] };
}

/**
 * A live session on the client's cloud phone. By default it logs in (explorer), runs `work`, logs out and returns the
 * explorer view. 0.10.29 App Lab: { login: false } opens the app only (nothing typed), { raw: true } returns what `work`
 * returns, { dirName } puts the evidence in <client>/lab/<dirName>-<time>.
 */
Panel.prototype.cloudSession = async function cloudSession(title, work, { preLogin = false, login: doLogin = true, raw = false, dirName = null } = {}) {
  const ctx = this.genCtx(); const cfg = ctx.client.cloud;
  if (!cfg || !cfg.provider) throw new Error('Set up a cloud device service first (Cloud devices page).');
  const key = await this.cloudKey(ctx.id, cfg.provider);
  if (!key) throw new Error('Enter your access key first (Cloud devices page).');
  await this.checkCloudDevice(ctx.id, cfg, key);
  const { hub, capabilities } = CLOUD.sessionCapabilities(cfg, { name: `${title} - ${ctx.client.name || ctx.id}` });
  if (!doLogin) {
    const dir = path.join(ctx.dir, dirName ? 'lab' : 'screens', `${dirName || 'explore'}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    const wd = new WebDriver(hub, { user: cfg.username, key });
    const p = CLOUD.provider(cfg.provider);
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true, title: `${title} on ${p.name} (${cfg.device.name})` }, async (progress, token) => {
      const log = (m) => progress.report({ message: m }); let tun = null;
      try {
        // 0.10.29: the app may need the company network (VPN) through the LambdaTest tunnel, as in runs
        tun = await this.sessionTunnel(ctx, cfg, key, log);
        if (tun) Object.assign(capabilities['lt:options'] = capabilities['lt:options'] || {}, { tunnel: true, tunnelName: tun.name });
        log('starting the phone and installing the app… (1–3 minutes)');
        await wd.start(capabilities);
        return await work({ wd, dir, log, token, redact: [], before: [], session: { id: wd.id, provider: cfg.provider, providerName: p.name, username: cfg.username, key, device: cfg.device } });
      } finally { await wd.quit().catch(() => {}); if (tun) tun.done(); }
    });
  }
  let login = ctx.answers.client.login; let secretValue; let loginFrom = '';
  if (login && login.user && SECRET_REF.test(login.secret || '')) {
    secretValue = process.env[login.secret.slice(4)];
    if (!secretValue) throw new Error(`The environment variable ${login.secret.slice(4)} is not set on this computer, so the agent cannot type the PIN. Set it, then restart VS Code.`);
  } else {
    // 0.10.28: no login question answered - use the mobile number and PIN the tests already use (testdata.properties)
    const td = loginFromTestData((ctx.client.framework || {}).path);
    if (!td) throw new Error('Save the client\'s login first (mobile number and the PIN as env:NAME): open a test case that logs in and answer the login question - or fill in a mobile number and PIN in the project\'s testdata.properties (for example TC_01.mobile_number and TC_01.pin).');
    if (td.missingEnv) throw new Error(`testdata.properties gives the PIN as env:${td.missingEnv}, which is not set on this computer. Set it, then restart VS Code.`);
    login = { user: td.user }; secretValue = td.secret; loginFrom = ` (logging in with ${td.userKey} / ${td.secretKey} from testdata.properties)`;
  }
  const db = ctx.repo.load();
  const L = CG.findLoginElements((p, sc) => ctx.repo.match(p, { screen: sc, db }), db);
  const best = (el) => { const st = el && el.strategies.find((x) => x.platform !== 'ios'); return st ? { strategy: st.strategy, value: st.value } : null; };
  const locs = { user: best(L.user), secret: best(L.secret), submit: best(L.submit) };
  const missing = Object.entries(locs).filter(([, v]) => !v).map(([k]) => ({ user: 'mobile number / user field', secret: 'PIN / password field', submit: 'log in button' }[k]));
  if (missing.length) throw new Error(`The locator repository has no ${missing.join(', ')} for the Login screen yet. Capture the login screen once (Screen analyzer) or add them on the Locator repository page.`);
  const analyze = raw ? null : await this.screenAnalyzer();
  const dir = path.join(ctx.dir, dirName ? 'lab' : 'screens', `${dirName || 'explore'}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const wd = new WebDriver(hub, { user: cfg.username, key });
  const p = CLOUD.provider(cfg.provider);
  const screens = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true, title: `${title} on ${p.name} (${cfg.device.name})` }, async (progress, token) => {
    const log = (m) => progress.report({ message: m }); let tun = null;
    try {
      // 0.10.29: the app may need the company network (VPN) through the LambdaTest tunnel, as in runs
      tun = await this.sessionTunnel(ctx, cfg, key, log);
      if (tun) Object.assign(capabilities['lt:options'] = capabilities['lt:options'] || {}, { tunnel: true, tunnelName: tun.name });
      log(`starting the phone and installing the app… (1–3 minutes)${loginFrom}`);
      await wd.start(capabilities);
      // (enableMultiWindows is NOT used: it adds Android's own Back/Home/Recents buttons, which the explorer must never tap)
      // before logging in: the Login screen's own links (Forgot PIN, Sign up) - opened and recorded, nothing typed
      let before = [];
      if (preLogin) {
        try {
          if (typeof preLogin === 'function') { if (await EXPLORE.waitForLogin(wd, locs.user)) before = await preLogin({ wd, analyze, dir, log }); }
          else before = await EXPLORE.recordLoginLinks(wd, { analyze, dir, log, loginField: locs.user });
        } catch (e) { log(`Login screen not recorded: ${e.message}`); }
      }
      let signedIn;
      try {
        signedIn = await EXPLORE.login(wd, { ...locs, userValue: login.user, secretValue, otp: ctx.client.otp ? { fetch: () => OTP.fetchOtp(ctx.client.otp, login.user) } : null }, { log });
      } catch (e) {
        if (e.screen) {   // keep what the app showed, so a person can see why (codes are already blanked)
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'login-failed.xml'), e.screen.split(secretValue).join('******'));
          const said = RUN.appMessage(e.screen);
          e.message += `${said ? ` The app showed: "${said}" - check the test account and the test server before trying again (failed logins count towards the app's lock limit).` : ''} What the app showed is saved in ${path.join(dir, 'login-failed.xml')}.`;
        }
        throw e;
      }
      const redact = [...(signedIn.redact || []), secretValue];
      let found = [];
      try {
        found = await work({ wd, analyze, dir, log, token, redact, before, session: { id: wd.id, provider: cfg.provider, providerName: p.name, username: cfg.username, key, device: cfg.device, loginUser: login.user } });
        return found;
      } finally {
        // close the test user's server session (apps limit them); the logout question is recorded on the way
        await EXPLORE.logout(wd, { log, record: raw ? null : async (name) => {
          const xmlFile = path.join(dir, `99_${name.replace(/\W+/g, '_')}.xml`);
          fs.writeFileSync(xmlFile, redact.filter((x) => x && x.length >= 4).reduce((t, x) => t.split(x).join('******'), await wd.source()));
          found.push({ name, path: ['Hamburger Menu', 'Logout'], xmlFile, pngFile: null, analysis: await analyze(xmlFile) });
        } });
      }
    } finally { await wd.quit().catch(() => {}); if (tun) tun.done(); }
  });
  if (raw) return screens;
  this.lastExplore = { dir, at: new Date().toISOString(), screens };
  return Panel.prototype.handlers.exploreView.call(this);
};

/**
 * Before any Maven build or run: find pom.xml, choose a JDK the project can be built with, and correct what is safe to
 * correct (MAVENPREP, D48). Corrections are shown to the person once. Returns { cwd, env, fixed, ... }.
 */
/** Compile a new project once (a notification shows progress); { ran:false } when Maven is not installed. */
Panel.prototype.compileCheck = async function compileCheck(c, target) {
  const d = this.lastDoctor || await doctor.diagnose({ toolsDir: this.toolsDir() });
  if (!d.paths.maven) return { ran: false };
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Checking that ${c.name}'s new project compiles…` },
    async () => { const m = await this.mavenFor(target, { clientId: c.id }); const r = await doctor.run(d.paths.maven, ['-B', '-q', 'test-compile'], { cwd: m.cwd, timeout: 1800000, env: m.env }); return { ran: true, ok: r.ok, output: r.ok ? '' : r.out.slice(-4000) }; });
};

/**
 * 0.10.14: make sure the project can run DRAFT tests on request (core/RunDrafts.java + its TestNG service file).
 * Added by the agent only to projects it made (.mobile-agent/framework.json); new files only, nothing existing is changed.
 */
Panel.prototype.ensureDraftHook = function ensureDraftHook(root) {
  const svc = path.join(root, ...RUN_DRAFTS_SERVICE.split('/'));
  const svcText = (() => { try { return fs.readFileSync(svc, 'utf8'); } catch { return ''; } })();
  const marker = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'framework.json'), 'utf8')); } catch { return null; } })();
  if (/\.RunDrafts\s*$/m.test(svcText)) return false;
  if (!marker || !marker.basePackage) {
    throw new Error('The chosen tests include switched-off tests (@Test(enabled = false)). This project was not made by the agent, so it cannot run them without changing your code: switch them on in the code (remove enabled = false), then run again.');
  }
  const base = marker.basePackage;
  const java = path.join(root, 'src', 'test', 'java', ...base.split('.'), 'core', 'RunDrafts.java');
  if (!fs.existsSync(java)) { fs.mkdirSync(path.dirname(java), { recursive: true }); fs.writeFileSync(java, runDraftsJava(base).replace(/^\n/, '')); }
  fs.mkdirSync(path.dirname(svc), { recursive: true });
  fs.writeFileSync(svc, (svcText && !svcText.endsWith('\n') ? svcText + '\n' : svcText) + base + '.core.RunDrafts\n');
  vscode.window.showInformationMessage('Added the draft runner to the project (core/RunDrafts.java): drafts you choose now run on request, without changing their code.');
  return true;
};

/**
 * 0.10.18 (D90): an agent-made project whose framework files are gone (pom.xml, config, core...) gets them back - only the
 * missing ones, after the person agrees. Returns the restored paths ([] when nothing was missing or the person said no).
 */
Panel.prototype.restoreFramework = async function restoreFramework(root, clientId, { ask = true } = {}) {
  const c = this.store.get(clientId || this.activeId()) || {};
  if (!c.framework || c.framework.sourceType !== 'generated' || !root || !fs.existsSync(root)) return [];
  let java = 17;
  try { const d = this.lastDoctor || await doctor.diagnose({ toolsDir: this.toolsDir() }); java = Number((/Java (\d+)/.exec((d.checks.find((x) => x.key === 'java') || {}).found || '') || [])[1]) || 17; } catch { /* default */ }
  const app = ((c.projects || [])[0] || {}).apps ? (c.projects[0].apps[0] || {}) : {};
  const result = generateStandardFramework({ clientName: c.name, clientId: c.id, javaVersion: java, app, environments: c.environments });
  const missing = result.files.filter((x) => !fs.existsSync(path.join(root, ...x.path.split('/'))));
  const { isFrameworkFile } = require('./generator/standardFramework');
  const fw = missing.filter((x) => isFrameworkFile(x.path));
  if (!fw.length) return [];
  if (ask) {
    const ok = await vscode.window.showWarningMessage(`${c.name}'s project is missing ${fw.length} of the framework files the agent created (${fw.slice(0, 4).map((x) => x.path.split('/').pop()).join(', ')}${fw.length > 4 ? ' …' : ''}). Put them back?`,
      { modal: true, detail: 'Only missing files are written; every file that is still there (your settings, test data, scripts) stays as it is.' }, 'Put them back');
    if (ok !== 'Put them back') return [];
  }
  const written = restoreMissingFramework(root, result);
  try { this.scanAndSave(c.id, c.framework); } catch { /* the next scan picks it up */ }
  vscode.window.showInformationMessage(`Put back ${written.length} framework file(s) in ${path.basename(root)}.`);
  return written;
};

/**
 * 0.10.28: the agent's LambdaTest tunnel is kept open between runs (starting one takes 10-30 s and LambdaTest keeps a
 * stopped tunnel's name taken for minutes). It closes after KEEP_TUNNEL_MS without a run, and when the agent closes.
 */
const KEEP_TUNNEL_MS = 20 * 60000;
Panel.prototype.keptTunnel = function keptTunnel(clientId, user) {
  const k = (this.tunnels || {})[clientId];
  if (!k) return null;
  if (k.child.exitCode !== null || k.child.killed || k.user !== user) { this.keepTunnel(clientId, null, { kill: true }); return null; }
  return k;
};
/** 0.10.28: can this computer open a TCP connection to host:port within ms? (the tunnel only reaches what this computer reaches) */
function reachable(hostPort, ms = 3000) {
  const i = hostPort.lastIndexOf(':');
  return new Promise((resolve) => {
    const sock = net.connect({ host: hostPort.slice(0, i), port: Number(hostPort.slice(i + 1)) });
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(ms, () => done(false)); sock.once('connect', () => done(true)); sock.once('error', () => done(false));
  });
}
/** Servers the app on the cloud phone used through the tunnel in earlier runs (from LT.exe's log), kept per client. */
function learnTunnelServers(clientDir, log) {
  const file = path.join(clientDir, 'tunnel-servers.json');
  let known = []; try { known = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first time */ }
  const seen = new Set(known);
  for (const m of String(log || '').matchAll(/request from host ([\w.-]+:\d+)/g)) seen.add(m[1]);
  if (seen.size !== known.length) fs.writeFileSync(file, JSON.stringify([...seen].slice(-20), null, 2));
}
function tunnelServers(clientDir) { try { return JSON.parse(fs.readFileSync(path.join(clientDir, 'tunnel-servers.json'), 'utf8')); } catch { return []; } }

Panel.prototype.keepTunnel = function keepTunnel(clientId, entry, { kill = false } = {}) {
  this.tunnels = this.tunnels || {};
  const old = this.tunnels[clientId];
  if (old && old.timer) clearTimeout(old.timer);
  if (!entry) {
    if (old && kill) try { old.child.kill(); } catch { /* gone */ }
    if (kill || !old) delete this.tunnels[clientId]; else old.timer = null;
    return;
  }
  entry.timer = setTimeout(() => this.keepTunnel(clientId, null, { kill: true }), KEEP_TUNNEL_MS);
  if (entry.timer.unref) entry.timer.unref();
  this.tunnels[clientId] = entry;
};
/**
 * 0.10.29: the LambdaTest tunnel for a live session (explorer, cloud phone, App Lab), the same way runs use it: when the
 * client's runs use the tunnel (Run page switch) or the app used servers through it before. An app behind a VPN
 * otherwise stays on its splash screen. Returns null (no tunnel) or { name, done() } - done keeps the agent's tunnel
 * open for the next run / session (KEEP_TUNNEL_MS) or stops a team tunnel.
 */
Panel.prototype.sessionTunnel = async function sessionTunnel(ctx, cfg, key, log = () => {}) {
  if (!cfg || cfg.provider !== 'lambdatest') return null;
  const settings = this.store.readJson(ctx.id, 'run-settings.json') || {};
  const fw = ctx.client.framework || {};
  if (!fw.path) return null;
  const profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
  const tInfo = LTTUNNEL.tunnelInfo(fw.path, { generated: profile.source === 'generated', toolsDir: this.toolsDir(), clientId: ctx.id });
  const servers = tunnelServers(ctx.dir);
  const on = LTTUNNEL.wanted(tInfo, (settings.props || {})['mobile.lambdaTest.tunnel']) || (tInfo.kind !== 'none' && servers.length > 0);
  if (!on) return null;
  const down = []; for (const h of servers) if (!(await reachable(h))) down.push(h);
  if (down.length) {
    const go = await vscode.window.showWarningMessage(`This computer cannot reach ${down.join(', ')} - the app on the cloud phone uses it through the tunnel. Is the VPN connected?`, { modal: true, detail: 'Without it the app usually stays on its first screen. Connect the VPN, then press Go on anyway (or Cancel).' }, 'Go on anyway');
    if (go !== 'Go on anyway') throw new Error(`${down.join(', ')} is not reachable from this computer (VPN off?). Nothing was started.`);
  }
  const kept = tInfo.kind === 'agent' ? this.keptTunnel(ctx.id, cfg.username) : null;
  let child; let name; let logFile;
  if (kept) { this.keepTunnel(ctx.id, null); child = kept.child; name = kept.name; logFile = kept.log; }
  else {
    name = tInfo.kind === 'agent' ? `${tInfo.name}-${Date.now().toString(36).slice(-6)}` : tInfo.name;
    const bad = LTTUNNEL.problem({ ...tInfo, name }); if (bad) throw new Error(bad);
    log(`starting the LambdaTest tunnel "${name}"…`);
    fs.mkdirSync(path.join(ctx.dir, 'lab'), { recursive: true });
    logFile = path.join(ctx.dir, 'lab', `tunnel-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    child = await LTTUNNEL.startTunnel({ exe: tInfo.exe, name, user: cfg.username, key, logFile });
  }
  return {
    name,
    done: () => {
      try { learnTunnelServers(ctx.dir, fs.readFileSync(logFile, 'utf8')); } catch { /* no log */ }
      if (tInfo.kind === 'agent' && child.exitCode === null) this.keepTunnel(ctx.id, { child, name, user: cfg.username, log: logFile });
      else try { child.kill(); } catch { /* gone */ }
    },
  };
};
Panel.prototype.stopKeptTunnels = function stopKeptTunnels() {
  for (const id of Object.keys(this.tunnels || {})) this.keepTunnel(id, null, { kill: true });
};

/**
 * 0.10.28: an agent-made project written by an older framework version gets the newer framework Java files - only files
 * nobody changed since the agent wrote them; asks first (once per client per session). Returns the upgrade result or null.
 */
/** Framework v9: finds the app's language steps in the client's screens and stores them in the project's config. */
Panel.prototype.storeLanguageSteps = function storeLanguageSteps(clientId, root) {
  try {
    if ((frameworkVersionOf(root) || 0) < 9) return null;
    const r = LANGSTEPS.ensure(this.store.dir(clientId), root);
    if (r && r.written.length) {
      this.post({ type: 'notice', text: `App language: the steps to switch the app to ${Object.keys(r.steps.options).join(', ')} were found in your captured screens and stored in ${r.written.map((f) => `config/${f}`).join(', ')}. Choose the language on the Run page.` });
    }
    return r;
  } catch (e) { return null; }
};

Panel.prototype.offerFrameworkUpgrade = async function offerFrameworkUpgrade(root, clientId, { ask = true } = {}) {
  const v = frameworkVersionOf(root);
  if (v === null || v >= GENERATOR_VERSION) return null;
  this.fwUpgradeAsked = this.fwUpgradeAsked || new Set();
  if (ask && this.fwUpgradeAsked.has(clientId)) return null;
  this.fwUpgradeAsked.add(clientId);
  const c = this.store.get(clientId || this.activeId()) || {};
  if (ask) {
    const ok = await vscode.window.showInformationMessage(`${c.name || 'This client'}'s project uses framework v${v}; v${GENERATOR_VERSION} is available. Update it?`,
      { modal: true, detail: 'Faster runs: one phone session for the whole run, the app reset before each test instead of a new cloud phone per test. Only framework files nobody changed are replaced; your settings, test data and scripts stay as they are.' }, 'Update');
    if (ok !== 'Update') return null;
  }
  let java = 17;
  try { const d = this.lastDoctor || await doctor.diagnose({ toolsDir: this.toolsDir() }); java = Number((/Java (\d+)/.exec((d.checks.find((x) => x.key === 'java') || {}).found || '') || [])[1]) || 17; } catch { /* default */ }
  const app = ((c.projects || [])[0] || {}).apps ? (c.projects[0].apps[0] || {}) : {};
  const r = upgradeFramework(root, generateStandardFramework({ clientName: c.name, clientId: c.id, javaVersion: java, app, environments: c.environments }));
  this.post({ type: 'notice', text: r.blocked
    ? `Framework not updated: ${r.kept.map((x) => x.split('/').pop()).join(', ')} was changed by someone, and the framework files work together. The run goes on with the current framework; to update, undo those changes or apply v${r.to} by hand.`
    : `Framework updated to v${r.to}: ${r.updated.length} file(s) replaced or added.` });
  if (!r.blocked) this.storeLanguageSteps(clientId || this.activeId(), root);
  return r;
};

/**
 * 0.10.20 (D91): the client's login for generated tests - answered on the Generate page, else taken from the client's
 * test data ("mobile number" + "PIN" as env:NAME). null when neither is there.
 */
Panel.prototype.clientLogin = function clientLogin(id) {
  const a = this.store.readJson(id, 'answers.json') || {};
  const saved = (a.client || {}).login;
  if (saved && (saved.user || saved.secret)) return saved;
  return CG.loginFromClientData((this.store.readJson(id, 'testdata.json') || {}).values);
};
Panel.prototype.loginDefaults = function loginDefaults(id) {
  const l = id ? this.clientLogin(id) : null;
  return l ? { 'login.user': l.user, 'login.secret': l.secret } : {};
};

Panel.prototype.mavenFor = async function mavenFor(root, { clientId = null } = {}) {
  if (!fs.existsSync(path.join(root, 'pom.xml'))) await this.restoreFramework(root, clientId);
  if (!this.javaList || Date.now() - this.javaList.at > 5 * 60000) this.javaList = { at: Date.now(), list: await doctor.findJavas() };
  const regeneratePom = (marker) => {
    const c = this.store.get(clientId || this.activeId()) || {};
    const app = ((c.projects || [])[0] || {}).apps ? (c.projects[0].apps[0] || {}) : {};
    const gen = generateStandardFramework({ clientName: c.name || marker.basePackage, clientId: c.id || String(marker.basePackage || '').split('.').pop(), app, environments: c.environments });
    return gen.files.find((f) => f.path === 'pom.xml').content;
  };
  const prep = MAVENPREP.prepare(root, { javas: this.javaList.list, regeneratePom });
  if (prep.fixed.length) vscode.window.showInformationMessage(`Corrected before building: ${prep.fixed.join(' ')}`);
  return prep;
};

/**
 * Choosing a client shows its automation project in VS Code (D53), as set in mobileAgent.openClientProject:
 *  "explorer" (default): the project is added to this window's Explorer; the project the agent added for the previously
 *    chosen client is taken out again (folders a person opened are never removed, nor the window's first folder, so
 *    the extension keeps running). A window with no folder offers a new window instead. A window with ONE folder asks
 *    first (D54): adding a second folder makes VS Code restart all extensions.
 *  "newWindow": the project opens in its own VS Code window.   "off": nothing.
 * Not available in IntelliJ (no VS Code workspace there): IntelliJ users open the project themselves.
 */
/** The page asked for one client but another is active (e.g. a client switch did not go through): stop, never write
 *  a project for the wrong client (D54, user report: a project created while another client was chosen). */
/** D60: the team's MobileProperties takes -Dmobile.<key> run overrides (added by the agent when it prepared the copy). */
function teamReadsRunOverrides(root) {
  try {
    const f = path.join(root, 'src', 'test', 'java', 'propertyManagement', 'MobileProperties.java');
    return fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('System.getProperty("mobile." + name)');
  } catch { return false; }
}

function sameClient(panel, clientId, c) {
  if (clientId && clientId !== c.id) {
    const want = panel.store.get(clientId);
    throw new Error(`The page shows ${want ? want.name : clientId}, but the active client is ${c.name}. Choose the client again in the menu at the top, then try again. Nothing was created.`);
  }
}
const ADDED_KEY = 'mobileAgent.addedProjectFolders';
const REOPEN_KEY = 'mobileAgent.reopenPanelAfterRestart';
Panel.REOPEN_KEY = REOPEN_KEY;
Panel.prototype.showClientProject = async function showClientProject(id) {
  const mode = vscode.workspace.getConfiguration('mobileAgent').get('openClientProject', 'explorer');
  if (mode === 'off' || typeof vscode.workspace.updateWorkspaceFolders !== 'function') return { shown: false };
  const c = this.store.get(id);   // get() also finds a project folder moved from another laptop (D50)
  const p = c && c.framework && c.framework.path;
  if (!p || !fs.existsSync(p)) return { shown: false };
  const uri = vscode.Uri.file(p);
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  if (mode === 'newWindow') { await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true }); return { shown: 'window' }; }
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.some((f) => same(f.uri.fsPath, p))) return { shown: 'already' };
  if (!folders.length) {
    const pick = await vscode.window.showInformationMessage(`Open ${c.name}'s project (${path.basename(p)}) in a new VS Code window?`, 'Open', 'Not now');
    if (pick === 'Open') await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
    return { shown: pick === 'Open' ? 'window' : false };
  }
  // replace the folder the agent added for the previous client (never index 0, never a folder a person opened);
  // one updateWorkspaceFolders call only: VS Code refuses a second before the first has finished
  const added = this.context.globalState.get(ADDED_KEY, []);
  const prev = folders.findIndex((f, i) => i > 0 && added.some((a) => same(a, f.uri.fsPath)));
  // D54: a window with ONE folder (no workspace file) becomes a multi-folder workspace when a second folder is added,
  // and VS Code then RESTARTS every extension: the agent's panel closed in the middle of choosing a client. So ask
  // first; if the person agrees, the panel opens again by itself after the restart (see extension.js).
  if (!vscode.workspace.workspaceFile) {
    this.post({ type: 'notice', text: `Waiting for your answer in the VS Code message (bottom right): show ${c.name}'s project?` });
    const pick = await vscode.window.showInformationMessage(
      `Show ${c.name}'s project (${path.basename(p)}) in VS Code? Adding it to this window turns the window into a multi-folder workspace: VS Code restarts its extensions once and the agent opens again by itself.`,
      'Open in new window', 'Add to this window', 'Not now');
    this.post({ type: 'notice', text: '' });
    if (pick === 'Open in new window') { await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true }); return { shown: 'window' }; }
    if (pick !== 'Add to this window') return { shown: false };
    await this.context.globalState.update(ADDED_KEY, [...added.filter((a) => !same(a, p)), p]);
    await this.context.globalState.update(REOPEN_KEY, { at: Date.now(), section: 'clients' });
    this.post({ type: 'restarting' });   // full-page "opening… the agent comes back by itself" until VS Code reloads it
    const ok = vscode.workspace.updateWorkspaceFolders(folders.length, 0, { uri, name: `${c.name} — automation project` });
    if (!ok) { await this.context.globalState.update(REOPEN_KEY, undefined); this.post({ type: 'notice', text: '' }); return { shown: false }; }
    return { shown: 'explorer', restart: true };
  }
  const at = prev > 0 ? prev : folders.length;
  const ok = vscode.workspace.updateWorkspaceFolders(at, prev > 0 ? 1 : 0, { uri, name: `${c.name} — automation project` });
  if (!ok) return { shown: false };
  const gone = prev > 0 ? folders[prev].uri.fsPath : null;
  await this.context.globalState.update(ADDED_KEY, [...added.filter((a) => !(gone && same(a, gone)) && !same(a, p)), p]);
  return { shown: 'explorer' };
};

/** async (xmlFile) -> the Java runtime's screen analysis (one parser for the Screen analyzer, explorer and recordings). */
Panel.prototype.screenAnalyzer = async function screenAnalyzer() {
  const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
  if (!d.paths.java) throw new Error('Java was not found (see Computer setup).');
  const jar = this.runtimeJar();
  if (!fs.existsSync(jar)) throw new Error('The agent\'s runtime file is missing from the extension. Please reinstall the extension.');
  return async (file) => {
    // Windows can mangle non-ASCII paths on the way to Java: analyse a plain-named temporary copy instead
    let target = file; let tmp = null;
    if (/[^\x20-\x7e]/.test(file)) { tmp = path.join(require('os').tmpdir(), `maa-screen-${crypto.randomBytes(6).toString('hex')}.xml`); fs.copyFileSync(file, tmp); target = tmp; }
    let r; try { r = await doctor.run(d.paths.java, ['-jar', jar, 'analyze', target], { timeout: 60000 }); } finally { if (tmp) fs.rmSync(tmp, { force: true }); }
    const j = JSON.parse(r.out.slice(r.out.indexOf('{')));
    if (j.error) throw new Error(j.error);
    return j;
  };
};

Panel.prototype.runtimeJar = function runtimeJar() { return path.join(this.context.extensionPath, 'runtime', 'mobile-agent-runtime.jar'); };

/** What self-healing needs to recognise a captured element later (same fields as the Java ElementFingerprint). */
const FAMILY = { 'Text field': 'input', 'Password field': 'input', Button: 'tappable', Tab: 'tappable', 'List item': 'tappable', Menu: 'tappable', 'Image / icon': 'tappable', Checkbox: 'toggle', Switch: 'toggle', 'Radio button': 'toggle' };
/** Elements of an explored screen worth keeping: interactive, named, with at least one unique and stable locator. */
const EXPLORE_KEEP = (a) => (a.elements || []).filter((e) => e.label && (e.locators || []).some((l) => l.unique && l.stable)
  // interactive elements, plus labels with a stable accessibility name (proof for checks like "Welcome text is shown")
  && (FAMILY[e.kind] || (e.kind === 'Text' && e.accessibilityId && (e.locators || []).some((l) => l.strategy === 'accessibilityId' && l.unique))));
function fingerprintOf(cap, el) {
  const [x, y, w, h] = el.bounds || [0, 0, 0, 0];
  return { resourceId: el.resourceId || '', accessibilityId: el.accessibilityId || '', text: el.text || '', hint: el.hint || '', className: el.class || '',
    kindFamily: FAMILY[el.kind] || String(el.kind || '').toLowerCase(), nearbyLabel: el.nearbyLabel || '',
    // Compose: a tappable container named only by its child keeps that inner label, so healing can recognise it
    label: !el.accessibilityId && !el.text ? (el.label || '') : '',
    relX: cap.width ? Math.round(((x + w / 2) / cap.width) * 1000) / 1000 : -1, relY: cap.height ? Math.round(((y + h / 2) / cap.height) * 1000) / 1000 : -1,
    screenFingerprint: cap.fingerprint || [] };
}

// ---------------------------------------------------------------- generation (C14, C22–C28)
const SECRET_REF = /^env:[A-Za-z_][A-Za-z0-9_]*$/;
const screenWords = (s) => String(s || '').normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
/** "Topup" and "Account Top-up" are the same screen; "Login" and "Account Top-up" are not. */
const sameScreen = (a, b) => { const x = screenWords(a); const y = screenWords(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
/**
 * The framework's own written rules files (framework spec + Copilot agent instructions), in this order:
 * 1. files a person chose for this client (Automation framework → "rules files…"), e.g. an updated spec kept elsewhere;
 * 2. in the project, or in the framework it was copied from: .github/agents/*.md, .github/copilot-instructions.md,
 *    .github/instructions/*.md, and *spec* / *framework* / *instruction* .md files at the top or in Docs/docs.
 * @returns [{ file, chosen }] (existing, non-empty, at most 4)
 */
Panel.prototype.frameworkRulesFiles = function frameworkRulesFiles(ctx) {
  const fw = ctx.client.framework || {};
  const chosen = (fw.rulesFiles || []).filter((f) => { try { return fs.statSync(f).size > 0; } catch { return false; } });
  if (chosen.length) return chosen.map((file) => ({ file, chosen: true }));
  const roots = [fw.path];
  const from = fw.clonedFrom && this.store.get(fw.clonedFrom);
  if (from && from.framework) roots.push(from.framework.path);
  const out = [];
  const md = (d, re) => { try { return fs.readdirSync(d).filter((n) => /\.md$/i.test(n) && re.test(n)).sort().map((n) => path.join(d, n)); } catch { return []; } };
  for (const root of roots.filter(Boolean)) {
    const cands = [
      ...md(path.join(root, '.github', 'agents'), /spec|instruction|agent/i),
      path.join(root, '.github', 'copilot-instructions.md'),
      ...md(path.join(root, '.github', 'instructions'), /./),
      ...[root, path.join(root, 'Docs'), path.join(root, 'docs')].flatMap((d) => md(d, /spec|framework|instruction/i)),
    ];
    for (const f of cands) { try { if (fs.statSync(f).size > 0 && !out.some((x) => x.file === f)) out.push({ file: f, chosen: false }); } catch { /* none */ } }
    if (out.length) break;   // the project's own rules win over the framework it was copied from
  }
  return out.slice(0, 4);
};
/** The rules text for Copilot: every rules file, each under its own heading. */
Panel.prototype.frameworkRules = function frameworkRules(ctx) {
  return this.frameworkRulesFiles(ctx).map(({ file }) => { try { return `### ${path.basename(file)}\n${fs.readFileSync(file, 'utf8')}`; } catch { return ''; } }).filter(Boolean).join('\n\n');
};
Panel.prototype.genCtx = function genCtx() {
  const id = this.activeId(); if (!id) throw new Error('Create or choose a client first.');
  const dir = this.store.dir(id);
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };
  return {
    id, dir, client: this.store.get(id), cases: new CaseStore(dir), repo: new LocatorRepo(dir),
    answers: read('answers.json', { client: {}, cases: {} }), links: read('links.json', {}),
    saveAnswers(a) { fs.writeFileSync(path.join(dir, 'answers.json'), JSON.stringify(a, null, 1)); },
    saveLinks(l) { fs.writeFileSync(path.join(dir, 'links.json'), JSON.stringify(l, null, 1)); },
  };
};
Panel.prototype.analyse = function analyse(ctx, key) {
  const tc = ctx.cases.load().cases[key]; if (!tc) throw new Error(`Test case ${key} not found.`);
  const style = this.styleFor(ctx.id);
  return U.analyzeCase(tc, { client: ctx.answers.client, case: ctx.answers.cases[key] || {} }, { frameworkLogin: style && style.login ? style.login.statement : null, clientData: (this.store.readJson(ctx.id, 'testdata.json') || {}).values || {} });
};
/** House style learned from an existing (not agent-created) framework, with a person's changes applied. */
Panel.prototype.styleFor = function styleFor(id) {
  const learned = this.store.readJson(id, 'style.json');
  const profile = this.store.readJson(id, 'framework-profile.json');
  if (!learned || (profile && profile.source === 'generated')) return null;
  const o = this.store.readJson(id, 'style-overrides.json') || {};
  const s = JSON.parse(JSON.stringify(learned));
  if (o.loginStatement !== undefined) s.login = o.loginStatement ? { ...(s.login || {}), statement: o.loginStatement.trim().replace(/;?$/, ';'), edited: true } : null;
  if (o.testsPackage) s.packages.tests = o.testsPackage;
  if (o.defaultGroup) s.test.defaultGroup = o.defaultGroup;
  return s;
};
Panel.prototype.analysisView = function analysisView(ctx, a) {
  const db = ctx.repo.load(); const links = ctx.links[a.key] || {};
  const matches = {};
  for (const t of a.targets) {
    const linked = links[t] && db.elements[links[t]];
    const flag = (c) => ({ ...c, otherScreen: !!a.module && !sameScreen(c.screen, a.module) });
    matches[t] = { linked: linked ? flag({ key: linked.key, name: linked.name, screen: linked.screen }) : null, candidates: ctx.repo.match(t, { screen: a.module, db }).map(flag) };
  }
  const tc = ctx.cases.load().cases[a.key];
  return { ...a, status: tc.status, matches };
};

Object.assign(Panel.prototype.handlers, {
  genAnalyze({ keys }) {
    const ctx = this.genCtx();
    return { analyses: keys.map((k) => this.analysisView(ctx, this.analyse(ctx, k))), login: ctx.answers.client.login || null, framework: ctx.client.framework || null };
  },

  genAnswer({ key, qid, answer, kind, scope }) {
    const ctx = this.genCtx(); const a = ctx.answers;
    if (kind === 'login') {
      if (!answer || !String(answer.user || '').trim()) throw new Error('Please enter the user (for example the mobile number) that logs in.');
      if (!SECRET_REF.test(String(answer.secret || '').trim())) throw new Error('The PIN/password must be an environment variable reference like env:ACME_QA_PIN — never the PIN itself.');
      a.client.login = { user: String(answer.user).trim(), secret: String(answer.secret).trim() };
    } else {
      const v = String(answer || '').trim();
      if (!v) throw new Error('Please type an answer first.');
      if (kind === 'secret') {
        if (!SECRET_REF.test(v)) throw new Error('Secrets must be given as an environment variable reference like env:ACME_QA_PIN — never the value itself.');
        if (scope === 'case') (a.cases[key] = a.cases[key] || {})[qid] = v;   // e.g. the NEW PIN of a Change PIN case only
        else a.client[qid] = v;                                    // reused by every case of this client
      } else if (scope === 'client' && kind === 'value' && /^value:/.test(qid || '')) {
        if (/\b(pin|password|passcode|otp|cvv|secret|token)\b/i.test(qid.replace(/_/g, ' '))) throw new Error('This looks like a secret, so it cannot be saved as plain text. Give an environment variable reference like env:ACME_QA_PIN.');
        a.client[qid] = v;                                         // same value for every case of this client (e.g. a test BBAN)
        if (a.cases[key]) delete a.cases[key][qid];
      } else {
        (a.cases[key] = a.cases[key] || {})[qid] = v;
        // 0.10.28: the same unclear step in other test cases of this client gets this answer too (each can still be answered on its own)
        if (/^(?:step:|check:step)/.test(qid || '')) {
          try {
            const before = this.analyse(ctx, key); const item = before.steps.find((x) => `step:${x.id}` === qid || `check:step${x.id}` === qid);
            if (item && item.text) (a.client.steps = a.client.steps || {})[U.normStep(item.text)] = v;
          } catch { /* only this case then */ }
        }
      }
    }
    ctx.saveAnswers(a);
    return this.analysisView(ctx, this.analyse(ctx, key));
  },

  /** Open the cloud provider's live view of runs (video and steps of the running test). */
  runWatch() {
    const cfg = this.genCtx().client.cloud || {};
    if (!cfg.provider) throw new Error('No cloud device service is set up for this client.');
    vscode.env.openExternal(vscode.Uri.parse(CLOUD.provider(cfg.provider).dashboard));
    return { opened: true };
  },

  /** The client's test data: values every test case can use (a case's own test data wins). Secrets only as env:NAME. */
  testDataGet() {
    const ctx = this.genCtx(); const t = this.store.readJson(ctx.id, 'testdata.json') || {};
    return { values: t.values || {}, updatedAt: t.updatedAt || null };
  },

  testDataSave({ rows }) {
    const ctx = this.genCtx(); const values = {}; const bad = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      const k = String((r && r.key) || '').trim(); const v = String((r && r.value) || '').trim();
      if (!k && !v) continue;
      if (!k) { bad.push(`a value without a name ("${v.slice(0, 20)}")`); continue; }
      if (!U.dataKey(k)) { bad.push(`"${k}" is not a usable name (use letters and digits)`); continue; }
      if (/\b(pin|password|passcode|mpin|otp|cvv|secret|token)\b/i.test(k.replace(/[_.-]/g, ' ')) && v && !SECRET_REF.test(v)) { bad.push(`"${k}" looks secret: give an environment variable reference like env:ACME_QA_PIN, never the value itself`); continue; }
      values[k] = v;
    }
    if (bad.length) throw new Error(`Not saved: ${bad.join('; ')}.`);
    this.store.writeJson(ctx.id, 'testdata.json', { values, updatedAt: new Date().toISOString() });
    return Panel.prototype.handlers.testDataGet.call(this);
  },

  /** D56: every element in the client's locator repository (name + screen), for searching in Generate scripts. */
  genElements() {
    const ctx = this.genCtx();
    return Object.values(ctx.repo.load().elements || {}).map((e) => ({ key: e.key, name: e.name, screen: e.screen || 'App' }))
      .sort((a, b) => a.screen.localeCompare(b.screen) || a.name.localeCompare(b.name));
  },

  genLink({ key, target, elementKey }) {
    const ctx = this.genCtx();
    if (elementKey && !ctx.repo.load().elements[elementKey]) throw new Error('That element is not in the locator repository.');
    const l = ctx.links; l[key] = l[key] || {};
    if (elementKey) l[key][target] = elementKey; else delete l[key][target];
    ctx.saveLinks(l);
    return this.analysisView(ctx, this.analyse(ctx, key));
  },

  genAddLocator({ key, target, name, screen, platform, strategy, value }) {
    const ctx = this.genCtx(); const db = ctx.repo.load();
    const r = ctx.repo.add(db, { name: String(name || target || '').trim(), screen: String(screen || 'App').trim(), platform: platform || 'both', strategy, value: String(value || '').trim(), source: 'user' });
    ctx.repo.save(db);
    if (key && target) { const l = ctx.links; (l[key] = l[key] || {})[target] = r.key; ctx.saveLinks(l); return this.analysisView(ctx, this.analyse(ctx, key)); }
    return { key: r.key, added: r.added };
  },

  async genAskCopilot({ key }) {
    const ctx = this.genCtx(); const a = this.analyse(ctx, key);
    const tc = ctx.cases.load().cases[key];
    const p = AI.buildPrompt(a, tc);
    if (!p) return { suggestions: [], rejected: [], nothingToAsk: true };
    const r = await this.copilot.complete(p.prompt, { feature: 'understand', justification: `Understanding unclear steps of test case ${tc.id} (only this test case's text is sent).` });
    return { ...AI.validateAnswer(r.text, p.open, tc), model: r.model };
  },

  /** Copilot reviews one previewed test class against its test cases and the framework's own rules (suggestions only). */
  async genCopilotReview({ path: file }) {
    const ctx = this.genCtx(); const p = this.pendingGen;
    let f = p && p.clientId === ctx.id ? p.gen.files.find((x) => x.path === file) : null;
    if (!f) {
      // after "Write" the preview is gone, but the file is in the project: review what is really there
      const fw = ctx.client.framework; const root = fw && fw.path ? path.resolve(fw.path) : null;
      const abs = root ? path.resolve(root, String(file)) : null;
      if (abs && abs.startsWith(root + path.sep) && /\.java$/i.test(abs) && fs.existsSync(abs)) f = { path: file, content: fs.readFileSync(abs, 'utf8') };
    }
    if (!f) throw new Error(`${path.basename(String(file || ''))} is not in the project any more. Generate the scripts again (Preview), then ask Copilot about one of its test classes.`);
    const all = ctx.cases.load().cases;
    const ids = new Set([...f.content.matchAll(/getTestCase\("([^"]+)"\)|\* ([A-Za-z0-9_.-]+) [—-] /g)].map((m) => m[1] || m[2]));
    const cases = Object.values(all).filter((c) => ids.has(c.id)).map((c) => ({ id: c.id, title: c.fields.title, preconditions: c.fields.preconditions, steps: (c.steps || []).join('\n') || c.fields.steps, expected: c.fields.expected }));
    const rules = this.frameworkRules(ctx);
    const r = await this.copilot.complete(REVIEW.reviewPrompt({ file: f, cases, rules }), { feature: 'review', justification: `Reviewing the generated test class ${path.basename(file)} against ${cases.length} of ${ctx.client.name}'s test cases (secrets are masked).` });
    return { path: file, model: r.model, cases: cases.length, rulesUsed: !!rules, ...REVIEW.parseReview(r.text, f.content) };
  },

  /** Copilot explains why the tests of a run failed and what to do next (suggestions only). */
  async runCopilotExplain({ id }) {
    const ctx = this.genCtx(); const rs = new RunStore(ctx.dir);
    const r = rs.get(id); if (!r) throw new Error('Run not found.');
    const all = ctx.cases.load().cases;
    const failures = (r.tests || []).filter((t) => t.status === 'FAIL').map((t) => ({ caseId: t.caseKey && all[t.caseKey] ? all[t.caseKey].id : '', test: `${String(t.className || '').split('.').pop()}.${t.method}`,
      error: t.error ? String(t.error.type || '').split('.').pop() : '', message: t.error ? t.error.message : '', stack: t.error ? t.error.stack : '' }));
    if (!failures.length && !r.problem) return { items: [], nothingFailed: true };
    let log = ''; try { log = fs.readFileSync(path.join(rs.runDir(id), 'maven.log'), 'utf8'); } catch { /* none */ }
    const fw = ctx.client.framework;
    const healing = ((r.artifacts || {}).healing || []).slice(0, 20).map((rel) => { try { const j = JSON.parse(fs.readFileSync(path.join(fw.path, rel), 'utf8')); return { element: j.element || j.elementName || rel, decision: j.decision, explanation: j.explanation }; } catch { return null; } }).filter(Boolean);
    if (!failures.length) failures.push({ test: '(the run itself)', error: 'no test results', message: r.problem || '', stack: '' });
    const out = await this.copilot.complete(REVIEW.failurePrompt({ failures, logTail: log.split(/\r?\n/).slice(-300).join('\n'), healing }),
      { feature: 'failure analysis', justification: `Explaining ${failures.length} failed test(s) of a ${ctx.client.name} run (log lines and errors only; secrets masked).` });
    return { id, model: out.model, ...REVIEW.parseFailure(out.text) };
  },

  async genPreview({ keys }) {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fw.path) throw new Error('This client has no automation project yet. Create a standard framework first (Automation framework page).');
    if (!fs.existsSync(fw.path)) throw new Error(`The project folder ${fw.path} is no longer there. Upload it again or choose its new place (Automation framework page).`);   // MAA-021
    let profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
    // 0.10.18 (D90): a project the agent created whose framework files are gone is NOT a team project: put them back
    // first - otherwise it would be read as an unknown team layout and scripts written to wrong places
    if (fw.sourceType === 'generated' && (profile.source !== 'generated' || !profile.generator)) {
      await this.restoreFramework(fw.path, ctx.id);
      profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
      if (profile.source !== 'generated' || !profile.generator) throw new Error(`This project was created by the agent, but its framework files are missing (pom.xml, .mobile-agent/framework.json …). Let the agent put them back, then preview again.`);
    }
    const db = ctx.repo.load();
    if (profile.source !== 'generated' || !profile.generator) {
      // classes are generated from ALL cases in every project the agent writes into (a subset would drop the other
      // cases' tests on "Write": stale generated files are removed and merged blocks rewritten); "cannot be automated"
      // cases are disabled with the reason. The cases ticked only choose what the preview lists.
      const cloned = profile.source === 'cloned';
      const all = ctx.cases.load().cases;
      const analyses = Object.keys(all).map((k) => {
        const a = this.analyse(ctx, k);
        if (all[k].status === 'cannot-automate') a.cannotAutomate = all[k].statusNote || 'decided by a person';
        return a;
      });
      const style = this.styleFor(ctx.id);
      if (!style) throw new Error('The agent has not learned this framework\'s style yet. Open "Automation framework" and press "Read again".');
      // 0.10.18: without a learned test package and base class the scripts would land in wrong folders ("package ;", "extends null")
      if (!style.packages || !String(style.packages.tests || '').trim()) throw new Error('The agent could not learn where this project keeps its test classes (no test package found). Open "Automation framework", check the folder is the project with the tests, and press "Read again".');
      const scan = this.store.readJson(ctx.id, 'framework-scan.json');
      const gen = generateStyled({ style, root: fw.path, scan, analyses, repo: db, links: ctx.links, resolve: (p, sc) => ctx.repo.match(p, { screen: sc, db }), strictScreens: !cloned, ownFiles: CG.agentOwnedFiles(fw.path), otp: ctx.client.otp || null });   // files the agent wrote (unchanged) are its own in any project
      { const sel = new Set(keys); gen.cases = gen.cases.filter((c) => sel.has(c.key)); gen.unresolved = gen.unresolved.filter((u) => sel.has(u.caseKey)); }
      const issues = lint(gen.files);
      this.pendingGen = { clientId: ctx.id, root: fw.path, gen, keys, styled: true, cloned };
      // with "Team classes and suite" on, show the files as they will be after Write (team classes with the block)
      let shown = gen.files.map((f) => ({ path: f.path, content: f.content }));
      const fwCfg = ctx.client.framework || {};
      if (!cloned && (fwCfg.mergeIntoTeam || fwCfg.suiteFile)) {
        try {
          const dry = this.applyTeamMerge({ root: fw.path, gen }, fwCfg, { dryRun: true });
          shown = dry.files;
          gen.notes = gen.notes.filter((n) => !/^Existing team classes kept unchanged|^Suite registration:/.test(n));
          if (dry.merged.length) gen.notes.unshift(`Into the team's own classes (marked block; the team's code outside it is not changed): ${dry.merged.join('; ')}.`);
          if (dry.suite) gen.notes.unshift(`Registered in ${dry.suite.file} between marker comments.`);
        } catch (e) { gen.notes.unshift(`Team classes could not be previewed: ${e.message}. They are merged when you write.`); }
      }
      // which test class each selected case ends up in (a merged class is the team's)
      for (const c of gen.cases) {
        const base = String(c.testClass || '').split('.').pop();
        if (/AgentTest$/.test(base) && !shown.some((f) => f.path.endsWith(`/${base}.java`))) {
          const team = shown.find((f) => f.team && f.path.toLowerCase().endsWith(`/${base.replace(/AgentTest$/, 'Test').toLowerCase()}.java`));
          if (team) c.testClass = c.testClass.replace(/\.\w+$/, `.${team.path.split('/').pop().replace(/\.java$/, '')}`);
        }
      }
      // the selected cases' files first, then the rest
      const wanted = new Set(gen.cases.map((c) => String(c.testClass || '').split('.').pop()));
      shown.sort((a, b) => (wanted.has(b.path.split('/').pop().replace(/\.java$/, '')) ? 1 : 0) - (wanted.has(a.path.split('/').pop().replace(/\.java$/, '')) ? 1 : 0));
      return { styled: true, files: shown, review: this.previewReview(ctx, fw.path, shown), cases: gen.cases, lint: issues, unresolved: gen.unresolved,
        appends: gen.appends.map((a) => ({ file: a.file, label: a.label, entries: Object.entries(a.entries).map(([k, v]) => ({ key: k, value: v, missing: v === null })) })), notes: gen.notes,
        testDataKeys: [] };
    }
    // agent-created project: page objects and test classes are shared by many cases, so the code is always generated
    // from ALL of the client's cases (a subset would drop methods other test files use). The preview and the status
    // update cover only the selected cases. "Cannot be automated" cases are generated disabled, with the reason.
    const allCases = ctx.cases.load().cases;
    const analyses = Object.keys(allCases).map((k) => {
      const a = this.analyse(ctx, k);
      if (allCases[k].status === 'cannot-automate') a.cannotAutomate = allCases[k].statusNote || 'decided by a person';
      return a;
    });
    const gen = CG.generateScripts({ basePackage: profile.generator.basePackage, javaRoot: CG.javaRootFor(fw.path, profile.generator.basePackage), analyses, repo: db, links: ctx.links,
      resolve: (p, sc) => ctx.repo.match(p, { screen: sc, db }), clientLogin: this.clientLogin(ctx.id), otp: ctx.client.otp || null, frameworkVersion: frameworkVersionOf(fw.path) || 0 });
    const selected = new Set(keys);
    gen.cases = gen.cases.filter((c) => selected.has(c.key));
    gen.unresolved = gen.unresolved.filter((u) => selected.has(u.caseKey) || u.caseKey === 'login');
    const issues = lint(gen.files);
    this.pendingGen = { clientId: ctx.id, root: fw.path, gen, keys };
    return { files: gen.files.map((f) => ({ path: f.path, content: f.content })), review: this.previewReview(ctx, fw.path, gen.files), cases: gen.cases, lint: issues, unresolved: gen.unresolved,
      testDataKeys: Object.entries(gen.testData).map(([k, v]) => ({ key: k, missing: v === null })) };
  },

  async genWrite() {
    const p = this.pendingGen; if (!p || p.clientId !== this.activeId()) throw new Error('Please preview the code first.');
    const errors = lint(p.gen.files).filter((i) => i.level === 'error');
    if (errors.length) throw new Error(`The code breaks ${errors.length} rule(s) and was not written: ${errors[0].text}`);
    const reviewId = this.reviewSnapshot('rules', (p.styled ? `Generated ${p.keys.length} test case(s)` : `Generated ${p.keys.length} test case(s) — the classes of every test case are written again with them (they share page objects)`), (p.gen.cases || []).map((c) => c.id));
    if (p.styled) return { ...(await this.genWriteStyled(p)), reviewId };
    const profile = this.store.readJson(p.clientId, 'framework-profile.json') || {};
    const extra = [];
    const base = profile.generator.basePackage;
    const jr = CG.javaRootFor(p.root, base);   // D58: src/test/java for new standard projects, src/main/java for older ones
    const tdJava = path.join(p.root, ...jr.split('/'), ...base.split('.'), 'config', 'TestData.java');
    if (!fs.existsSync(tdJava)) extra.push({ path: `${jr}/${base.replace(/\./g, '/')}/config/TestData.java`, content: testDataJava(base).replace(/^\n/, '') });
    const written = CG.writeGenerated(p.root, [...extra, ...p.gen.files]);
    if (fs.existsSync(this.runtimeJar())) installRuntime(p.root, this.runtimeJar());
    // fingerprints for self-healing: merged, newest capture wins
    const fpPath = path.join(p.root, 'src', 'test', 'resources', 'healing', 'fingerprints.json');
    let fps = {}; try { fps = JSON.parse(fs.readFileSync(fpPath, 'utf8')); } catch { /* first time */ }
    Object.assign(fps, p.gen.fingerprints || {});
    fs.mkdirSync(path.dirname(fpPath), { recursive: true }); fs.writeFileSync(fpPath, JSON.stringify(fps, null, 1));
    const tdPath = path.join(p.root, 'src', 'test', 'resources', 'testdata', 'testdata.properties');
    fs.mkdirSync(path.dirname(tdPath), { recursive: true });
    const merged = CG.mergeTestData(fs.existsSync(tdPath) ? fs.readFileSync(tdPath, 'utf8') : '', p.gen.testData, { overwrite: p.gen.caseOwned });
    fs.writeFileSync(tdPath, merged.text);
    // 0.10.15: also every key the project's other tests read, so all of them can be filled in in that one file
    if (fs.existsSync(path.join(p.root, '.mobile-agent', 'framework.json'))) CG.syncTestDataKeys(p.root, { defaults: this.loginDefaults(p.clientId) });
    let compile = { ran: false };
    const d = this.lastDoctor || await doctor.diagnose({ toolsDir: this.toolsDir() });
    if (d.paths.maven) {
      compile = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Compiling the generated tests…' },
        async () => { const m = await this.mavenFor(p.root, { clientId: p.clientId }); const r = await doctor.run(d.paths.maven, ['-B', '-q', 'test-compile'], { cwd: m.cwd, timeout: 900000, env: m.env }); return { ran: true, ok: r.ok, output: r.ok ? '' : r.out.slice(-4000) }; });
    }
    const cs = new CaseStore(this.store.dir(p.clientId));
    new RunStore(this.store.dir(p.clientId)).recordAutomation(p.gen.cases);
    if (!compile.ran || compile.ok) {
      cs.recordGenerated(p.gen.cases.filter((c) => !c.draft).map((c) => c.key), p.gen.cases.filter((c) => c.draft).map((c) => c.key));
    }
    this.pendingGen = null;
    return { reviewId, written, testData: { added: merged.added, replaced: merged.replaced, conflicts: merged.conflicts }, compile, cases: p.gen.cases.map((c) => ({ id: c.id, draft: c.draft, method: c.method, testClass: c.testClass })) };
  },

  // ---------------------------------------------------------------- run tests (C29) + history (C30) + reports (C34) + dashboard (C35)
  /** D71: start the LambdaTest tunnel once and stop it again, so a person knows it works before a run. */
  async tunnelTest() {
    const ctx = this.genCtx(); const fw = ctx.client.framework; const cfg = ctx.client.cloud;
    if (!cfg || cfg.provider !== 'lambdatest') throw new Error('Connect LambdaTest first (Cloud devices page).');
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
    const t = LTTUNNEL.tunnelInfo(fw.path, { generated: profile.source === 'generated', toolsDir: this.toolsDir(), clientId: ctx.id });
    if (t.kind === 'none') return { ok: true, none: true };
    if (t.kind === 'agent') t.name = `${t.name}-${Date.now().toString(36).slice(-6)}`;   // 0.10.25: never blocks the next run's name
    const bad = LTTUNNEL.problem(t); if (bad) throw new Error(bad);
    const key = await this.cloudKey(ctx.id, cfg.provider);
    const log = path.join(ctx.dir, 'tunnel-test.log'); try { fs.unlinkSync(log); } catch { /* first test */ }
    const t0 = Date.now();
    const child = await LTTUNNEL.startTunnel({ exe: t.exe, name: t.name, user: cfg.username, key, logFile: log });
    try { child.kill(); } catch { /* gone */ }
    return { ok: true, name: t.name, seconds: Math.round((Date.now() - t0) / 1000), log };
  },

  async runPlan() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) return { noFramework: true };
    const scan = this.store.readJson(ctx.id, 'framework-scan.json') || {};
    const profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
    const generated = profile.source === 'generated';
    // framework v9: the steps to change the app's language are found in the captured screens and stored in the
    // project's config once (never over lines a person wrote), so the Run page can offer App language
    if (generated) this.storeLanguageSteps(ctx.id, fw.path);
    const opts = RUN.discoverRunOptions(fw.path, scan, { generated });
    const settings = this.store.readJson(ctx.id, 'run-settings.json') || {};
    const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
    let devices = [];
    if (d.paths.adb) {
      const r = await doctor.run(d.paths.adb, ['devices', '-l'], { timeout: 8000 });
      devices = r.out.split(/\r?\n/).slice(1).map((l) => /^(\S+)\s+(device|offline|unauthorized)\b(.*)$/.exec(l.trim())).filter(Boolean)
        .map((m) => ({ udid: m[1], state: m[2], model: ((/model:(\S+)/.exec(m[3]) || [])[1] || '').replace(/_/g, ' ') }));
    }
    const appium = await new Promise((resolve) => {
      const rq = http.get('http://127.0.0.1:4723/status', { timeout: 2500 }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(!!JSON.parse(b).value.ready); } catch { resolve(false); } }); });
      rq.on('error', () => resolve(false)); rq.on('timeout', () => { rq.destroy(); resolve(false); });
    });
    const map = new RunStore(ctx.dir).readMap(); const db = ctx.cases.load();
    // ready scripts, read from the project's code (C61) — the agent's record alone can be incomplete
    const index = SCRIPTS.createIndex(fw.path);
    const automated = Object.values(db.cases).filter((c) => c.status !== 'cannot-automate').map((c) => ({ c, s: SCRIPTS.scriptFor(index, map[c.key], c.id) }))
      .filter((x) => x.s.state === 'ready' || x.s.state === 'draft')   // 0.10.14: drafts too — they run on request
      .map(({ c, s }) => ({ key: c.key, id: c.id, draft: s.state === 'draft', categories: CATS.categoriesOf({ type: c.fields.type || c.fields.polarity || '', suites: Object.values(db.suites || {}).filter((x) => x.keys.includes(c.key)).map((x) => x.name) }), title: c.fields.title || c.fields.description || '', testClass: (map[c.key] && map[c.key].testClass && String(map[c.key].testClass).split('.').pop() === s.cls ? map[c.key].testClass : pkgOf(s.rel, s.cls)), method: s.method }));
    // D83: every @Test method in the project (team tests too), with the test case it automates when the agent knows it
    const byMethod = {}; for (const [k, m] of Object.entries(map)) if (m && m.testClass && db.cases[k]) byMethod[`${m.testClass}#${m.method}`] = { key: k, id: db.cases[k].id, title: db.cases[k].fields.title || db.cases[k].fields.description || '' };
    // otherwise a test case ID written in the test's description ("TC_09: …", as generated and many team tests do)
    const ids = Object.values(db.cases).filter((c) => c.id).sort((a, b) => String(b.id).length - String(a.id).length);
    const fromText = (txt) => { const c = txt && ids.find((x) => new RegExp(`(^|[^\\w-])${String(x.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(txt)); return c ? { key: c.key, id: c.id, title: c.fields.title || c.fields.description || '' } : null; };
    const projectTests = RUN.discoverTests(fw.path).map((c) => ({ ...c, methods: c.methods.map((m) => ({ ...m, tc: byMethod[`${c.cls}#${m.name}`] || fromText(m.description) })) }));
    const running = [...runManager.active.keys()].find((id) => id.startsWith(`${ctx.id}/`));
    // 0.10.14: drafts can run on request in projects the agent made (it adds core/RunDrafts.java when needed) or that already have the hook
    const draftsRunnable = fs.existsSync(path.join(fw.path, '.mobile-agent', 'framework.json')) || (() => { try { return /\.RunDrafts\s*$/m.test(fs.readFileSync(path.join(fw.path, ...RUN_DRAFTS_SERVICE.split('/')), 'utf8')); } catch { return false; } })();
    // 0.10.15: test data still to fill in (agent-made projects): the keys are created in testdata.properties, the values are the person's
    let testData = null;
    if (fs.existsSync(path.join(fw.path, '.mobile-agent', 'framework.json'))) {
      try {
        const td = CG.syncTestDataKeys(fw.path, { defaults: this.loginDefaults(ctx.id) }); const lines = fs.readFileSync(td.file, 'utf8').split(/\r?\n/);
        const empty = lines.map((l, i) => ({ m: /^\s*([^#!\s][^=:]*?)\s*[=:]\s*$/.exec(l), line: i + 1 })).filter((x) => x.m).map((x) => ({ key: x.m[1], line: x.line }));
        // 0.10.28: env:NAME values whose environment variable is not set here: the test would stop at that value mid-run
        const missingEnv = lines.map((l, i) => ({ m: /^\s*([^#!\s][^=:]*?)\s*[=:]\s*env:([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(l), line: i + 1 }))
          .filter((x) => x.m && !process.env[x.m[2]]).map((x) => ({ key: x.m[1], env: x.m[2], line: x.line }));
        testData = { file: path.relative(fw.path, td.file).replace(/\\/g, '/'), empty, missingEnv, added: td.added };
      } catch { /* not readable */ }
    }
    return { framework: fw.path, generated, draftsRunnable, testData, suites: opts.suites, projectTests, suiteProp: opts.suiteProp, props: opts.props, settings, devices, appium,
      cloud: await this.cloudSummary(ctx.id),
      tunnel: LTTUNNEL.tunnelInfo(fw.path, { generated, toolsDir: this.toolsDir(), clientId: ctx.id }),
      maven: !!d.paths.maven, environments: (ctx.client.environments || []).map((e) => e.name).filter(Boolean), automated: draftsRunnable ? automated : automated.filter((a) => !a.draft),
      categories: CATS.categoryList(automated.map((a) => ({ ...a, script: { state: 'ready' } }))), openReviews: new ReviewStore(ctx.dir).open(fw.path).length, running: running ? running.split('/')[1] : null };
  },

  /**
   * 0.10.30: "All languages": the same tests once per language stored in the config, one run after another (each run
   * waits for the one before, and for its automatic re-run). A cancelled run stops the rest. Returns the first run.
   */
  async runAllLanguages(a) {
    const ctx = this.genCtx(); const fw = (ctx.client.frameworks || [])[0];
    const scan = this.store.readJson(ctx.id, 'framework-scan.json') || {};
    const profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
    const opt = RUN.discoverRunOptions(fw.path, scan, { generated: profile.source === 'generated' }).props.find((p) => p.name === 'app.language');
    const langs = (opt && opt.options) || [];
    if (langs.length < 2) throw new Error('"All languages" needs the steps of at least 2 languages in the config (language.option.<name>).');
    const group = { id: `lang-${Date.now().toString(36)}`, langs };
    const one = (lang, i) => this.runStart({ ...a, props: { ...(a.props || {}), 'app.language': lang }, languageGroup: { ...group, lang, index: i } });
    const first = await one(langs[0], 0);
    const clientId = ctx.id;
    (async () => {
      const done = [{ lang: langs[0], id: first.id }];
      let prev = first;
      for (let i = 1; i < langs.length; i++) {
        const r = await this.runFinished(clientId, prev.id);
        if (!r || r.status === 'cancelled') { this.post({ type: 'notice', text: `All languages: stopped after ${done[done.length - 1].lang} (that run was cancelled).` }); return; }
        this.post({ type: 'notice', text: `All languages: ${langs[i]} next (${i + 1} of ${langs.length})…` });
        prev = await one(langs[i], i);
        done.push({ lang: langs[i], id: prev.id });
      }
      await this.runFinished(clientId, prev.id);
      const rs = new RunStore(this.store.dir(clientId));
      const line = done.map(({ lang, id }) => { const r = rs.get(id) || {}; const t = r.totals || {}; return `${lang}: ${r.status === 'passed' ? 'passed' : r.status === 'failed' ? `${t.failed || 0} of ${t.total || 0} failed` : r.status || 'not run'}`; }).join(' · ');
      this.post({ type: 'notice', text: `All languages done - ${line}. Each language is its own run under Runs; the dashboard compares them.` });
    })().catch((e) => this.post({ type: 'notice', text: `All languages stopped: ${e.message}` }));
    return first;
  },

  /** Resolves with the run record once a run (and the automatic re-run it started) has ended. */
  runFinished(clientId, id) {
    const rs = new RunStore(this.store.dir(clientId));
    return new Promise((resolve) => {
      const tick = () => {
        const r = rs.get(id);
        const busy = [...runManager.active.keys()].some((k) => k.startsWith(`${clientId}/`));
        if (r && r.status !== 'running' && !busy) resolve(r); else setTimeout(tick, 2000);
      };
      tick();
    });
  },

  async runStart({ mode, suiteFile, modules, caseKeys, props, confirmSensitive, tests: givenTests, retryOf, target, device: onDevice = null, tryIt = false, languageGroup = null }) {
    if (props && props['app.language'] === '*') return this.runAllLanguages({ mode, suiteFile, modules, caseKeys, props, confirmSensitive, tests: givenTests, target, device: onDevice, tryIt });
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    if ([...runManager.active.keys()].some((id) => id.startsWith(`${ctx.id}/`))) throw new Error('A run is already going for this client. Wait for it or stop it first.');
    const scan = this.store.readJson(ctx.id, 'framework-scan.json') || {};
    const profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
    const opts = RUN.discoverRunOptions(fw.path, scan, { generated: profile.source === 'generated' });
    // 0.10.30: a language the config has no steps for fails before a phone is started (not 20 s into the run)
    const askedLang = String((props || {})['app.language'] || '').trim();
    if (askedLang) {
      const known = ((opts.props.find((p) => p.name === 'app.language') || {}).options) || [];
      const plainName = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
      if (!known.some((k) => plainName(k) === plainName(askedLang))) {
        throw new Error(known.length ? `"${askedLang}" is not one of the app languages stored in the project (${known.join(', ')}). Choose one of those, or leave App language empty.` : `App language "${askedLang}" is set, but the project stores no language steps yet: capture the screen with the language list (Explore) and the agent stores them.`);
      }
    }
    const rs = new RunStore(ctx.dir); const map = rs.readMap();
    let tests = []; let names = []; let runSuiteFile = suiteFile; let chosenModules = null;
    if (mode === 'tests') {
      tests = (givenTests || []).filter((t) => /^[\w.$]+#\w+$/.test(t));
      if (!tests.length) throw new Error('No tests to run.');
      names = tests.map((t) => t.replace('#', '.'));
    } else if (mode === 'cases') {
      const keys = (caseKeys || []).filter((k) => map[k] && map[k].testClass && map[k].method);   // 0.10.14: drafts too (run on request)
      if (!keys.length) throw new Error('Choose at least one test case that has a script.');
      tests = keys.map((k) => `${map[k].testClass}#${map[k].method}`); names = tests.map((t) => t.replace('#', '.'));
    } else {
      const suite = opts.suites.find((x) => x.file === suiteFile);
      if (!suite) throw new Error('Choose a suite file.');
      names = suite.classes;
      // D83: only some of the suite's modules (<test> blocks): run a copy of the suite with just those, in target/ (the project's own files are not changed)
      const want = Array.isArray(modules) ? suite.modules.filter((m) => modules.includes(m.name)) : null;
      if (want && want.length < suite.modules.length) {
        if (!want.length) throw new Error('Choose at least one module of the suite.');
        chosenModules = want.map((m) => m.name); names = want.flatMap((m) => m.classes);
        if (opts.suiteFixed) {
          // the pom names its suite file itself, so Maven would ignore another one: run the modules' classes instead
          if (names.some((n) => /\(all tests/.test(n))) throw new Error('This project\'s pom.xml names its suite file itself, and these modules list whole packages — the agent cannot run just them. Run the whole suite, or choose tests under "Individual tests".');
          tests = [...new Set(names)];   // buildArgs: a test list wins over the suite file
        } else {
          const copyRel = `target/agent-suites/${path.basename(suite.file)}`;
          const copy = path.join(fw.path, ...copyRel.split('/'));
          fs.mkdirSync(path.dirname(copy), { recursive: true });
          fs.writeFileSync(copy, RUN.filterSuite(fs.readFileSync(path.join(fw.path, suite.file), 'utf8'), chosenModules));
          runSuiteFile = copyRel;
        }
      }
    }
    // 0.10.15: agent-made project — every test data key the tests read exists in testdata.properties (empty ones are listed to fill in)
    if (profile.source === 'generated' || fs.existsSync(path.join(fw.path, '.mobile-agent', 'framework.json'))) {
      try { const td = CG.syncTestDataKeys(fw.path, { defaults: this.loginDefaults(ctx.id) }); if (td.added.length) vscode.window.showInformationMessage(`Added ${td.added.length} test data key(s) to testdata.properties to fill in: ${td.added.slice(0, 6).join(', ')}${td.added.length > 6 ? ' …' : ''}`); } catch { /* the run goes on */ }
    }
    // 0.10.14: switched-off tests (DRAFT, @Test(enabled = false)) that were chosen run on request, through the RunDrafts hook — their code is not changed
    let draftsChosen = [];
    if (tests.length && (mode === 'tests' || mode === 'cases')) {
      const off = new Set(RUN.discoverTests(fw.path).flatMap((c) => c.methods.filter((m) => !m.enabled).map((m) => `${c.cls}#${m.name}`)));
      draftsChosen = tests.filter((t) => off.has(t));
      if (draftsChosen.length) this.ensureDraftHook(fw.path);
    }
    // what each selected test is about (its test case's title and module), and what a package wildcard contains
    const allCases = ctx.cases.load().cases; const texts = {};
    for (const [k, m] of Object.entries(map)) {
      const tc = allCases[k]; if (!tc || !m || !m.testClass) continue;
      const t = `${tc.fields.title || ''} ${tc.fields.module || ''} ${tc.fields.description || ''}`;
      texts[`${m.testClass}.${m.method}`] = `${texts[`${m.testClass}.${m.method}`] || ''} ${t}`;
      texts[m.testClass] = `${texts[m.testClass] || ''} ${t}`;
    }
    const classesOf = (pkg) => (scan.classes || []).filter((c) => c.type && (c.package === pkg || String(c.package || '').startsWith(`${pkg}.`)))
      .flatMap((c) => [`${c.package}.${c.type.name}`, ...(c.testMethodNames || []).map((mn) => `${c.package}.${c.type.name}.${mn}`), texts[`${c.package}.${c.type.name}`] || '']);
    const sensitive = RUN.sensitiveTests(names, { texts, classesOf });
    // agent-created project on a local phone: without the app package nothing can start, so say it now (MAA-013)
    if (profile.source === 'generated' && target !== 'cloud') {
      const cfgDir = path.join(fw.path, 'src', 'test', 'resources', 'config');
      const envName = String((props || {}).env || '').trim();
      const files = (() => { try { return fs.readdirSync(cfgDir).filter((f) => /\.properties$/.test(f) && (!envName || f === `${envName}.properties`)); } catch { return []; } })();
      const has = (k) => String((props || {})[k] || '').trim() || files.some((f) => new RegExp(`^\\s*${k.replace('.', '\\.')}\\s*=\\s*\\S`, 'm').test(fs.readFileSync(path.join(cfgDir, f), 'utf8')));
      if (files.length && !has('android.appPackage') && !has('ios.bundleId')) {
        throw new Error(`The app to test is not set: add the Android package (e.g. com.bank.app) in Clients & apps, or set android.appPackage in src/test/resources/config/${files[0]} — then run again.`);
      }
    }
    if (sensitive.length && !confirmSensitive) {
      const e = new Error(`These tests look like they may move money or change accounts: ${sensitive.slice(0, 6).join(', ')}${sensitive.length > 6 ? '…' : ''}. Tick "I confirm" to run them.`);
      e.sensitive = sensitive; throw e;
    }
    // cloud run: the login goes in as environment variables; agent-created projects also get -D settings (secrets as env: references)
    let cloud = null;
    if (target === 'cloud') {
      // 0.10.29: one device of a multi-device run replaces the client's device for this run only
      const cfg = onDevice && ctx.client.cloud ? { ...ctx.client.cloud, device: { ...(ctx.client.cloud.device || {}), ...onDevice } } : ctx.client.cloud;
      if (!cfg || !cfg.provider) throw new Error('No cloud device service is set up for this client. Open "Cloud devices" first.');
      const key = await this.cloudKey(ctx.id, cfg.provider);
      await this.checkCloudDevice(ctx.id, cfg, key);
      cloud = CLOUD.runSetup(cfg, key, { generated: profile.source === 'generated', teamMobile: teamReadsRunOverrides(fw.path), runName: `${ctx.client.name} - ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, platform: (props || {}).platform });
    }
    const allProps = { ...(props || {}), ...(cloud ? cloud.props : {}) };
    // framework v9: the language goes to Maven without accents (Español -> Espanol): the Windows command line can garble
    // them, and the framework matches names with or without accents
    if (allProps['app.language']) allProps['app.language'] = String(allProps['app.language']).normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (draftsChosen.length) allProps['maa.runDrafts'] = '*';   // only the tests named in -Dtest run, so * cannot switch on others
    // 0.10.30: test classes side by side on several cloud phones (framework v10 closes every thread's session)
    const phones = Math.min(3, Math.max(1, parseInt(allProps['maa.phones'], 10) || 1)); delete allProps['maa.phones'];
    let parallel = 0;
    if (phones > 1 && !cloud) this.post({ type: 'notice', text: 'Phones at once: a run on this computer uses one phone; the tests run one after another.' });
    else if (phones > 1 && (frameworkVersionOf(fw.path) || 0) < 10) this.post({ type: 'notice', text: 'Phones at once needs framework v10 in the project (update it when asked); this run uses one phone.' });
    else if (phones > 1) {
      if (tests.length) { allProps.parallel = 'classes'; allProps.threadCount = String(phones); parallel = phones; }
      else if (!opts.suiteFixed) {
        const src = path.join(fw.path, ...String(runSuiteFile).split('/'));
        const copyRel = `target/agent-suites/parallel-${path.basename(String(runSuiteFile))}`;
        const copy = path.join(fw.path, ...copyRel.split('/'));
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        fs.writeFileSync(copy, RUN.parallelSuite(fs.readFileSync(src, 'utf8'), phones));
        runSuiteFile = copyRel; parallel = phones;
      } else this.post({ type: 'notice', text: 'Phones at once: this project\'s pom.xml names its suite file itself, so the agent cannot run it on several phones; it runs on one.' });
    }
    if (cloud) { delete allProps['android.udid']; delete allProps['ios.udid']; }
    const tInfo = cloud && ctx.client.cloud.provider === 'lambdatest' ? LTTUNNEL.tunnelInfo(fw.path, { generated: profile.source === 'generated', toolsDir: this.toolsDir(), clientId: ctx.id }) : null;
    // 0.10.25: LambdaTest keeps a stopped tunnel's name taken for minutes ("already running"): the agent's own
    // projects get a fresh name per run (a team framework's name is the team's and stays)
    // 0.10.28: the agent's tunnel of the previous run is still open (kept for KEEP_TUNNEL_MS): this run uses it, no new start
    const keptTunnel = tInfo && tInfo.kind === 'agent' ? this.keptTunnel(ctx.id, (ctx.client.cloud || {}).username) : null;
    if (tInfo && tInfo.kind === 'agent') tInfo.name = keptTunnel ? keptTunnel.name : `${tInfo.name}-${Date.now().toString(36).slice(-6)}`;
    const tOn = LTTUNNEL.wanted(tInfo, (props || {})['mobile.lambdaTest.tunnel']);
    if (tOn && tInfo.kind === 'agent') Object.assign(allProps, { 'capability.lt:options.tunnel': 'true', 'capability.lt:options.tunnelName': tInfo.name });
    if (!tInfo || tInfo.kind !== 'team') delete allProps['mobile.lambdaTest.tunnel'];   // a team framework reads it (-Dmobile.lambdaTest.tunnel=false); others don't know it
    // 0.10.5: a run on this computer gets a device to watch (Appium + emulator started when needed, emulator window in front)
    if (!cloud && String(allProps['mobile.lambdaTest'] || '') !== 'true') {
      const app = ((ctx.client.projects || [])[0] || {}).apps ? (ctx.client.projects[0].apps[0] || {}) : {};
      await this.prepareLocalDevice(allProps['android.udid'], { appPackage: allProps['android.appPackage'] || app.androidPackage });
      // agent-made project: Appium's helper is already on the device, so each test session skips setting the device up again
      if (this.lastTune && this.lastTune.skipDeviceInit && profile.source === 'generated' && !('appium.skipDeviceInit' in allProps)) allProps['appium.skipDeviceInit'] = 'true';
    }
    // 0.10.28: an agent-made project on an older framework is offered the newer one (only files nobody changed)
    if (profile.source === 'generated') await this.offerFrameworkUpgrade(fw.path, ctx.id);
    if (allProps['app.language'] && (frameworkVersionOf(fw.path) || 0) < 9) {
      this.post({ type: 'notice', text: 'App language needs framework v9 in the project (update it when asked); this run goes on in the language the app opens with.' });
      delete allProps['app.language'];
    }
    // 0.10.28: framework v8 keeps ONE phone session for the whole run and resets the app (data cleared) before each
    // test, instead of a new cloud phone per test (20-30 s each). A person's own app.session in config or the run wins.
    if (profile.source === 'generated' && !String(allProps['app.session'] || '').trim() && (frameworkVersionOf(fw.path) || 0) >= 8
      && sessionSettingIsDefault(fw.path, allProps.env)) allProps['app.session'] = 'run';
    const args = RUN.buildArgs({ suiteFile: mode === 'cases' || mode === 'tests' ? null : runSuiteFile, suiteProp: opts.suiteProp, tests, props: allProps });
    if (!retryOf) this.store.writeJson(ctx.id, 'run-settings.json', { mode, suiteFile, modules: chosenModules, caseKeys, tests: mode === 'tests' ? tests : undefined, props, target: target === 'cloud' ? 'cloud' : 'local' });
    // 0.10.29: before anything starts - the last runs failed at login with the app's own error (another PIN attempt
    // may lock the test account), or the app's servers are not reachable from here (a local phone uses this network too)
    if (!retryOf) {
      // a run on a computer that is nearly out of memory gets stopped by Windows or makes the emulator freeze
      const freeMb = Math.round(require('os').freemem() / 1048576);
      if (freeMb < 900) this.post({ type: 'notice', text: `This computer has only ${freeMb} MB of free memory: close other programs (browsers, other IDE windows${target === 'cloud' ? '' : ', a second emulator'}) or the run may be stopped or slow.` });
      const trouble = INSIGHT.loginTrouble(rs.list());
      if (trouble) {
        const go = await vscode.window.showWarningMessage(trouble.text, { modal: true, detail: 'Press Run anyway only when you know the login works again.' }, 'Run anyway');
        if (go !== 'Run anyway') throw new Error(`Not run: ${trouble.text}`);
      }
      if (!tOn && target !== 'cloud') {
        const down = []; for (const h of tunnelServers(ctx.dir)) if (!(await reachable(h))) down.push(h);
        if (down.length) {
          const go = await vscode.window.showWarningMessage(`This computer cannot reach ${down.join(', ')} - the app used it in earlier runs. Is the VPN connected?`, { modal: true, detail: 'Without it the app usually stays on its first screen and every test fails. Connect the VPN, then press Run anyway (or Cancel).' }, 'Run anyway');
          if (go !== 'Run anyway') throw new Error(`${down.join(', ')} is not reachable from this computer (VPN off?). Nothing was run.`);
        }
      }
    }
    const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
    if (!d.paths.maven) throw new Error('Maven is not available. Open "Computer setup" and press "Download Maven".');
    const prep = await this.mavenFor(fw.path, { clientId: ctx.id });
    const env = prep.env;
    if (d.paths.sdk) { env.ANDROID_HOME = env.ANDROID_HOME || d.paths.sdk; env.ANDROID_SDK_ROOT = env.ANDROID_SDK_ROOT || d.paths.sdk; }
    if (cloud) Object.assign(env, cloud.env);
    const id = rs.newId(); const dir = rs.runDir(id);
    const run = { id, startedAt: new Date().toISOString(), status: 'running', mode, language: allProps['app.language'] ? String((props || {})['app.language'] || allProps['app.language']) : undefined, languageGroup: languageGroup || undefined, phones: parallel || undefined, suiteFile: mode === 'cases' || mode === 'tests' ? null : suiteFile, modules: chosenModules, drafts: draftsChosen.length || undefined, tests: [], selected: names, retryOf: retryOf || null, tryIt: tryIt || undefined,
      props: props || {}, command: `mvn ${args.join(' ')}`, framework: fw.path, sensitiveConfirmed: sensitive.length ? sensitive : null,
      target: cloud ? { kind: 'cloud', provider: ctx.client.cloud.provider, device: cloud.device, app: cloud.app } : { kind: 'local' } };
    // D66: the code this run used, so a failure can be compared with the last run where the test passed
    try { run.codeFiles = CODEHIST.snapshot(ctx.dir, dir, fw.path); } catch { /* history is optional */ }
    rs.save(run);
    const started = Date.now(); const key = `${ctx.id}/${id}`;
    const clientId = ctx.id;
    let finished; let tunnel = null; let tunnelLogFrom = 0; let runEnded = false;   // a kept tunnel's log also holds earlier runs: read from here
    try {
      // D61 / D71: LambdaTest tunnel. Team framework that starts one itself: the agent starts the project's LT.exe
      // first with the team's tunnel name. Agent-created project: the agent starts LT.exe and the run asks for it.
      if (tOn) {
        // 0.10.28: the app's servers seen in earlier runs must be reachable from here, or every test fails on the splash
        const down = [];
        for (const h of tunnelServers(ctx.dir)) if (!(await reachable(h))) down.push(h);
        if (down.length) {
          const go = await vscode.window.showWarningMessage(`This computer cannot reach ${down.join(', ')} - the app on the cloud phone used it in earlier runs, through the tunnel. Is the VPN connected?`, { modal: true, detail: 'Without it the app usually stays on its first screen and every test fails. Connect the VPN, then press Run anyway (or Cancel).' }, 'Run anyway');
          if (go !== 'Run anyway') throw new Error(`${down.join(', ')} is not reachable from this computer (VPN off?). Nothing was run.`);
        }
        const t = tInfo;
        if (keptTunnel) {
          this.keepTunnel(ctx.id, null);   // in use: no idle stop while this run goes
          tunnel = keptTunnel.child;
          run.tunnel = { name: t.name, kind: t.kind, reused: true, log: keptTunnel.log }; rs.save(run);
          try { tunnelLogFrom = fs.statSync(keptTunnel.log).size; } catch { /* no log */ }
        } else {
          const bad = LTTUNNEL.problem(t); if (bad) throw new Error(bad);
          this.post({ type: 'notice', text: `Starting the LambdaTest tunnel "${t.name}"…` });
          tunnel = await LTTUNNEL.startTunnel({ exe: t.exe, name: t.name, user: ctx.client.cloud.username, key: cloud.env.LT_ACCESS_KEY, logFile: path.join(dir, 'tunnel.log') });
          this.post({ type: 'notice', text: '' });
          run.tunnel = { name: t.name, kind: t.kind, log: path.join(dir, 'tunnel.log') }; rs.save(run);
        }
      }
      // 0.10.30: the tunnel stops in the middle of a run (Windows closes programs when memory runs out, the VPN drops):
      // say so at once, and the failures after that moment are put down to it
      if (tunnel && typeof tunnel.once === 'function') {
        tunnel.once('exit', () => {
          if (runEnded) return;
          const x = rs.get(id) || run; x.tunnelLost = new Date().toISOString(); rs.save(x); run.tunnelLost = x.tunnelLost;
          const freeMb = Math.round(require('os').freemem() / 1048576);
          this.post({ type: 'notice', text: `The LambdaTest tunnel stopped during the run (${new Date().toLocaleTimeString()}${freeMb < 1200 ? `, the computer has only ${freeMb} MB of free memory` : ''}): tests from now on cannot reach the servers behind the VPN. Stop the run and start it again (the agent starts a new tunnel).` });
        });
      }
      // 0.10.28: Maven offline first - it skips checking the internet for every library (about 10 s per run); a project
      // that still misses a library (first run, new dependency) runs again online straight away, before any test ran
      const mvnRun = (a) => runManager.start(key, { mvn: d.paths.maven, cwd: prep.cwd, args: a, env, logFile: path.join(dir, 'maven.log'), redact: cloud ? cloud.redact : [],
        onLines: (lines) => this.post({ type: 'runLog', clientId, id, lines: lines.slice(-200) }) });
      finished = (async () => {
        const first = await mvnRun(['-o', ...args]);
        if (first.cancelled || first.code === 0) return first;
        let out = ''; try { out = fs.readFileSync(path.join(dir, 'maven.log'), 'utf8'); } catch { /* none */ }
        if (!RUN.offlineMissing(out)) return first;
        this.post({ type: 'notice', text: 'Downloading what the project needs (first run after a change), then running…' });
        return mvnRun(args);
      })();
      // 0.10.5: a cloud run is watched live on the provider's dashboard (video, steps), opened in the browser
      if (cloud) { const url = CLOUD.provider(ctx.client.cloud.provider).dashboard; if (url) { run.watchUrl = url; rs.save(run); vscode.env.openExternal(vscode.Uri.parse(url)); } }
    } catch (e) {
      if (tunnel) try { tunnel.kill(); } catch { /* gone */ }
      this.post({ type: 'notice', text: '' });
      // the run could not start: never leave it "running" forever (MAA-005)
      Object.assign(run, { status: 'error', endedAt: new Date().toISOString(), durationMs: Date.now() - started, problem: `The run could not start: ${e.message}` });
      rs.save(run);
      throw new Error(`The run could not start: ${e.message}`);
    }
    finished.then(({ code, cancelled }) => {
      runEnded = true;
      // 0.10.28: the agent's own tunnel stays open for the next run (closed after KEEP_TUNNEL_MS without a run)
      if (tunnel && tInfo && tInfo.kind === 'agent' && tunnel.exitCode === null) this.keepTunnel(clientId, { child: tunnel, name: tInfo.name, user: (ctx.client.cloud || {}).username, log: run.tunnel && run.tunnel.log });
      else if (tunnel) try { tunnel.kill(); } catch { /* gone */ }
      const r = rs.get(id) || run;
      r.endedAt = new Date().toISOString(); r.durationMs = Date.now() - started; r.exitCode = code;
      const xml = path.join(prep.cwd, 'target', 'surefire-reports', 'testng-results.xml');
      let parsed = null;
      try { if (fs.statSync(xml).mtimeMs >= started - 2000) { parsed = RUN.parseTestngResults(fs.readFileSync(xml, 'utf8')); fs.copyFileSync(xml, path.join(dir, 'testng-results.xml')); } } catch { /* no results */ }
      if (parsed) { r.tests = parsed.tests; r.totals = parsed.totals; r.configFailures = parsed.config; }
      r.artifacts = RUN.collectArtifacts(prep.cwd, started);
      // D66: keep the healing records and failure screens with the run (target/ is wiped by the next "mvn clean")
      try { r.evidence = keepEvidence(prep.cwd, dir, started); } catch { /* nothing to keep */ }
      // 0.10.28: what the app itself said when a test failed (its error dialog), read from the saved screen
      try {
        for (const t of (r.tests || []).filter((x) => x.status === 'FAIL' && x.error)) {
          const dump = ((r.evidence || {}).dumps || []).filter((n) => n.startsWith(`${t.method}-`)).sort().pop();
          const said = dump && RUN.appMessage(fs.readFileSync(path.join(dir, 'dumps', dump), 'utf8'));
          if (said) t.error.appSaid = said;
        }
      } catch { /* no screens kept */ }
      r.status = cancelled ? 'cancelled' : !parsed ? 'error' : parsed.totals.failed || parsed.config.length ? 'failed' : parsed.totals.total ? 'passed' : 'error';
      if (r.status === 'error') {
        const tail = fs.readFileSync(path.join(dir, 'maven.log'), 'utf8').split(/\r?\n/).filter((l) => /ERROR|BUILD FAILURE|Exception/.test(l)).slice(0, 12).join('\n');
        r.problem = tail || 'The run ended without TestNG results. See the log.';
      }
      // 0.10.28: the app on the cloud phone could not reach a server through the tunnel (VPN off?): say so, by name
      try {
        if (run.tunnel && run.tunnel.log) {
          const all = fs.readFileSync(run.tunnel.log, 'utf8');
          const own = all.slice(tunnelLogFrom || 0);
          try { learnTunnelServers(ctx.dir, own); } catch { /* not kept */ }
          const hosts = RUN.tunnelUnreachable(own);
          if (r.tunnelLost && !hosts.length && r.status === 'failed') r.networkProblem = { hosts: [], tunnelLost: r.tunnelLost, text: `The LambdaTest tunnel stopped during the run (${new Date(r.tunnelLost).toLocaleTimeString()}), so the app on the cloud phone could no longer reach the servers behind the VPN. Failures after that moment are caused by it, not by the app or the scripts. Close other programs if memory is low, then run again.` };
          if (hosts.length) r.networkProblem = { hosts, text: `The app on the cloud phone could not reach ${hosts.map((h) => h.host).join(', ')} through the tunnel: this computer cannot reach it either. Connect the VPN (or the network those servers are on), then run again. Failures in this run are probably caused by that, not by the app or the scripts.` };
          else if (r.status === 'failed') {
            const slow = RUN.tunnelNoAnswer(own);
            if (slow.length) r.networkProblem = { hosts: slow, noAnswer: true, text: `The app's request(s) to ${slow.map((h) => h.host).join(', ')} reached the server through the tunnel but got no answer before the phone gave up (the app usually keeps showing a loading spinner). The server or its back-end was slow or not answering - check it (or try again later); the scripts are probably not the cause.` };
          }
        }
      } catch { /* no tunnel log */ }
      // framework v10: logins stopped after the app refused one (LoginGuard), and language checks learned in this run
      try { const g = path.join(prep.cwd, 'target', 'login-guard.txt'); if (fs.statSync(g).mtimeMs >= started - 2000) r.loginStopped = fs.readFileSync(g, 'utf8').trim(); } catch { /* no login refused */ }
      try {
        const L = LANGSTEPS.learn(prep.cwd, { since: started });
        if (L) {
          r.languageLearned = L.checks;
          this.post({ type: 'notice', text: `App language: learned what shows the app is in ${Object.entries(L.checks).map(([k, v]) => `${k} (${v.replace(/^text:/, '')})`).join(', ')} - stored in config/${L.files.join(', config/')}. The next runs check the switch with it.` });
        }
      } catch { /* nothing learned */ }
      r.failureGroups = INSIGHT.groupFailures(r); r.headline = INSIGHT.headline(r.failureGroups);
      // 0.10.29: a re-run of tests that failed before: those that pass now are unstable (marked in both runs)
      if (retryOf) { const prev = rs.get(retryOf); if (prev) { const u = INSIGHT.markUnstable(prev, r); if (u.length) rs.save(prev); } }
      r.linkedCases = rs.recordCaseResults(r);
      // learn which locator actually worked on the device (agent-created frameworks write target/locator-usage.json)
      try {
        const usage = path.join(prep.cwd, 'target', 'locator-usage.json');
        if (fs.statSync(usage).mtimeMs >= started - 2000) {
          const fps = JSON.parse(fs.readFileSync(path.join(prep.cwd, 'src', 'test', 'resources', 'healing', 'fingerprints.json'), 'utf8'));
          const nameToKey = {}; for (const [n, f] of Object.entries(fps)) if (f && f.repoKey) nameToKey[n] = f.repoKey;
          r.locatorLearning = new LocatorRepo(this.store.dir(clientId)).learnFromUsage(JSON.parse(fs.readFileSync(usage, 'utf8')), nameToKey, id);
        }
      } catch { /* no usage data (e.g. an existing framework) */ }
      // D82: this run's own Allure results (target/allure-results keeps earlier runs too) and its own HTML report
      try { if (r.artifacts && r.artifacts.allureResults) { const n = REPORT.keepAllureResults(path.join(prep.cwd, r.artifacts.allureResults), path.join(dir, 'allure-results'), started); if (n) r.allure = { results: n }; } } catch { /* none */ }
      try { this.makeRunReport(ctx, rs, r, prep.cwd); } catch { /* the run page still shows everything */ }
      // 0.10.29: the LambdaTest video of each failed test (this person's sessions in the run's time window)
      if (cloud && ctx.client.cloud.provider === 'lambdatest' && (r.tests || []).some((t) => t.status === 'FAIL')) {
        const VIDEO = require('./integrations/cloudVideo');
        VIDEO.sessionsFor({ username: ctx.client.cloud.username, key: cloud.env.LT_ACCESS_KEY, from: started, to: Date.now() })
          .then((list) => { const x = rs.get(id); if (x && VIDEO.attach(x, list)) { rs.save(x); try { this.makeRunReport(ctx, rs, x, prep.cwd); } catch { /* kept */ } } })
          .catch(() => { /* the video is a convenience */ });
      }
      rs.save(r);
      this.post({ type: 'runDone', clientId, clientName: ctx.client.name, id, status: r.status, totals: r.totals || null });
      // 0.10.28: every failed test failed because the phone session never started (no step ran, so nothing happened in the
      // app): run those once more by itself. Any other failure is a person's decision (a test may already have moved money).
      // 0.10.29: also failures that look like timing (element late / not found, the screen changed) - but never a failed
      // check, the app's own error, missing data, or a test that may move money or change an account
      const again = r.status === 'failed' && !retryOf ? INSIGHT.rerunCandidates(r) : [];
      if (again.length) {
        r.autoRetry = again; rs.save(r);
        this.post({ type: 'notice', text: `${again.length} test(s) failed in a way that is often timing - running them once more to tell unstable from broken…` });
        this.runStart({ mode: 'tests', tests: again, props: r.props || {}, confirmSensitive: !!r.sensitiveConfirmed, retryOf: id, target: r.target && r.target.kind === 'cloud' ? 'cloud' : 'local' })
          .catch((e) => this.post({ type: 'notice', text: `Could not run them again: ${e.message}` }));
      }
      if (r.allure) REPORT.generateAllure(path.join(dir, 'allure-results'), path.join(dir, 'allure')).then((file) => { if (!file) return; const x = rs.get(id); if (x) { x.allure = { ...(x.allure || {}), report: 'allure/index.html' }; rs.save(x); } });
    });
    return { id, command: run.command };
  },

  /** Run again only the tests that failed in an earlier run, with the same settings (retry policy is a person's choice). */
  async runRetryFailed({ id, confirmSensitive }) {
    const ctx = this.genCtx(); const rs = new RunStore(ctx.dir);
    const prev = rs.get(id); if (!prev) throw new Error('Run not found.');
    const failed = RUN.failedTests(prev);
    if (!failed.length) {
      // the run failed before any test (set-up): say why instead of "nothing to run" (MAA-013)
      const setup = (prev.configFailures || []).map((x) => (x.error && x.error.message) || '').filter(Boolean)[0];
      throw new Error(setup ? `No test failed — the run stopped during set-up, before the tests: ${setup} Fix that, then run the tests again.` : prev.problem ? `No test failed — the run itself did not work: ${prev.problem}` : 'That run has no failed tests to run again.');
    }
    return this.runStart({ mode: 'tests', tests: failed, props: prev.props || {}, confirmSensitive, retryOf: id, target: prev.target && prev.target.kind === 'cloud' ? 'cloud' : 'local' });
  },

  // ---------------------------------------------------------------- cloud devices (C42): LambdaTest, BrowserStack, Sauce Labs
  async cloudGet() {
    const ctx = this.genCtx();
    return { ...(await this.cloudSummary(ctx.id)), providers: Object.values(CLOUD.PROVIDERS).map((p) => ({ id: p.id, name: p.name, keyHelp: p.keyHelp, deviceHelp: p.deviceHelp, liveDevices: !!p.devices, env: p.env })), regions: CLOUD.SAUCE_REGIONS };
  },

  /** Save provider + username (the access key goes into VS Code secret storage) and check the login. */
  async cloudSave({ provider, username, accessKey, region, build }) {
    const ctx = this.genCtx(); CLOUD.provider(provider);
    const user = String(username || '').trim();
    if (!user) throw new Error('Enter your username for the cloud service.');
    if (/\s/.test(user)) throw new Error('The username cannot contain spaces.');
    const cl = this.store.get(ctx.id); const prev = cl.cloud || {};
    const same = prev.provider === provider;
    cl.cloud = { ...(same ? prev : {}), provider, username: user, build: String(build || '').trim().slice(0, 80) };
    if (provider === 'saucelabs') cl.cloud.region = CLOUD.SAUCE_REGIONS.includes(region) ? region : CLOUD.SAUCE_REGIONS[0]; else delete cl.cloud.region;
    const k = String(accessKey || '').trim();
    if (k) await this.context.secrets.store(CLOUD.secretKey(ctx.id, provider), k);
    // switched to another service: the old service's key is no longer used by anything, so it is not kept (MAA-009)
    if (!same && prev.provider) await this.context.secrets.delete(CLOUD.secretKey(ctx.id, prev.provider));
    this.store.save(cl);
    const key = await this.cloudKey(ctx.id, provider);
    const check = await CLOUD.checkLogin(cl.cloud, key);
    return { ...(await this.cloudSummary(ctx.id)), check };
  },

  async cloudCheck() {
    const ctx = this.genCtx(); const cfg = ctx.client.cloud;
    if (!cfg || !cfg.provider) throw new Error('Choose a cloud service and enter your login first.');
    return CLOUD.checkLogin(cfg, await this.cloudKey(ctx.id, cfg.provider));
  },

  /** Remove the cloud settings and the saved access key for this client. */
  async cloudForget() {
    const ctx = this.genCtx(); const cl = this.store.get(ctx.id);
    // every service's key for this client, not only the current one (MAA-009)
    for (const pid of Object.keys(CLOUD.PROVIDERS)) await this.context.secrets.delete(CLOUD.secretKey(ctx.id, pid));
    delete cl.cloud; this.store.save(cl);
    return this.cloudSummary(ctx.id);
  },

  async cloudDevices() {
    const ctx = this.genCtx(); const cfg = ctx.client.cloud;
    if (!cfg || !cfg.provider) throw new Error('Choose a cloud service and enter your login first.');
    return CLOUD.listDevices(cfg, await this.cloudKey(ctx.id, cfg.provider));
  },

  async cloudSetDevice({ device }) {
    const ctx = this.genCtx(); const cl = this.store.get(ctx.id);
    if (!cl.cloud) throw new Error('Choose a cloud service first.');
    const d = device || {}; const name = String(d.name || '').trim().slice(0, 80);
    if (!name) throw new Error('Enter or choose a device name.');
    const next = { name, platform: d.platform === 'ios' ? 'ios' : 'android', version: String(d.version || '').trim().slice(0, 20), real: d.real !== false };
    const chk = await this.cloudDeviceCheck(ctx.id, cl.cloud, await this.cloudKey(ctx.id, cl.cloud.provider), next);
    if (chk && !chk.ok && !chk.fix) throw new Error(chk.message);
    if (chk && chk.fix) next.name = chk.fix.name;
    cl.cloud.device = next;
    this.store.save(cl);
    return this.cloudSummary(ctx.id);
  },

  /** Upload the APK/IPA to the cloud service. The file leaves this computer, so a person confirms it, and it is recorded. */
  async cloudUpload() {
    const ctx = this.genCtx(); const cfg = ctx.client.cloud;
    if (!cfg || !cfg.provider) throw new Error('Choose a cloud service and enter your login first.');
    const p = CLOUD.provider(cfg.provider);
    const key = await this.cloudKey(ctx.id, cfg.provider);
    if (!key) throw new Error('Enter your access key first.');
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: `Upload to ${p.name}`, title: 'Choose the app build (APK for Android, IPA for iPhone)', filters: { 'App build': ['apk', 'ipa', 'aab'] } });
    if (!picked || !picked.length) return { cancelled: true };
    const file = picked[0].fsPath;
    const answer = await vscode.window.showWarningMessage(`Upload "${path.basename(file)}" to ${p.name}?`,
      { modal: true, detail: `The app build will be stored in the ${p.name} account "${cfg.username}" so its phones can install it. Only upload builds you are allowed to share with ${p.name}.` }, 'Upload the build');
    if (answer !== 'Upload the build') return { cancelled: true };
    const up = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Uploading ${path.basename(file)} to ${p.name}… (large apps take a few minutes)` },
      () => CLOUD.uploadApp(cfg, key, file));
    const cl = this.store.get(ctx.id);
    cl.cloud.apps = { ...(cl.cloud.apps || {}), [up.platform]: up };
    cl.cloud.uploads = [...(cl.cloud.uploads || []), { ...up, by: process.env.USERNAME || process.env.USER || 'user' }].slice(-30);
    this.store.save(cl);
    return { ...(await this.cloudSummary(ctx.id)), uploaded: up };
  },

  /** Use an app that is already in the cloud account (paste its lt://, bs:// or storage: id). */
  async cloudSetApp({ platform, appId }) {
    const ctx = this.genCtx(); const cl = this.store.get(ctx.id);
    if (!cl.cloud) throw new Error('Choose a cloud service first.');
    const id = String(appId || '').trim();
    if (!/^(lt:\/\/|bs:\/\/|storage:)[\w./:=-]+$/.test(id)) throw new Error('An app id looks like lt://APP123…, bs://abc123… or storage:1234-…. Copy it from the cloud service\'s app list.');
    const plat = platform === 'ios' ? 'ios' : 'android';
    cl.cloud.apps = { ...(cl.cloud.apps || {}), [plat]: { appId: id, file: '(id entered by hand)', platform: plat, at: new Date().toISOString() } };
    this.store.save(cl);
    return this.cloudSummary(ctx.id);
  },

  cloudDashboard() {
    const ctx = this.genCtx(); const cfg = ctx.client.cloud;
    if (!cfg || !cfg.provider) throw new Error('Choose a cloud service first.');
    vscode.env.openExternal(vscode.Uri.parse(CLOUD.provider(cfg.provider).dashboard));
    return true;
  },

  // ---------------------------------------------------------------- live app explorer + OTP link (C43)
  /** The test environment's OTP link, e.g. https://uat.example.com/fetch/otp/{mobile}. Not a secret (it is a QA endpoint). */
  otpSave({ url, field }) {
    const ctx = this.genCtx(); const cl = this.store.get(ctx.id);
    if (!String(url || '').trim()) { delete cl.otp; this.store.save(cl); return { otp: null }; }
    cl.otp = OTP.validateConfig({ url: String(url).trim(), field: String(field || 'otp').trim() || 'otp' });
    this.store.save(cl);
    return { otp: cl.otp };
  },

  /** Ask the OTP link for the login number's code. Only says whether a code came back - never shows it. */
  async otpTest() {
    const ctx = this.genCtx(); const login = ctx.answers.client.login;
    if (!login || !login.user) throw new Error('Save the client\'s login first (mobile number and PIN): open any test case that logs in and answer the login question.');
    const code = await OTP.fetchOtp(ctx.client.otp, login.user);
    return { ok: true, message: `The OTP link works: it returned a ${code.length}-digit code for ${login.user}.` };
  },

  /**
   * Log in on the chosen cloud phone (OTP from the link when set), walk the app read-only and record every screen.
   * Nothing is added to the repository until a person presses "Add to the locator repository".
   */
  async cloudExplore({ maxDepth }) {
    return this.cloudSession('Exploring the app', async ({ wd, analyze, dir, log, token, redact, before }) => before.concat(
      await EXPLORE.explore(wd, { analyze, dir, maxDepth: Math.min(4, Math.max(1, +maxDepth || 2)), log, stop: () => token.isCancellationRequested, redact })), { preLogin: true });
  },

  /**
   * Follow a given path (taps / typing) after logging in and record each screen on the way, e.g. a form filled with
   * test data up to its review screen. Never presses confirm/pay (EXPLORE.FINAL) - a person or the generated test does.
   * @param steps [{tap}|{type, value}|{record}|{back}]
   */
  async cloudRecordFlow({ steps, name, home, notHome, preLoginSteps, recover }) {
    if (!Array.isArray(steps) || !steps.length) throw new Error('Give the steps to follow.');
    // optional steps on the Login screen before logging in (e.g. open the language list) - nothing is typed there
    const preLogin = Array.isArray(preLoginSteps) && preLoginSteps.length
      ? ({ wd, analyze, dir, log }) => EXPLORE.recordFlow(wd, preLoginSteps, { analyze, dir, log, prefix: 'P' }) : false;
    return this.cloudSession(`Recording "${name || 'flow'}"`, async ({ wd, analyze, dir, log, redact, before }) =>
      before.concat(await EXPLORE.recordFlow(wd, steps, { analyze, dir, log, redact, home, notHome, recover: recover || [] })), { preLogin });
  },

  /**
   * Open an earlier recording (a folder of saved screens, e.g. screens/explore-…) so it can be checked and added
   * to the locator repository like a fresh one. Screen names come from the file names ("05_Transfer_to_bank.xml").
   */
  async exploreOpen({ dir }) {
    const ctx = this.genCtx();
    let folder = dir;
    if (!folder) {
      const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Open this recording',
        defaultUri: vscode.Uri.file(path.join(ctx.dir, 'screens')), title: 'Choose a folder of recorded screens (.xml)' });
      if (!picked || !picked.length) return { cancelled: true };
      folder = picked[0].fsPath;
    }
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error(`That recording folder is no longer there: ${folder}`);   // MAA-029
    const files = fs.readdirSync(folder).filter((f) => /\.xml$/i.test(f) && !f.startsWith('_')).sort();
    let index = []; try { index = JSON.parse(fs.readFileSync(path.join(folder, EXPLORE.INDEX_FILE), 'utf8')); } catch { index = []; }
    if (!files.length) throw new Error('That folder has no recorded screens (.xml files).');
    const analyze = await this.screenAnalyzer();
    const screens = [];
    for (const f of files) {
      const xmlFile = path.join(folder, f); const png = xmlFile.replace(/\.xml$/i, '.png');
      const listed = index.find((x) => x.file === f);   // real (e.g. Arabic) name from the recording's index
      const name = (listed && listed.name) || f.replace(/\.xml$/i, '').replace(/^\d+_/, '').replace(/_/g, ' ').trim() || 'Screen';
      // older recordings have no index: their file is named after the label tapped to open the screen (one level in)
      const fileLabel = /^\d+_/.test(f) ? f.replace(/\.xml$/i, '').replace(/^\d+_/, '').replace(/_/g, ' ').trim() : '';
      const guessed = fileLabel && !/^home( screen)?$/i.test(fileLabel) ? [fileLabel] : [];
      screens.push({ name, path: (listed && listed.path) || guessed, xmlFile, pngFile: fs.existsSync(png) ? png : null, analysis: await analyze(xmlFile) });
    }
    this.lastExplore = { dir: folder, at: new Date().toISOString(), screens };
    return Panel.prototype.handlers.exploreView.call(this);
  },

  /**
   * Record a path file (clients/<id>/flows/*.json): log in, follow its steps, record each screen, log out.
   * File: { name, steps, home?, notHome?, recover?, preLoginSteps? } - the steps format of cloudRecordFlow.
   */
  async flowRecordFile({ file }) {
    const ctx = this.genCtx();
    let f = file;
    if (!f) {
      const flows = path.join(ctx.dir, 'flows'); fs.mkdirSync(flows, { recursive: true });
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Record this path', defaultUri: vscode.Uri.file(flows),
        title: 'Choose a path file (.json) to follow on the cloud phone', filters: { 'Path file': ['json'] } });
      if (!picked || !picked.length) return { cancelled: true };
      f = picked[0].fsPath;
    }
    let flow; try { flow = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(`That path file could not be read: ${e.message}`); }
    if (!flow || !Array.isArray(flow.steps) || !flow.steps.length) throw new Error('That path file has no "steps". See USER_GUIDE section 4.2 for the format.');
    const name = flow.name || path.basename(f, '.json');
    const view = await Panel.prototype.handlers.cloudRecordFlow.call(this, { ...flow, name });
    return { ...view, flow: name };
  },

  /** Fill in screen and element names for the open recording from a name file (default: its _names.json). Nothing is saved yet. */
  async exploreNamesFile({ file }) {
    if (!this.lastExplore) throw new Error('Explore the app or open a recording first.');
    let f = file || path.join(this.lastExplore.dir, EXPLORE.NAMES_FILE);
    if (!file && !fs.existsSync(f)) {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Use these names', defaultUri: vscode.Uri.file(this.lastExplore.dir),
        title: `Choose a name file (${EXPLORE.NAMES_FILE})`, filters: { 'Name file': ['json'] } });
      if (!picked || !picked.length) return { cancelled: true };
      f = picked[0].fsPath;
    }
    let names; try { names = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(`That name file could not be read: ${e.message}`); }
    const view = Panel.prototype.handlers.exploreView.call(this);
    const r = EXPLORE.applyNames(view.screens, names);
    return { ...r, file: f, named: Object.keys(r.screens).length };
  },

  /** Write AUTOMATION_STATUS.md into the client's project: ready / draft (and what each needs) / cannot be automated. */
  /**
   * Start over: remove what generation added to this client's project (generated classes nobody edited, the lines
   * appended to properties files, .agent-new files) and set automated/draft cases back to "not automated".
   * Never touches the team's own files; asks first.
   */
  async generatedReset() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fw.path || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const ok = await vscode.window.showWarningMessage(`Start over for ${ctx.client.name}? The scripts the agent generated in ${fw.path} are removed (files a person edited are kept), the lines it added to the properties files are taken out again, and generated test cases go back to "not automated". The team's own files are not touched.`, { modal: true }, 'Start over');
    if (ok !== 'Start over') return { cancelled: true };
    const r = CG.resetGenerated(fw.path);
    const db = ctx.cases.load();
    const back = Object.values(db.cases).filter((c) => ['automated', 'draft', 'needs-review'].includes(c.status)).map((c) => c.key);
    if (back.length) ctx.cases.setStatus(back, 'not-automated', '');
    const rsx = new RunStore(ctx.dir);   // which test method automates which case: nothing any more
    fs.mkdirSync(rsx.dir, { recursive: true }); fs.writeFileSync(path.join(rsx.dir, 'automation.json'), '{}');
    this.pendingGen = null;
    this.scanAndSave(ctx.id, fw);
    return { ...r, casesReset: back.length };
  },

  /** Team integration settings (D40): merge generated tests into existing team classes; register them in a team suite. */
  teamIntegrationInfo() {
    const ctx = this.genCtx(); const fw = ctx.client.framework || {};
    const scan = this.store.readJson(ctx.id, 'framework-scan.json') || {};
    const suites = (scan.suites || []).map((s) => String(s.file || '').replace(/\\/g, '/')).filter((f) => f && !/AGENT\.Generated\.xml$/.test(f));
    return { merge: !!fw.mergeIntoTeam, suiteFile: fw.suiteFile || '', suites, generatedProject: ['generated', 'cloned'].includes(fw.sourceType) };
  },
  teamIntegrationSave({ merge, suiteFile }) {
    const ctx = this.genCtx(); const c = this.store.get(ctx.id);
    if (!c.framework) throw new Error('Upload or create this client\'s framework first.');
    const sf = String(suiteFile || '').trim().replace(/\\/g, '/');
    if (sf && !fs.existsSync(path.join(c.framework.path, ...sf.split('/')))) throw new Error(`The suite ${sf} is not in the project.`);
    c.framework.mergeIntoTeam = !!merge; if (sf) c.framework.suiteFile = sf; else delete c.framework.suiteFile;
    this.store.save(c);
    return Panel.prototype.handlers.teamIntegrationInfo.call(this);
  },

  async statusReport() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const list = Panel.prototype.handlers.casesList.call(this).cases;
    const keep = this.pendingGen;   // the report previews every case; the person's own preview stays the one "Write" uses
    let preview;
    try { preview = await Panel.prototype.handlers.genPreview.call(this, { keys: list.filter((c) => c.status !== 'cannot-automate').map((c) => c.key) }); } finally { this.pendingGen = keep; }
    const st = this.styleFor(ctx.id); const prof = this.store.readJson(ctx.id, 'framework-profile.json') || {};
    const dataFile = st && st.testData ? st.testData.file : prof.source === 'generated' ? 'src/test/resources/testdata/testdata.properties' : '';
    const r = buildStatusReport(list, preview, new Date(), dataFile);
    const file = path.join(fw.path, STATUS_FILE);
    fs.writeFileSync(file, r.text);
    vscode.workspace.openTextDocument(file).then((d) => vscode.window.showTextDocument(d), () => {});
    return { file, ready: r.ready, drafts: r.drafts, cannot: r.cannot };
  },

  exploreView() {
    const x = this.lastExplore; if (!x) return { screens: [] };
    return { dir: x.dir, at: x.at, screens: x.screens.map((s, i) => ({ i, name: s.name, path: s.path, elements: (s.analysis.elements || []).length,
      ready: EXPLORE_KEEP(s.analysis).length, items: EXPLORE_KEEP(s.analysis).map((e) => ({ label: e.label, kind: e.kind })), screenshot: s.pngFile && fs.existsSync(s.pngFile) ? `data:image/png;base64,${fs.readFileSync(s.pngFile).toString('base64')}` : null })) };
  },

  /** Add the explored screens' interactive elements (unique + stable locators only) to the locator repository. */
  /**
   * @param screens   new screen names by index
   * @param elements  { "<screen index>": { "<element label>": "<name to use>" | "" (= skip) } } — e.g. English names
   *                  for an Arabic UI so they match the test cases' wording, or skipping decoration and personal data.
   */
  exploreSave({ screens: names, elements: rename }) {
    const x = this.lastExplore; if (!x) throw new Error('Explore the app first.');
    const ctx = this.genCtx(); const db = ctx.repo.load(); let added = 0; let elements = 0; let skipped = 0;
    let paths = 0;
    for (const [i, s] of x.screens.entries()) {
      const name = (names && names[i]) || s.name;
      // how this screen is reached (labels tapped from Home; "P.." recordings start on the Login screen)
      if (ctx.repo.setScreenPath(db, name, s.path, /^P\d/.test(path.basename(s.xmlFile || '')) || /^log ?in$/i.test(String((s.path || [])[0] || '')) ? 'Login' : 'Home')) paths++;
      // labels are compared with spacing ignored: apps put line breaks inside labels ("طلب\n دفع"), people type them on one line
      const norm = (t) => String(t).replace(/\s+/g, ' ').trim();
      const r = new Map(Object.entries((rename && rename[i]) || {}).map(([k, v]) => [norm(k), v]));
      for (const el of EXPLORE_KEEP(s.analysis)) {
        const elName = r.has(norm(el.label)) ? String(r.get(norm(el.label)) || '').trim() : norm(el.label);
        if (!elName) { skipped++; continue; }
        elements++;
        // a text label keeps only its accessibility name: its visible text can hold personal data (a welcome with a name)
        const usable = el.locators.filter((q) => q.unique && q.stable && (el.kind !== 'Text' || q.strategy === 'accessibilityId'));
        for (const l of usable.slice(0, 2)) {
          if (ctx.repo.add(db, { name: elName, screen: name, platform: 'android', strategy: l.strategy, value: l.value, source: 'screen', fingerprint: fingerprintOf(s.analysis, el) }).added) added++;
        }
      }
    }
    ctx.repo.save(db);
    return { added, elements, skipped, screens: x.screens.length, paths };
  },

  runStop({ id }) {
    const ctx = this.genCtx();
    if (!runManager.cancel(`${ctx.id}/${id}`)) throw new Error('That run is not going.');
    return true;
  },

  runsList() {
    const ctx = this.genCtx();
    return new RunStore(ctx.dir).list().slice(0, 100).map((r) => ({ id: r.id, startedAt: r.startedAt, durationMs: r.durationMs, status: r.status, totals: r.totals || null,
      mode: r.mode, suiteFile: r.suiteFile, modules: r.modules || null, drafts: r.drafts || 0, selected: Array.isArray(r.selected) ? r.selected.length : Number(r.selected) || (r.tests || []).length, running: runManager.isRunning(`${ctx.id}/${r.id}`) }));
  },

  runDetail({ id }) {
    const ctx = this.genCtx(); const rs = new RunStore(ctx.dir);
    const r = rs.get(id); if (!r) throw new Error('Run not found.');
    let log = ''; try { log = fs.readFileSync(path.join(rs.runDir(id), 'maven.log'), 'utf8'); } catch { /* none */ }
    const db = ctx.cases.load();
    (r.tests || []).forEach((t) => { if (t.caseKey && db.cases[t.caseKey]) t.caseId = db.cases[t.caseKey].id; });
    return { ...r, running: runManager.isRunning(`${ctx.id}/${id}`), logTail: log.split(/\r?\n/).slice(-400).join('\n'), logLines: log.split(/\r?\n/).length };
  },

  /** Open a report file in the browser, or return a screenshot for the page. Only files inside the project. */
  async runArtifact({ id, file }) {
    const ctx = this.genCtx(); const r = new RunStore(ctx.dir).get(id); if (!r) throw new Error('Run not found.');
    const root = path.resolve(r.framework); const p = path.resolve(root, file);
    if (!p.startsWith(root + path.sep) || !fs.existsSync(p)) throw new Error('File not found in the project.');
    if (/\.(png|jpe?g)$/i.test(p)) return { image: `data:image/${/png$/i.test(p) ? 'png' : 'jpeg'};base64,${fs.readFileSync(p).toString('base64')}` };
    await vscode.env.openExternal(vscode.Uri.file(p));
    return { opened: true };
  },

  /** Open a test of the run plan's project at its line (the Individual tests list). */
  async runOpenTest({ file, line }) {
    const fw = this.genCtx().client.framework; if (!fw || !fs.existsSync(fw.path)) throw new Error('No project is connected.');
    const root = path.resolve(fw.path); const f = path.resolve(root, String(file));
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) throw new Error('File not found in the project.');
    const pos = new vscode.Position(Math.max(0, (Number(line) || 1) - 1), 0);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(f), { preview: false, selection: new vscode.Range(pos, pos) });
    return { file: path.relative(root, f), line: Number(line) || 1 };
  },

  /** D82: open the run's own HTML report in the browser (made now for runs from before 0.10.10). */
  async runReport({ id }) {
    const ctx = this.genCtx(); const rs = new RunStore(ctx.dir); const r = rs.get(id); if (!r) throw new Error('Run not found.');
    if (runManager.isRunning(`${ctx.id}/${id}`)) throw new Error('The run is still going — its report is made when it ends.');
    const p = path.join(rs.runDir(id), 'report.html');
    if (!fs.existsSync(p)) { this.makeRunReport(ctx, rs, r, null); rs.save(r); }
    await vscode.env.openExternal(vscode.Uri.file(p));
    return { opened: true };
  },

  /** D82: open the run's own Allure report; make it first if needed (needs the Allure command-line tool). */
  async runAllure({ id }) {
    const ctx = this.genCtx(); const rs = new RunStore(ctx.dir); const r = rs.get(id); if (!r) throw new Error('Run not found.');
    const dir = rs.runDir(id); let p = path.join(dir, 'allure', 'index.html');
    if (!fs.existsSync(p)) {
      if (!fs.existsSync(path.join(dir, 'allure-results'))) throw new Error('This run has no Allure results of its own (runs from before version 0.10.10, or a framework without Allure). Open the HTML report instead.');
      p = await REPORT.generateAllure(path.join(dir, 'allure-results'), path.join(dir, 'allure'));
      if (!p) throw new Error('The Allure report could not be made. Install the Allure command-line tool (npm install -g allure-commandline; it needs Java), then try again.');
      r.allure = { ...(r.allure || {}), report: 'allure/index.html' }; rs.save(r);
    }
    await vscode.env.openExternal(vscode.Uri.file(p));
    return { opened: true };
  },

  runOpenLog({ id }) {
    const ctx = this.genCtx(); const p = path.join(new RunStore(ctx.dir).runDir(id), 'maven.log');
    if (!fs.existsSync(p)) throw new Error('No log for this run.');
    vscode.window.showTextDocument(vscode.Uri.file(p));
    return true;
  },

  /** Numbers for the dashboard (C35). */
  dashboard() {
    const id = this.activeId(); if (!id) return { noClient: true };
    const dir = this.store.dir(id); const db = new CaseStore(dir).load(); const rs = new RunStore(dir);
    const cases = Object.values(db.cases);
    const byStatus = {}; cases.forEach((c) => { byStatus[c.status] = (byStatus[c.status] || 0) + 1; });
    const runs = rs.list();
    const recent = runs.slice(0, 15).reverse().map((r) => ({ id: r.id, at: r.startedAt, status: r.status, ...(r.totals || { total: 0, passed: 0, failed: 0, skipped: 0 }) }));
    // flaky = passed and failed in the last runs
    const hist = rs.caseResults(); const flaky = [];
    for (const [k, h] of Object.entries(hist)) { const last = h.slice(0, 6).map((x) => x.status); if (last.includes('PASS') && last.includes('FAIL') && db.cases[k]) flaky.push({ key: k, id: db.cases[k].id, pattern: last.join(' ') }); }
    const failingNow = Object.entries(hist).filter(([k, h]) => h[0] && h[0].status === 'FAIL' && db.cases[k]).map(([k, h]) => ({ key: k, id: db.cases[k].id, message: h[0].message }));
    // review 9 Dec: tests that are not linked to a test case (the team's own suites) count too — by class and method
    // a test linked to a test case is counted above from its case history; only when that history is missing, from the runs
    const caseOf = new Map(Object.entries(rs.readMap()).map(([key, v]) => [`${v.testClass}#${v.method}`, key]));
    const testHist = {};
    runs.filter((r) => r.status !== 'running' && (r.tests || []).length).slice(0, 6).forEach((r) => r.tests.forEach((t) => {
      const k = `${t.className}#${t.method}`; const ck = caseOf.get(k); if (ck && hist[ck]) return;
      (testHist[k] = testHist[k] || []).push({ status: t.status, message: t.error && t.error.message ? String(t.error.message).slice(0, 300) : '' });
    }));
    const nameOf = (k) => { const ck = caseOf.get(k); if (ck && db.cases[ck]) return db.cases[ck].id; const [c, m] = k.split('#'); return `${c.split('.').pop()}.${m}`; };
    for (const [k, h] of Object.entries(testHist)) {
      if (h[0].status === 'FAIL') failingNow.push({ key: k, id: nameOf(k), message: h[0].message });
      const st = h.map((x) => x.status); if (st.includes('PASS') && st.includes('FAIL')) flaky.push({ key: k, id: nameOf(k), pattern: st.join(' ') });
    }
    const repo = new LocatorRepo(dir).load(); const els = Object.values(repo.elements);
    const bySource = {}; els.forEach((e) => e.strategies.forEach((st) => { bySource[st.source] = (bySource[st.source] || 0) + 1; }));
    let healing = { total: 0, auto: 0, approval: 0, approved: 0, rejected: 0, pending: 0 };
    const fw = this.store.get(id).framework; const hdir = fw && path.join(fw.path, 'target', 'healing');
    if (hdir && fs.existsSync(hdir)) {
      for (const f of fs.readdirSync(hdir).filter((x) => x.endsWith('.json'))) {
        try { const h = JSON.parse(fs.readFileSync(path.join(hdir, f), 'utf8')); healing.total++; if (h.decision === 'AUTO_RETRY') healing.auto++; if (h.decision === 'NEEDS_APPROVAL') healing.approval++; healing[h.status] = (healing[h.status] || 0) + 1; } catch { /* skip */ }
      }
    }
    const last = runs.find((r) => r.totals);
    return { cases: cases.length, byStatus, statuses: STATUSES, runs: runs.length, recent, last: last ? { id: last.id, at: last.startedAt, status: last.status, totals: last.totals } : null,
      flaky, failingNow: failingNow.slice(0, 20), locators: { elements: els.length, bySource, broken: els.reduce((n, e) => n + e.strategies.filter((x) => x.broken).length, 0) }, healing,
      health: require('./run/health').health(runs) };
  },

  /** House style of an existing framework: what was learned, and the few things a person may change. */
  styleGet() {
    const id = this.activeId(); if (!id) throw new Error('Create or choose a client first.');
    return { learned: this.store.readJson(id, 'style.json'), effective: this.styleFor(id), overrides: this.store.readJson(id, 'style-overrides.json') || {} };
  },

  styleSave({ loginStatement, testsPackage, defaultGroup }) {
    const id = this.activeId(); if (!id) throw new Error('Create or choose a client first.');
    const o = this.store.readJson(id, 'style-overrides.json') || {};
    if (loginStatement !== undefined) {
      const v = String(loginStatement).trim();
      if (v && !/^[A-Za-z_$][\w$.]*\s*\([\s\S]*\)\s*;?$/.test(v)) throw new Error('The login call must be one Java method call, for example Consumerlogin(DataDriven.getUserByStatus("SY1"), DataDriven.getUserPinByStatus("SY1"));');
      if (/"\d{4,}"/.test(v) || /(pin|password|otp)\s*[=:]\s*"/i.test(v)) throw new Error('The login call looks like it contains a real number or PIN. Use your framework\'s data lookup (for example DataDriven...) instead of the value itself.');
      o.loginStatement = v;
    }
    if (testsPackage !== undefined) { const v = String(testsPackage).trim(); if (v && !/^[a-z_][\w]*(\.[A-Za-z_][\w]*)*$/.test(v)) throw new Error('That is not a Java package name.'); o.testsPackage = v || undefined; }
    if (defaultGroup !== undefined) o.defaultGroup = String(defaultGroup).trim() || undefined;
    this.store.writeJson(id, 'style-overrides.json', o);
    return this.handlers.styleGet.call(this);
  },

  locatorsList() {
    const ctx = this.genCtx(); const db = ctx.repo.load();
    const elements = Object.values(db.elements).sort((a, b) => (a.screen + a.name).localeCompare(b.screen + b.name));
    const pkg = IDS.appPackageOf(elements.flatMap((e) => (e.strategies || []).map((s) => s.value)));
    // ids are shown the way the team writes them (without "<app package>:id/"); the full form stays for XPath
    const shown = elements.map((e) => ({ ...e, strategies: (e.strategies || []).map((s) => ({ ...s, shown: IDS.display(s.strategy, s.value, pkg) })) }));
    return { elements: shown, sources: SOURCES, appPackage: pkg };
  },

  /** Download the locator repository (CSV for Excel, or JSON) to a place the person chooses. */
  async locatorsExport({ format = 'csv' } = {}) {
    const ctx = this.genCtx(); const L = Panel.prototype.handlers.locatorsList.call(this);
    const json = format === 'json';
    const name = `${ctx.id}-locators-${new Date().toISOString().slice(0, 10)}.${json ? 'json' : 'csv'}`;
    const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), 'Downloads', name)), filters: json ? { JSON: ['json'] } : { 'CSV (Excel)': ['csv'] }, saveLabel: 'Download' });
    if (!uri) return { cancelled: true };
    const rows = []; for (const e of L.elements) (e.strategies || []).forEach((s, i) => rows.push({ screen: e.screen, element: e.name, field: e.field || '', rank: i + 1, platform: s.platform, strategy: s.strategy, locator: s.shown, source: SOURCES[s.source] || s.source || '', workedOnDevice: s.device ? s.device.worked : '', didNotMatch: s.device ? s.device.didNotMatch || 0 : '' }));
    const q = (v) => (/[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const cols = ['screen', 'element', 'field', 'rank', 'platform', 'strategy', 'locator', 'source', 'workedOnDevice', 'didNotMatch'];
    fs.writeFileSync(uri.fsPath, json ? JSON.stringify({ client: ctx.client.name, appPackage: L.appPackage || '', exportedAt: new Date().toISOString(), locators: rows }, null, 1)
      : `﻿${[cols.join(','), ...rows.map((r) => cols.map((c) => q(r[c])).join(','))].join('\r\n')}\r\n`);
    return { file: uri.fsPath, rows: rows.length };
  },

  locatorsImport() {
    const ctx = this.genCtx(); const scan = this.store.readJson(ctx.id, 'framework-scan.json');
    if (!scan) throw new Error('No framework has been read for this client yet.');
    return { added: ctx.repo.importFromScan(scan.locators.rows, { classPrefix: scan.conventions && scan.conventions.naming && scan.conventions.naming.classPrefix }) };
  },

  locatorRemove({ key, index }) { this.genCtx().repo.removeStrategy(key, index); return true; },

  // ---------------------------------------------------------------- screen analyzer (C18–C20)
  async screenCapture({ udid, cloud }) {
    const ctx = this.genCtx();
    if (cloud) {   // 0.10.5: the cloud phone opened from the Screen analyzer
      const cs = this.cloudScreen;
      if (!cs || cs.closed || cs.clientId !== ctx.id) throw new Error('The cloud phone is not open. Press "Start the cloud phone" first.');
      const res = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Capturing the screen of the ${cs.provider} phone…` }, () => cs.capture());
      this.lastCapture = res;
      return res;
    }
    const d = this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() });
    const server = d.checks.find((c) => c.key === 'appiumServer');
    if (server.status !== 'ok') throw new Error('Appium is not running. Open "Computer setup" and press "Start Appium", then try again.');
    const device = udid || ((d.devices.find((x) => x.state === 'device') || {}).id);
    if (!device) throw new Error('No phone or emulator is connected. Start an emulator or connect a phone (see Computer setup).');
    if (!d.paths.java) throw new Error('Java was not found (see Computer setup).');
    const dir = path.join(ctx.dir, 'screens');
    const name = `screen-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    const jar = this.runtimeJar();
    if (!fs.existsSync(jar)) throw new Error('The agent\'s runtime file is missing from the extension. Please reinstall the extension.');
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Capturing the screen of ${device}… (the first time can take a minute)` },
      () => doctor.run(d.paths.java, ['-jar', jar, 'capture', 'http://127.0.0.1:4723', dir, name, 'android', device], { timeout: 300000 }));
    let res; try { res = JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch { throw new Error(`Capture failed: ${r.out.slice(-600)}`); }
    if (res.error) throw new Error(res.error);
    res.screenshot = `data:image/png;base64,${fs.readFileSync(res.screenshotFile).toString('base64')}`;
    res.device.udid = device;
    this.lastCapture = res;
    return res;
  },

  // ---------------------------------------------------------------- Screen analyzer on a cloud phone (0.10.5)
  /** Whether this client can use a cloud phone in the Screen analyzer, and the open session if any. */
  screenCloudInfo() {
    const ctx = this.genCtx(); const cfg = ctx.client.cloud || {};
    const p = cfg.provider ? CLOUD.provider(cfg.provider) : null;
    const dev = cfg.device || {}; const plat = dev.platform === 'ios' ? 'ios' : 'android';
    const appId = ((cfg.apps || {})[plat] || {}).appId || '';
    const open = this.cloudScreen && !this.cloudScreen.closed && this.cloudScreen.clientId === ctx.id ? this.cloudScreen.info() : null;
    return { configured: !!p, provider: p ? p.name : '', device: dev.name ? { name: dev.name, version: dev.version || '', platform: plat } : null, appId, ready: !!(p && dev.name && appId), session: open };
  },

  /** Start the client's uploaded app on the chosen cloud phone (a person confirms: it uses cloud minutes). */
  async screenCloudStart() {
    const ctx = this.genCtx(); const cfg = ctx.client.cloud;
    if (this.cloudScreen && !this.cloudScreen.closed) {
      if (this.cloudScreen.clientId === ctx.id) return { info: Panel.prototype.handlers.screenCloudInfo.call(this), cap: await Panel.prototype.handlers.screenCapture.call(this, { cloud: true }) };
      await this.cloudScreen.close('another client');
    }
    if (!cfg || !cfg.provider) throw new Error('Set up a cloud device service first (Cloud devices page).');
    const p = CLOUD.provider(cfg.provider);
    const key = await this.cloudKey(ctx.id, cfg.provider);
    if (!key) throw new Error(`Enter your ${p.name} access key first (Cloud devices page).`);
    await this.checkCloudDevice(ctx.id, cfg, key);
    const { hub, capabilities } = CLOUD.sessionCapabilities(cfg, { name: `Screen analyzer - ${ctx.client.name || ctx.id}` });
    const ok = await vscode.window.showInformationMessage(`Open ${ctx.client.name}'s app on a ${p.name} phone (${cfg.device.name})?`, { modal: true,
      detail: `It uses your ${p.name} minutes and one of your parallel sessions until you press "Stop the cloud phone". It is closed by itself after 5 minutes without an action. Starting takes 1–3 minutes.` }, 'Start the phone');
    if (ok !== 'Start the phone') return { cancelled: true };
    const analyze = await this.screenAnalyzer();
    const wd = new WebDriver(hub, { user: cfg.username, key });
    let tun = null;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Starting the ${p.name} phone (${cfg.device.name}) and installing the app… (1–3 minutes)` },
      async (progress) => {
        // 0.10.29: the app may need the company network (VPN) through the LambdaTest tunnel, as in runs
        tun = await this.sessionTunnel(ctx, cfg, key, (m) => progress.report({ message: m }));
        if (tun) Object.assign(capabilities['lt:options'] = capabilities['lt:options'] || {}, { tunnel: true, tunnelName: tun.name });
        try { await wd.start(capabilities); } catch (e) { if (tun) tun.done(); throw e; }
      });
    const cs = new CLOUDSCREEN.CloudScreen({ wd, analyze, dir: path.join(ctx.dir, 'screens'), device: { name: cfg.device.name, version: cfg.device.version || '', platform: capabilities.platformName }, provider: p.name,
      onClose: (reason) => {
        if (tun) { tun.done(); tun = null; }
        if (this.cloudScreen === cs) this.cloudScreen = null;
        if (reason === 'idle') vscode.window.showInformationMessage(`The ${p.name} phone was closed after 5 minutes without an action, so it stops using your minutes. Start it again on the Screen analyzer page when needed.`);
        if (this.view) this.post({ type: 'cloudScreenClosed', reason });
      } });
    cs.clientId = ctx.id;
    this.cloudScreen = cs;
    // the app needs a moment after the session starts before its first screen is drawn
    await new Promise((r) => setTimeout(r, 3000));
    const cap = await Panel.prototype.handlers.screenCapture.call(this, { cloud: true });
    return { info: Panel.prototype.handlers.screenCloudInfo.call(this), cap };
  },

  async screenCloudStop() {
    if (this.cloudScreen) await this.cloudScreen.close('stopped');
    this.cloudScreen = null;
    if (this.lastCapture && this.lastCapture.cloud) this.lastCapture.sessionClosed = true;
    return Panel.prototype.handlers.screenCloudInfo.call(this);
  },

  /** The client's app builds (<client folder>/apps/*.apk) for the Screen analyzer, newest first. */
  screenApps() {
    const ctx = this.genCtx(); const dir = path.join(ctx.dir, 'apps');
    fs.mkdirSync(dir, { recursive: true });
    return { dir, apps: APPINSTALL.listApps(dir) };
  },

  /** Open the client's apps folder, so a build can be copied in. */
  screenAppsFolder() {
    const { dir } = Panel.prototype.handlers.screenApps.call(this);
    vscode.env.openExternal(vscode.Uri.file(dir));
    return { dir };
  },

  /**
   * Install an app build on the connected phone/emulator and open it (D49). `file` from the apps folder, or chosen here.
   * The app's data on the device is kept (-r) and its permissions granted (-g); a person confirms first.
   */
  async screenInstall({ file, udid }) {
    const ctx = this.genCtx();
    let f = file;
    if (!f) {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Install this build', title: 'Choose the Android app build (.apk)', filters: { 'Android app build': ['apk'] } });
      if (!picked || !picked.length) return { cancelled: true };
      f = picked[0].fsPath;
    }
    const info = APPINSTALL.apkInfo(f);
    // a build chosen elsewhere is kept in the client's apps folder too, so it is listed here next time
    const appsDir = path.join(ctx.dir, 'apps'); const kept = path.join(appsDir, path.basename(f));
    if (path.resolve(path.dirname(f)) !== path.resolve(appsDir)) {
      fs.mkdirSync(appsDir, { recursive: true });
      let same = false; try { same = fs.statSync(kept).size === fs.statSync(f).size; } catch { same = false; }
      if (!same) await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Adding ${path.basename(f)} to ${ctx.client.name}'s apps folder…` }, () => fs.promises.copyFile(f, kept));
      f = kept;
    }
    const d = this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() });
    const device = udid || ((d.devices.find((x) => x.state === 'device') || {}).id);
    if (!device) throw new Error('No phone or emulator is connected. Start an emulator or connect a phone (see Computer setup), then install again.');
    const answer = await vscode.window.showWarningMessage(`Install ${info.package} ${info.versionName} on ${device}?`,
      { modal: true, detail: `From ${path.basename(f)}. If the app is already on the device it is updated and its data (login, settings) is kept. The app is opened afterwards.` }, 'Install the app');
    if (answer !== 'Install the app') return { cancelled: true };
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing ${path.basename(f)} on ${device}… (large apps take a few minutes)` },
      () => APPINSTALL.installApk({ adb: d.paths.adb, device, file: f, run: doctor.run }));
    // remember which app this client tests, when it was not set yet
    const c = this.store.get(ctx.id);
    const app = c.projects && c.projects[0] && c.projects[0].apps && c.projects[0].apps[0];
    if (app && !app.androidPackage) { app.androidPackage = r.package; this.store.save(c); }
    this.fillAppIdInProject(ctx.id);
    // 0.10.16 (D87): the new build opens faster from now on (animations off, compiled ahead of time when Android allows it)
    this.speedMemo = this.speedMemo || {};
    SPEED.tuneDevice(doctor.run, d.paths.adb, device, { appPackage: r.package, memo: this.speedMemo }).catch(() => {});
    return { ...r, device, file: f, apps: APPINSTALL.listApps(appsDir) };
  },

  /**
   * A person's action on the device from the Screen analyzer (D51): tap an element (index) or a point (x, y, device
   * pixels), type text, Back, Enter, scroll. Taps on confirm/pay/send-like elements are confirmed first. The panel
   * captures the screen again afterwards. Typed text is not logged or returned.
   */
  /** 0.10.17 (D89): an action on the device; while recording, it also becomes a step of the chosen test case. */
  async screenAction(args) {
    const cap = this.lastCapture;
    // 0.10.29: a check ("… is shown") is a step only: nothing happens on the device
    if (args && args.kind === 'check') {
      if (!this.recording) throw new Error('Checks are added while recording: press Record first.');
      const el = cap && (cap.elements || []).find((e) => e.index === Number(args.index));
      if (!el) throw new Error('That element is not on the last capture. Capture the screen again.');
      const s = REC.recordStep({ kind: 'check', el, name: args.name, screen: args.screen });
      if (s && !cap.cloud) { try { s.fingerprint = fingerprintOf(cap, el); } catch { /* optional */ } }
      if (s) this.recording.steps.push(s);
      return { done: 'check', recording: this.recordingView() };
    }
    const r = await Panel.prototype.handlers.screenActionRun.call(this, args);
    if (r && !r.cancelled && this.recording) {
      const R = this.recording; const a = args || {};
      let el = null;
      if (a.kind === 'tap' && cap) {
        el = a.index !== undefined && a.index !== null ? (cap.elements || []).find((e) => e.index === Number(a.index)) : DEVACT.elementAt(cap.elements, Number(a.x), Number(a.y));
        if (el) R.lastField = { el, name: a.name, screen: a.screen };
      }
      const field = a.kind === 'type' ? R.lastField : null;
      const s = REC.recordStep({ kind: a.kind, el: a.kind === 'type' ? (field && field.el) : el, name: a.kind === 'type' ? (field && field.name) : a.name,
        screen: a.kind === 'type' && field ? field.screen : a.screen, text: a.text });
      if (s && el && cap && !cap.cloud) { try { s.fingerprint = fingerprintOf(cap, el); } catch { /* optional */ } }
      if (s) R.steps.push(s);
    }
    return { ...(r || {}), recording: this.recordingView() };
  },

  /** 0.10.17 (D89): start recording the steps of a test case from the Screen analyzer. */
  async recordStart({ caseKey, cloud, newCase }) {
    const ctx = this.genCtx();
    // 0.10.29: a manual tester records a brand-new test: the test case is made first (REC_01, REC_02 ...)
    if (newCase) {
      const title = String(newCase).trim().slice(0, 160); if (!title) throw new Error('Give the new test a name.');
      const n = Object.keys(ctx.cases.load().cases).filter((k) => /^REC_\d+/.test(k)).length + 1;
      [caseKey] = require('./lab/handlers').addCases(ctx, [{ key: `REC_${String(n).padStart(2, '0')}`, id: '', idGenerated: true, fields: { title, steps: '', expected: '', type: 'Regression', module: 'Recorded' }, extra: {}, steps: [], hash: `rec-${Date.now()}` }], 'Recorded by a tester');
    }
    const tc = ctx.cases.load().cases[caseKey]; if (!tc) throw new Error('Choose the test case to record the steps for.');
    // 0.10.18: Record gets the device ready by itself - emulator and Appium started when needed, the app opened
    if (!cloud) {
      const app = ((ctx.client.projects || [])[0] || {}).apps ? (ctx.client.projects[0].apps[0] || {}) : {};
      const device = await this.prepareLocalDevice(null, { appPackage: app.androidPackage });
      const d = this.lastDoctor;
      if (device && d && d.paths.adb && app.androidPackage && /^[\w.]+$/.test(app.androidPackage)) {
        const top = await doctor.run(d.paths.adb, ['-s', device, 'shell', 'dumpsys', 'window'], { timeout: 20000 });
        const focus = (/mCurrentFocus=[^\r\n]*/.exec(top.out) || [''])[0];
        if (!focus.includes(`${app.androidPackage}/`)) {
          const o = await doctor.run(d.paths.adb, ['-s', device, 'shell', 'monkey', '-p', app.androidPackage, '-c', 'android.intent.category.LAUNCHER', '1'], { timeout: 60000 });
          if (!o.ok || /No activities found|monkey aborted/i.test(o.out)) throw new Error(`The app ${app.androidPackage} is not on the device. Install it first (Screen analyzer → "Install an app build").`);
          await new Promise((ok) => setTimeout(ok, 4000));   // the splash screen
        }
      } else if (device && !app.androidPackage) {
        vscode.window.showInformationMessage('The app to test is not set for this client: open it on the device yourself (Clients & apps → Android app package makes Record open it).');
      }
    }
    this.recording = { caseKey, caseId: tc.id, title: tc.fields.title || tc.fields.description || '', steps: [], startedAt: new Date().toISOString(), lastField: null, created: !!newCase };
    return this.recordingView();
  },
  recordState() { return this.recordingView(); },
  recordDrop({ i }) { if (this.recording) this.recording.steps.splice(Number(i), 1); return this.recordingView(); },
  recordDiscard() {
    // 0.10.29: a new test that was never saved leaves no empty test case behind
    const R = this.recording;
    if (R && R.created) { try { const ctx = this.genCtx(); const db = ctx.cases.load(); delete db.cases[R.caseKey]; ctx.cases.save(db); } catch { /* nothing to remove */ } }
    this.recording = null; return null;
  },
  /** Use the recorded steps as the test case's steps: locators saved and linked, typed values kept as answers (secrets only as env:NAME). */
  recordSave() {
    const R = this.recording; if (!R) throw new Error('Nothing is being recorded.');
    let steps = R.steps.filter((s) => !s.skipped && s.text);
    // a tap on a field right before typing into it is part of typing
    steps = steps.filter((s, i) => !(s.kind === 'tap' && steps[i + 1] && steps[i + 1].kind === 'type' && steps[i + 1].name === s.name));
    if (!steps.length) throw new Error('No steps were recorded yet: tap elements in the list, type, or use Back / Scroll while recording.');
    // Keys and scrolls alone are not a test: they would replace the sheet's steps with nothing that can be checked.
    if (!steps.some((s) => s.kind === 'tap' || s.kind === 'type')) {
      throw new Error(`Only ${steps.map((s) => `"${s.text}"`).join(', ')} was recorded — no tap and no typed value, so the test case's own steps are kept. Tap the elements (in the list or on the screenshot) and type the values, then stop again, or press Discard.`);
    }
    const ctx = this.genCtx(); const key = R.caseKey;
    if (!ctx.cases.load().cases[key]) throw new Error('That test case is not there any more.');
    const db = ctx.repo.load(); const links = ctx.links; const answers = ctx.answers;
    const L = (links[key] = links[key] || {}); const A = (answers.cases[key] = answers.cases[key] || {});
    let saved = 0;
    for (const s of steps) {
      if (s.name && (s.locators || []).length) {
        let elKey = null;
        for (const l of s.locators) {
          const r = ctx.repo.add(db, { name: s.name, screen: s.screen, platform: 'android', strategy: l.strategy, value: l.value, source: 'recording', fingerprint: s.fingerprint || null });
          if (r.key && !elKey) elKey = r.key; if (r.added) saved++;
        }
        if (elKey) L[s.name] = elKey;
      }
      if (s.kind === 'type' && s.value) { const dk = U.parseAction(s.text, {}).dataKey; if (dk) A[`value:${dk}`] = s.value; }
    }
    A.recorded = steps.map((s) => s.text); A.recordedAt = new Date().toISOString();
    ctx.repo.save(db); ctx.saveLinks(links); ctx.saveAnswers(answers);
    this.recording = null;
    return { caseKey: key, caseId: R.caseId, steps: A.recorded.length, saved, secretsToAnswer: steps.filter((s) => s.secretAsked).map((s) => s.name) };
  },
  /** Go back to the test case's own steps (from the sheet). */
  recordClear({ caseKey }) {
    const ctx = this.genCtx(); const answers = ctx.answers;
    if (answers.cases[caseKey]) { delete answers.cases[caseKey].recorded; delete answers.cases[caseKey].recordedAt; ctx.saveAnswers(answers); }
    return { ok: true };
  },
  /** Cases to record for (id, title, whether steps are already recorded). */
  recordCases() {
    const ctx = this.genCtx(); const answers = ctx.answers;
    return Object.values(ctx.cases.load().cases).map((c) => ({ key: c.key, id: c.id, title: c.fields.title || c.fields.description || '', status: c.status, recorded: ((answers.cases[c.key] || {}).recorded || []).length }));
  },

  async screenActionRun({ kind, index, x, y, text }) {
    const cap = this.lastCapture;
    if (cap && cap.cloud) {
      if (!this.cloudScreen || this.cloudScreen.closed) throw new Error('The cloud phone was closed. Press "Start the cloud phone" again, or use the device on this computer.');
      return this.cloudScreen.act({ kind, index, x, y, text }, cap, async (el) => (await vscode.window.showWarningMessage(`Tap "${el.label || el.text}"?`, { modal: true, detail: 'This looks like a button that confirms, pays or sends something. On a real account it may move money or change data.' }, 'Tap it')) === 'Tap it');
    }
    const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
    if (!d.paths.adb) throw new Error('Android tools (adb) were not found. Open "Computer setup" to get them.');
    const device = (cap && cap.device && cap.device.udid) || ((d.devices.find((v) => v.state === 'device') || {}).id);
    if (!device) throw new Error('No phone or emulator is connected. Start an emulator or connect a phone (see Computer setup).');
    const a = { kind, x, y, text };
    let el = null;
    if (kind === 'tap') {
      if (index !== undefined && index !== null) {
        el = cap && (cap.elements || []).find((e) => e.index === Number(index));
        if (!el || !el.bounds) throw new Error('That element is not on the last capture. Capture the screen again.');
        [a.x, a.y] = DEVACT.centre(el);
      } else el = cap ? DEVACT.elementAt(cap.elements, Number(x), Number(y)) : null;
      if (DEVACT.needsConfirm(el)) {
        const ok = await vscode.window.showWarningMessage(`Tap "${el.label || el.text}"?`, { modal: true, detail: 'This looks like a button that confirms, pays or sends something. On a real account it may move money or change data.' }, 'Tap it');
        if (ok !== 'Tap it') return { cancelled: true };
      }
    }
    const size = { width: cap && cap.width, height: cap && cap.height };
    const r = await doctor.run(d.paths.adb, ['-s', device, ...DEVACT.adbArgs(a, size)], { timeout: 30000 });
    if (!r.ok) throw new Error(`The device did not accept the action (${kind}). Is it still connected and unlocked?`);
    return { done: kind, on: el ? (el.label || el.text || el.kind) : null, device };
  },

  /** C15: a person explicitly allows (or withdraws) sending this client's app screenshots to Copilot. */
  setScreenshotConsent({ allow, confirmText }) {
    const id = this.activeId(); if (!id) throw new Error('Create or choose a client first.');
    const c = this.store.get(id);
    // "I agree.", "I Agree!" are the same answer (MAA-025)
    if (allow && String(confirmText || '').toLowerCase().replace(/[^a-z ]+/g, '').replace(/\s+/g, ' ').trim() !== 'i agree') throw new Error('Type "I agree" to confirm that you are allowed to send this client\'s screenshots to GitHub Copilot.');
    c.ai = { ...(c.ai || {}), allowScreenshots: !!allow,
      screenshotConsent: { allowed: !!allow, at: new Date().toISOString(), by: process.env.USERNAME || process.env.USER || 'user', history: [...(((c.ai || {}).screenshotConsent || {}).history || []), { allowed: !!allow, at: new Date().toISOString() }].slice(-20) } };
    this.store.save(c);
    return this.state();
  },

  /**
   * Ask Copilot to name the elements of the captured screen. The screenshot is sent ONLY if this client allowed it
   * and the chosen model passed the "can it see pictures" check; otherwise only the element list (text) is sent.
   * Copilot only suggests names — locators always come from the real screen.
   */
  async screenAskCopilot({ useScreenshot }) {
    const ctx = this.genCtx(); const cap = this.lastCapture;
    if (!cap) throw new Error('Capture a screen first.');
    const allowed = !!(ctx.client.ai && ctx.client.ai.allowScreenshots);
    if (useScreenshot && !allowed) throw new Error('Sending screenshots of this client\'s app to Copilot is not allowed. A person must allow it first (on this page).');
    const els = cap.elements.slice(0, 120).map((e) => ({ i: e.index, kind: e.kind, text: e.label || null, near: e.nearbyLabel || null, box: e.bounds }));
    const prompt = ['You help name the elements of ONE mobile app screen for test automation.',
      'Answer ONLY with JSON: {"screen": "<short screen name>", "names": {"<i>": "<short element name, max 4 words>"}}.',
      'Give names only for elements whose "text" is null or unclear (for example icons). Use the visible meaning (e.g. "Back button", "Search icon").',
      'Never invent data values. Use only the indexes listed.', '', `ELEMENTS: ${JSON.stringify(els)}`].join('\n');
    let images = useScreenshot ? [{ data: fs.readFileSync(cap.screenshotFile), mime: 'image/png' }] : [];
    const ask = () => this.copilot.complete(prompt, { images, feature: 'screen analyzer', justification: images.length
      ? `Naming the elements of a captured ${ctx.client.name} app screen (the screenshot is sent because a person allowed it for this client).`
      : `Naming the elements of a captured ${ctx.client.name} app screen (only the element list is sent, no screenshot).` });
    // D55: no Copilot model can read pictures -> the same question with the element list only (never just fail)
    let r; let note = '';
    try { r = await ask(); } catch (e) { if (e.code !== 'NO_VISION' || !images.length) throw e; images = []; note = 'None of your Copilot models can read pictures, so only the list of elements was sent.'; r = await ask(); }
    const m = /\{[\s\S]*\}/.exec(r.text || ''); let j = {};
    try { j = m ? JSON.parse(m[0]) : {}; } catch { j = {}; }
    const valid = new Set(cap.elements.map((e) => String(e.index)));
    const names = {}; const rejected = [];
    for (const [k, v] of Object.entries(j.names || {})) {
      const name = String(v || '').trim();
      if (!valid.has(String(k))) rejected.push(`${k}: not an element on this screen`);
      else if (!name || name.length > 40 || /\d{4,}/.test(name)) rejected.push(`${k}: "${name.slice(0, 50)}" is not a usable name`);
      else names[k] = name;
    }
    const screen = typeof j.screen === 'string' && j.screen.length <= 40 ? j.screen.trim() : '';
    return { screen, names, rejected, model: r.model, sentScreenshot: !!images.length, note };
  },

  // ---------------------------------------------------------------- self-healing review (C33)
  /** Offline healing check on the client's recorded screens (no device): unchanged / renamed / removed. */
  async healingCalibrate() {
    const ctx = this.genCtx();
    const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
    if (!d.paths.java) throw new Error('Java was not found (see Computer setup).');
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking self-healing on the recorded screens…' },
      () => require('./run/healingCalibration').main(ctx.id, null, { home: this.store.home, jar: this.runtimeJar(), javaBin: d.paths.java, quiet: true }));
  },

  healingList() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    const dir = fw && path.join(fw.path, 'target', 'healing');
    if (!dir || !fs.existsSync(dir)) return { records: [], dir: dir || null };
    let fps = {}; try { fps = JSON.parse(fs.readFileSync(path.join(fw.path, 'src', 'test', 'resources', 'healing', 'fingerprints.json'), 'utf8')); } catch { /* none */ }
    const records = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => {
      try {
        const rec = { file: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) };
        // D66: then (as recorded) and now (the screen at the failure)
        if (rec.pageSource && fs.existsSync(path.join(dir, path.basename(rec.pageSource)))) rec.thenNow = HEALCMP.compare(fps[rec.element], fs.readFileSync(path.join(dir, path.basename(rec.pageSource)), 'utf8'));
        return rec;
      } catch { return null; }
    }).filter(Boolean);
    return { records, dir };
  },

  healingShot({ file }) {
    const p = path.join(this.healingDir(), path.basename(String(file || '')));
    if (!/\.png$/i.test(p) || !fs.existsSync(p)) throw new Error('Screenshot not found.');
    return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
  },

  healingDecide({ file, decision, candidate }) {
    const ctx = this.genCtx();
    const p = path.join(this.healingDir(), path.basename(String(file || '')));
    if (!fs.existsSync(p)) throw new Error("This self-healing record no longer exists (the project's target folder may have been cleaned). Press refresh.");
    let rec; try { rec = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { throw new Error('This self-healing record is damaged and cannot be read. Run the test again to get a new one.'); }
    if (rec.status !== 'pending') throw new Error(`This change was already ${rec.status}.`);
    const now = new Date().toISOString();
    if (decision === 'reject') {
      Object.assign(rec, { status: 'rejected', decidedAt: now });
      fs.writeFileSync(p, JSON.stringify(rec, null, 1));
      return { status: 'rejected' };
    }
    // approve: the automatic replacement, or a candidate the person picked
    let repl = rec.replacement;
    if (candidate !== undefined && candidate !== null) {
      const c = (rec.candidates || [])[candidate];
      const l = c && (c.locators || []).find((x) => x.unique);
      if (!l) throw new Error('That candidate has no unique locator, so it cannot be used.');
      repl = { strategy: l.strategy, value: l.value };
    }
    if (!repl) throw new Error('Choose which candidate is the right element first.');
    const db = ctx.repo.load();
    // the exact element: its repository key from the record; otherwise the same-named element whose locator failed
    const failedText = String(rec.failedLocators || '');
    const matches = Object.values(db.elements).filter((e) => e.name.toLowerCase() === String(rec.element).toLowerCase());
    const el = (rec.repoKey && db.elements[rec.repoKey]) || matches.find((e) => e.strategies.some((s) => failedText.includes(s.value))) || matches.find((e) => e.fingerprint) || matches[0];
    const screen = el ? el.screen : 'App';
    const failed = String(rec.failedLocators || '');
    if (el) for (const s of el.strategies) if (failed.includes(s.value) && !s.broken) { s.broken = true; el.history.push({ at: now, change: `marked broken (${s.strategy})`, value: s.value, source: 'healing' }); }
    const r = ctx.repo.add(db, { name: el ? el.name : rec.element, screen, platform: 'android', strategy: repl.strategy, value: repl.value, source: 'healing' });
    ctx.repo.save(db);
    Object.assign(rec, { status: 'approved', decidedAt: now, approvedLocator: repl });
    fs.writeFileSync(p, JSON.stringify(rec, null, 1));
    return { status: 'approved', element: r.key, added: r.added };
  },

  // ---------------------------------------------------------------- D65 Reviewer: every change is checked before it is kept
  /** Start a review session (the project's files are copied first). origin: rules | ai | doctor | healing | manual. */
  reviewBegin({ origin, label, cases }) {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const rs = new ReviewStore(ctx.dir);
    // an AI or manual session already open for this project is reused (one "before" copy per piece of work)
    const open = rs.open(fw.path).find((s) => s.origin === origin && ['ai', 'manual'].includes(origin));
    if (open) return open;
    return rs.begin({ root: fw.path, origin: origin || 'manual', label, cases });
  },

  reviewList() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    const rs = new ReviewStore(ctx.dir);
    // open reviews are checked again, so the list never shows an old verdict
    for (const s of rs.open(fw && fw.path)) { try { Panel.prototype.handlers.reviewGet.call(this, { id: s.id }); } catch { /* shown as it was */ } }
    return { sessions: rs.list().filter((s) => !fw || path.resolve(s.root) === path.resolve(fw.path)).slice(0, 30)
      .map((s) => ({ id: s.id, origin: s.origin, label: s.label, createdAt: s.createdAt, status: s.status, summary: s.summary || null })) };
  },

  /** Run the Reviewer on what changed since the session started. */
  reviewGet({ id }) {
    const ctx = this.genCtx(); const rs = new ReviewStore(ctx.dir);
    const s = rs.get(id); if (!s) throw new Error('Review not found.');
    const changes = rs.changes(id);
    const db = ctx.repo.load();
    const known = new Set(); for (const e of Object.values(db.elements || {})) for (const st of e.strategies || []) known.add(st.value);
    const r = REVIEWER.review({ changes, existing: rs.unchanged(id, changes), known, origin: s.origin });
    const files = changes.map((c) => ({ path: c.path, status: c.status, decision: (s.decisions[c.path] || {}).decision || '',
      plus: REVIEWER.addedLines(c.before, c.after || '').length, minus: c.after == null ? String(c.before).split('\n').length : REVIEWER.addedLines(c.after, c.before || '').length,
      findings: r.findings.filter((f) => f.file === c.path) }));
    const summary = { verdict: r.verdict, files: files.length, block: r.findings.filter((f) => f.level === 'block').length, warn: r.findings.filter((f) => f.level === 'warn').length };
    s.summary = summary; rs.save(s);
    return { session: { id: s.id, origin: s.origin, label: s.label, createdAt: s.createdAt, status: s.status, root: s.root }, verdict: r.verdict, stats: r.stats, files, summary };
  },

  /** Open the change side by side; the right side is the real file, so a person corrects it right there. */
  async reviewDiff({ id, path: rel }) {
    const ctx = this.genCtx(); const rs = new ReviewStore(ctx.dir); const s = rs.get(id);
    if (!s) throw new Error('Review not found.');
    const cur = path.join(s.root, ...String(rel).split('/'));
    if (!path.resolve(cur).startsWith(path.resolve(s.root) + path.sep)) throw new Error('Bad file.');
    let before = rs.beforePath(id, rel);
    if (!fs.existsSync(before)) { before = path.join(rs.sessionDir(id), 'empty.txt'); fs.writeFileSync(before, ''); }
    if (!fs.existsSync(cur)) { await vscode.window.showTextDocument(vscode.Uri.file(before), { preview: true }); return { deleted: true }; }
    if (vscode.__standalone) {   // IntelliJ / browser: no side-by-side view here — open both files in the IDE
      await vscode.window.showTextDocument(vscode.Uri.file(before), { preview: true }); await vscode.window.showTextDocument(vscode.Uri.file(cur));
      return { opened: [before, cur] };
    }
    await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(before), vscode.Uri.file(cur), `${path.basename(rel)}: before ↔ now (edit the right side)`);
    return true;
  },

  reviewDecide({ id, path: rel, decision }) {
    const rs = new ReviewStore(this.genCtx().dir);
    if (decision === 'undo') rs.undoFile(id, rel); else rs.decide(id, rel, 'accepted');
    return Panel.prototype.handlers.reviewGet.call(this, { id });
  },

  /** Keep everything (merge) — refused while a file still has a blocking finding — or undo everything. */
  async reviewFinish({ id, status }) {
    const rs = new ReviewStore(this.genCtx().dir);
    const r = Panel.prototype.handlers.reviewGet.call(this, { id });
    if (status === 'merged' && r.summary.block) throw new Error(`${r.summary.block} blocking problem(s) are left. Correct those files (Compare / edit) or undo them, then merge.`);
    if (status === 'undone') {
      const ok = await vscode.window.showWarningMessage(`Undo all ${r.files.length} changed file(s) of this piece of work? They are put back exactly as they were before it.`, { modal: true }, 'Undo all');
      if (ok !== 'Undo all') return { cancelled: true };
    }
    rs.finish(id, status, r.summary);
    return Panel.prototype.handlers.reviewList.call(this);
  },

  /** Compile the project as it is now (the same build Generate scripts uses). */
  async reviewCompile() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
    if (!d.paths.maven) throw new Error('Maven is not installed. Open "Computer setup" and press "Download Maven".');
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Compiling the project…' }, async () => {
      const m = await this.mavenFor(fw.path, { clientId: ctx.id });
      const r = await doctor.run(d.paths.maven, ['-B', '-q', 'test-compile'], { cwd: m.cwd, timeout: 900000, env: m.env });
      return { ok: r.ok, output: r.ok ? '' : r.out.slice(-4000) };
    });
  },

  /** Ask Copilot to review one changed test class against its test cases (counts towards the token limiter). */
  async reviewCopilot({ id, path: rel }) {
    const ctx = this.genCtx(); const rs = new ReviewStore(ctx.dir); const s = rs.get(id);
    const ch = rs.changes(id).find((c) => c.path === rel);
    if (!ch || ch.after == null) throw new Error('That file has no change to review.');
    const all = ctx.cases.load().cases;
    const ids = new Set([...ch.after.matchAll(/getTestCase\("([^"]+)"\)|\* ([A-Za-z0-9_.-]+) [—-] |startTest\w*\("([^"]+)"/g)].map((m) => m[1] || m[2] || m[3]));
    const cases = Object.values(all).filter((c) => ids.has(c.id) || (s.cases || []).includes(c.id)).slice(0, 12)
      .map((c) => ({ id: c.id, title: c.fields.title, preconditions: c.fields.preconditions, steps: (c.steps || []).join('\n') || c.fields.steps, expected: c.fields.expected }));
    const r = await this.copilot.complete(REVIEW.reviewPrompt({ file: { path: rel, content: ch.after }, cases, rules: this.frameworkRules(ctx) }),
      { feature: 'review', justification: `Reviewing ${path.basename(rel)} before it is kept (secrets are masked).` });
    return { path: rel, model: r.model, cases: cases.length, ...REVIEW.parseReview(r.text, ch.after) };
  },

  /** Review the WHOLE existing project (not a change). Read-only; corrections go through a "manual" review session. */
  reviewAudit() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const files = Object.entries(require('./review/workSession').projectFiles(fw.path))
      .filter(([rel]) => /^src\//.test(rel) || /\.(xml|properties)$/i.test(rel))
      .map(([rel, abs]) => ({ path: rel, content: fs.readFileSync(abs, 'utf8') }));
    const r = REVIEWER.audit(files);
    this.lastAudit = { clientId: ctx.id, at: new Date().toISOString(), ...r };
    return this.lastAudit;
  },

  /** Correct one audit finding: a "manual" review session is opened first (so every correction can be undone), then the file. */
  async reviewFix({ file, line }) {
    const s = Panel.prototype.handlers.reviewBegin.call(this, { origin: 'manual', label: 'Corrections to the existing framework' });
    const fw = this.genCtx().client.framework;
    const abs = path.join(fw.path, ...String(file).split('/'));
    if (!path.resolve(abs).startsWith(path.resolve(fw.path) + path.sep) || !fs.existsSync(abs)) throw new Error('File not found.');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
    const ln = Math.max(0, (Number(line) || 1) - 1);
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(ln, 0, ln, 0) });
    return { session: s.id };
  },

  /**
   * "Correct it for me" for a Reviewer finding that has an exact correction (negative login tests). The correction is
   * worked out again here from the file as it is now (nothing from the page is written), shown to the person first,
   * and written inside the "Your corrections" review, so it can be compared and undone like any other correction.
   */
  async reviewAutoFix({ file, line }) {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const root = path.resolve(fw.path); const abs = path.resolve(root, String(file));
    if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) throw new Error('File not found.');
    const LOGIN = require('./review/loginRules');
    const src = fs.readFileSync(abs, 'utf8');
    const files = Object.entries(require('./review/workSession').projectFiles(fw.path)).filter(([rel]) => /^src\/.*\.java$/.test(rel)).map(([rel, a]) => ({ path: rel, content: fs.readFileSync(a, 'utf8') }));
    const n = LOGIN.negativeLogins(src, { projectFiles: files }).find((x) => x.line === Number(line) && x.correction);
    if (!n) throw new Error('This point is not in the file any more (it may be corrected already). Press "Check again".');
    const ok = await vscode.window.showInformationMessage(`Correct ${n.method || 'this test'} in ${path.basename(abs)}?\n\nNow:\n${n.correction.old}\n\nAfter:\n${n.correction.new}\n\nThe change is collected in "Your corrections": compare it, keep it or undo it there.`, { modal: true }, 'Correct it');
    if (ok !== 'Correct it') return { cancelled: true };
    // the session is opened (the project copied) BEFORE the file changes, so the correction can be undone
    const s = Panel.prototype.handlers.reviewBegin.call(this, { origin: 'manual', label: 'Corrections to the existing framework' });
    const out = LOGIN.applyCorrection(src, n.correction);
    if (out == null) throw new Error('The file changed meanwhile; nothing was written. Press "Check again".');
    fs.writeFileSync(abs, out);
    return { session: s.id, file, method: n.method };
  },

  /** D65: add the Reviewer as a GitHub Copilot custom agent to the project (.github/agents) — a new file, asked first. */
  async reviewInstallAgent() {
    const ctx = this.genCtx(); const fw = ctx.client.framework;
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const dest = path.join(fw.path, '.github', 'agents', 'MobileAgentReviewer.agent.md');
    const text = fs.readFileSync(path.join(__dirname, '..', 'media', 'MobileAgentReviewer.agent.md'), 'utf8').replace(/\{\{CLIENT\}\}/g, ctx.id);
    const now = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    // already there and the same: nothing to ask, nothing to write
    const same = (x, y) => x.replace(/\r\n/g, '\n') === y.replace(/\r\n/g, '\n');
    if (now !== null && same(now, text)) return { file: dest, unchanged: true };
    // the agent's own file from an older version is simply updated; a file someone else wrote is kept as .agent-backup
    const ours = now !== null && /MobileAgentReviewer|Mobile Automation Agent/.test(now) && /review_changes/.test(now);
    const what = now === null ? 'a new file; no team file is changed'
      : ours ? 'the Reviewer added earlier is updated to this version of the agent; no team file is changed'
        : 'a file with this name already exists and was not written by the agent: it is kept as .agent-backup and replaced';
    const ok = await vscode.window.showInformationMessage(`${now === null ? 'Add' : 'Update'} the Reviewer for GitHub Copilot Chat in ${ctx.client.name}'s project?

${path.relative(fw.path, dest)} — ${what}.`, { modal: true }, now === null ? 'Add' : 'Update');
    if (!ok) return { cancelled: true };
    if (now !== null && !ours && !fs.existsSync(`${dest}.agent-backup`)) fs.copyFileSync(dest, `${dest}.agent-backup`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
    return { file: dest, updated: now !== null };
  },

  // ---------------------------------------------------------------- D66 previous code + screens of a failed test
  /** For a failed test of a run: the last run where it passed and the project files changed since then. */
  runCompare({ id, test }) {
    const ctx = this.genCtx(); const rs = new RunStore(ctx.dir);
    const run = rs.get(id); if (!run) throw new Error('Run not found.');
    const now = CODEHIST.manifestOf(rs.runDir(id));
    if (!now) return { noHistory: true };
    const pass = CODEHIST.lastPass(rs.list(), run, test, (rid) => !!CODEHIST.manifestOf(rs.runDir(rid)));
    if (!pass) return { neverPassed: true };
    return { passId: pass.id, passAt: pass.startedAt, files: CODEHIST.changedFiles(CODEHIST.manifestOf(rs.runDir(pass.id)), now).slice(0, 60) };
  },

  async runCompareOpen({ id, passId, path: rel }) {
    const ctx = this.genCtx(); const rs = new RunStore(ctx.dir);
    const a = CODEHIST.manifestOf(rs.runDir(passId)) || {}; const b = CODEHIST.manifestOf(rs.runDir(id)) || {};
    const tmp = path.join(ctx.dir, 'runs', 'compare'); fs.mkdirSync(tmp, { recursive: true });
    const put = (runId, h) => { const f = path.join(tmp, `${runId}-${path.basename(rel)}`); fs.writeFileSync(f, h ? CODEHIST.blob(ctx.dir, h) || '' : ''); return vscode.Uri.file(f); };
    const l = put(passId, a[rel]); const r = put(id, b[rel]);
    if (vscode.__standalone) { await vscode.window.showTextDocument(l, { preview: true }); await vscode.window.showTextDocument(r); return { opened: [l.fsPath, r.fsPath] }; }
    await vscode.commands.executeCommand('vscode.diff', l, r, `${path.basename(rel)}: last pass (${passId}) ↔ failed run (${id})`);
    return true;
  },

  /** Open a screen dump (XML) kept with a run. */
  async runEvidenceOpen({ id, kind, file }) {
    const rs = new RunStore(this.genCtx().dir);
    const p = path.join(rs.runDir(id), kind === 'healing' ? 'healing' : 'dumps', path.basename(String(file)));
    if (!fs.existsSync(p)) throw new Error('That file is no longer there.');
    await vscode.window.showTextDocument(vscode.Uri.file(p), { preview: true });
    return true;
  },

  // ---------------------------------------------------------------- D67 language check (Screen analyzer)
  /** How the known elements cope with another app language. */
  langReadiness() {
    const ctx = this.genCtx(); const db = ctx.repo.load();
    return LANG.readiness(Object.values(db.elements || {}));
  },

  /** Remember the current capture as language A or B; when both exist, pair them. */
  langMark({ slot, language }) {
    const ctx = this.genCtx();
    if (!this.lastCapture) throw new Error('Capture the screen first.');
    this.langCaps = this.langCaps && this.langCaps.clientId === ctx.id ? this.langCaps : { clientId: ctx.id };
    this.langCaps[slot === 'b' ? 'b' : 'a'] = { language: String(language || (slot === 'b' ? 'other language' : 'English')).slice(0, 30), cap: { elements: this.lastCapture.elements, width: this.lastCapture.width, height: this.lastCapture.height } };
    const { a, b } = this.langCaps;
    if (!a || !b) return { waiting: a ? 'b' : 'a', a: a ? a.language : null, b: b ? b.language : null };
    const r = LANG.pairCaptures(a.cap, b.cap);
    this.langCaps.result = r;
    return { a: a.language, b: b.language, ...r };
  },

  /** Save the translation table into the project (test resources), asked first. */
  async langSaveTranslations() {
    const ctx = this.genCtx(); const L = this.langCaps; const fw = ctx.client.framework;
    if (!L || !L.result) throw new Error('Pair two captures first.');
    if (!fw || !fs.existsSync(fw.path)) throw new Error('This client has no automation project yet.');
    const slug = L.b.language.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const dest = path.join(fw.path, 'src', 'test', 'resources', 'i18n', `texts_${slug}.properties`);
    const ok = await vscode.window.showInformationMessage(`Save ${L.result.totals.translated} translated text(s) to ${path.relative(fw.path, dest)}? ${fs.existsSync(dest) ? 'New texts are added; existing lines are kept.' : 'A new file.'}`, { modal: true }, 'Save');
    if (!ok) return { cancelled: true };
    const text = LANG.translationsProperties(L.result.pairs, L.a.language, L.b.language);
    let merged = text;
    if (fs.existsSync(dest)) {
      const old = fs.readFileSync(dest, 'utf8'); const keys = new Set(old.split(/\r?\n/).map((l) => l.split('=')[0]));
      merged = old.replace(/\s*$/, '\n') + text.split('\n').filter((l) => l && !l.startsWith('#') && !keys.has(l.split('=')[0])).join('\n') + '\n';
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, merged);
    return { file: dest };
  },

  // ---------------------------------------------------------------- LocatorForge upload + import (C13)
  async lfUpload({ mode }) {
    const ctx = this.genCtx(); const url = (ctx.client.locatorForge && ctx.client.locatorForge.url) || vscode.workspace.getConfiguration('mobileAgent').get('defaultLocatorForgeUrl');
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Send to LocatorForge', title: 'Choose the app build (APK for Android, IPA for iPhone)',
      filters: { 'App build': ['apk', 'ipa', 'zip'] } });
    if (!picked || !picked.length) return { cancelled: true };
    const file = picked[0].fsPath;
    // the build leaves this computer and LocatorForge has no login: a person confirms every upload, and it is recorded
    const answer = await vscode.window.showWarningMessage(`Send "${path.basename(file)}" to LocatorForge at ${url}?`,
      { modal: true, detail: 'LocatorForge has no login, so anyone on that network may be able to see uploaded builds. Only send builds you are allowed to share there.' },
      'Send the build');
    if (answer !== 'Send the build') return { cancelled: true };
    const cl = this.store.get(ctx.id);
    cl.locatorForge = { ...(cl.locatorForge || {}), uploads: [...((cl.locatorForge || {}).uploads || []),
      { file: path.basename(file), url, at: new Date().toISOString(), by: process.env.USERNAME || process.env.USER || 'user' }].slice(-50) };
    this.store.save(cl);
    const up = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `LocatorForge is reading ${path.basename(file)}… (large apps take a minute)` },
      () => lf.uploadBuild(url, file, mode === 'sdui' ? 'sdui' : 'native'));
    const csv = await lf.exportCsv(url, up.session_id);
    const rows = parseCsv(csv);
    const conv = lf.rowsToLocators(rows, humanize);
    this.lastLf = { clientId: ctx.id, file, up, conv };
    const screens = {}; conv.locators.forEach((l) => { screens[l.screen] = (screens[l.screen] || 0) + 1; });
    return { file: path.basename(file), mode, ...up, adjusted: conv.adjusted, count: conv.locators.length,
      screens: Object.entries(screens).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([name, n]) => ({ name, n })),
      sample: conv.locators.slice(0, 8) };
  },

  lfImport() {
    const p = this.lastLf; if (!p || p.clientId !== this.activeId()) throw new Error('Send an app build to LocatorForge first.');
    const ctx = this.genCtx(); const db = ctx.repo.load(); let added = 0;
    for (const l of p.conv.locators) if (ctx.repo.add(db, { ...l, source: 'locatorforge' }).added) added++;
    ctx.repo.save(db);
    return { added, total: p.conv.locators.length };
  },

  /**
   * Locator Finder (C57): read an app build on this computer — nothing is uploaded. SDUI screens + native layouts.
   * The result stays in memory until imported; a summary, the screens and a sample go to the page.
   */
  async finderAnalyse({ path: buildPath, mode = 'auto' } = {}) {
    const ctx = this.genCtx();
    let file = String(buildPath || '').trim();
    if (!file) {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Read this build', title: 'Choose the app build (.apk)', filters: { 'Android app build': ['apk'] } });
      if (!picked || !picked.length) return { cancelled: true };
      file = picked[0].fsPath;
    }
    if (!fs.existsSync(file)) throw new Error(`The file ${file} is not there.`);
    const F = require('./forge/locatorFinder');
    const t0 = Date.now();
    const result = F.analyseBuild(file, { mode });
    const rows = F.toLocators(result);
    this.lastFinder = { clientId: ctx.id, file, result, rows };
    const screens = result.screens.map((s) => ({ id: s.id, title: s.title, elements: s.elements.length, opens: s.opens.length, native: !!(s.file || '').startsWith('res/') }));
    return { file: path.basename(file), sizeMb: Math.round(fs.statSync(file).size / 1048576), ms: Date.now() - t0, appType: result.appType, package: result.package || '',
      languages: result.languages || [], stats: result.stats, locators: rows.length, screens, links: F.navigation(result).length };
  },
  finderScreen({ id }) {
    const f = this.lastFinder; if (!f || f.clientId !== this.activeId()) throw new Error('Read an app build first.');
    const s = f.result.screens.find((x) => x.id === id); if (!s) throw new Error('That screen is not in the build.');
    return { id: s.id, title: s.title, file: s.file, opens: s.opens, elements: s.elements.map((e) => ({ type: e.type, contentDesc: e.contentDesc, text: e.dynamicText ? '' : e.text, hint: e.hint, resourceId: e.resourceId || '', inPopup: e.inPopup, opens: e.opens, texts: e.texts || {} })),
      locators: f.rows.filter((r) => r.screen === s.title) };
  },
  finderSearch({ query }) {
    const f = this.lastFinder; if (!f || f.clientId !== this.activeId()) throw new Error('Read an app build first.');
    const F = require('./forge/locatorFinder');
    return F.search(f.result, query, 40).map((h) => ({ screen: h.screen, screenId: h.screenId, type: h.type, contentDesc: h.contentDesc, text: h.dynamicText ? '' : h.text, resourceId: h.resourceId || '',
      locators: f.rows.filter((r) => r.screen === h.screen && (r.name === (h.text && !h.dynamicText ? h.text : h.contentDesc) || r.value === h.contentDesc || r.value === h.resourceId)).slice(0, 3) }));
  },
  finderImport() {
    const f = this.lastFinder; if (!f || f.clientId !== this.activeId()) throw new Error('Read an app build first.');
    const ctx = this.genCtx(); const db = ctx.repo.load(); let added = 0; let invalid = 0;
    for (const r of f.rows) { const x = ctx.repo.add(db, { screen: r.screen, name: r.name, platform: r.platform, strategy: r.strategy, value: r.value, source: 'apk' }); if (x.added) added++; if (x.invalid) invalid++; }
    ctx.repo.save(db);
    return { added, total: f.rows.length, invalid };
  },
  /** CSV (LocatorForge's columns) or JSON of the last result, written into this client's folder. */
  async finderExport({ format = 'csv' } = {}) {
    const f = this.lastFinder; if (!f || f.clientId !== this.activeId()) throw new Error('Read an app build first.');
    const F = require('./forge/locatorFinder');
    const json = format === 'json';
    const name = `${path.basename(f.file).replace(/\.[^.]+$/, '')}-locators-${new Date().toISOString().slice(0, 10)}.${json ? 'json' : 'csv'}`;
    const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), 'Downloads', name)), filters: json ? { JSON: ['json'] } : { 'CSV (Excel)': ['csv'] }, saveLabel: 'Download' });
    if (!uri) return { cancelled: true };
    // ids as the team writes them (no "<app package>:id/"); the build's package is named once in the file
    const pkg = f.result.package || IDS.appPackageOf(f.rows.map((r) => r.value));
    const rows = f.rows.map((r) => ({ ...r, value: IDS.display(r.strategy, r.value, pkg) }));
    fs.writeFileSync(uri.fsPath, json
      ? JSON.stringify({ build: path.basename(f.file), appType: f.result.appType, package: pkg || '', screens: f.result.screens, navigation: F.navigation(f.result), locators: rows }, null, 1)
      : F.toCsv(rows));
    return { file: uri.fsPath };
  },

  /** Import a LocatorForge CSV file that was already exported (no re-upload of the APK). */
  async lfImportCsv({ path: csvPath } = {}) {
    let file = String(csvPath || '').trim();
    if (!file) {   // the panel's "Import a LocatorForge CSV…" button (MAA-026)
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Import these locators', title: 'Choose a LocatorForge export (.csv)', filters: { 'LocatorForge CSV': ['csv'] } });
      if (!picked || !picked.length) return { cancelled: true };
      file = picked[0].fsPath;
    }
    if (!file || !fs.existsSync(file)) throw new Error('Choose a LocatorForge CSV file first.');
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    if (!rows.length || !rows[0].includes('value')) throw new Error('This file is not a LocatorForge export (expected columns: screen, name, strategy, value, platform).');
    const conv = lf.rowsToLocators(rows, humanize);
    const ctx = this.genCtx(); const db = ctx.repo.load(); let added = 0;
    for (const l of conv.locators) if (ctx.repo.add(db, { ...l, source: 'locatorforge' }).added) added++;
    ctx.repo.save(db);
    const screens = {}; conv.locators.forEach((l) => { screens[l.screen] = (screens[l.screen] || 0) + 1; });
    return { added, total: conv.locators.length, adjusted: conv.adjusted,
      screens: Object.entries(screens).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([name, n]) => ({ name, n })) };
  },

  screenSave({ items, links }) {
    const ctx = this.genCtx(); const db = ctx.repo.load(); let added = 0;
    const cap = this.lastCapture; const keyOf = {};
    for (const it of items) {
      const el = cap && it.index !== undefined ? cap.elements.find((e) => e.index === it.index) : null;
      const fingerprint = el ? fingerprintOf(cap, el) : null;
      for (const l of it.locators.filter((x) => x.unique)) {
        const r = ctx.repo.add(db, { name: it.name, screen: it.screen, platform: it.platform || 'android', strategy: l.strategy, value: l.value, source: 'screen', appVersion: it.appVersion || '', fingerprint });
        if (r.added) added++; if (r.key && keyOf[it.index] === undefined) keyOf[it.index] = r.key;
      }
    }
    ctx.repo.save(db);
    // 0.10.17 (D89): "Capture this screen" from Generate - each element the tests need is linked to the captured one picked for it
    const linked = []; const notLinked = [];
    if (Array.isArray(links) && links.length) {
      const L = ctx.links;
      for (const k of links) {
        const elKey = keyOf[k.index];
        if (!elKey || !k.caseKey || !k.target) { if (k && k.target) notLinked.push(k.target); continue; }
        (L[k.caseKey] = L[k.caseKey] || {})[k.target] = elKey; linked.push(k.target);
      }
      ctx.saveLinks(L);
    }
    return { added, linked: [...new Set(linked)], notLinked: [...new Set(notLinked)] };
  },
});

Panel.prototype.resetSheet = function resetSheet() {
  const p = this.pending; const rows = p.parsed.sheets[p.sheetIndex].rows;
  p.headerRow = Math.max(0, TC.detectHeaderRow(rows));
  p.mapping = TC.autoMap(rows[p.headerRow] || []);
};

Panel.prototype.buildPending = function buildPending() {
  const p = this.pending; const s = p.parsed.sheets[p.sheetIndex];
  return TC.buildCases(s.rows, p.headerRow, p.mapping, { file: path.basename(p.filePath), sheet: s.name });
};

Panel.prototype.preview = function preview() {
  const p = this.pending; const s = p.parsed.sheets[p.sheetIndex]; const b = this.buildPending();
  const db = new CaseStore(this.store.dir(p.clientId)).load();
  const willAdd = b.cases.filter((c) => !db.cases[c.key]).length;
  const willChange = b.cases.filter((c) => db.cases[c.key] && db.cases[c.key].hash !== c.hash).length;
  const issues = [...(p.parsed.warnings || []).map((t) => ({ level: 'warning', text: t })), ...b.issues];
  return {
    fileName: path.basename(p.filePath), format: p.parsed.format,
    sheets: p.parsed.sheets.map((x, i) => ({ index: i, name: x.name, rows: x.rows.length })), sheetIndex: p.sheetIndex,
    headerRow: p.headerRow + 1, totalRows: s.rows.length,
    mapping: p.mapping.map((m) => ({ col: m.col, header: m.header, field: m.field, confidence: m.confidence, byUser: !!m.byUser, byAi: !!m.byAi,
      sample: (s.rows.slice(p.headerRow + 1).find((r) => String(r[m.col] || '').trim()) || [])[m.col] || '' })),
    fields: TC.FIELDS.map((f) => ({ key: f.key, label: f.label, help: f.help })),
    stats: b.stats, willAdd, willChange, willStay: b.cases.length - willAdd - willChange,
    issues: issues.slice(0, 60), totalIssues: issues.length,
    sample: b.cases.slice(0, 6).map((c) => ({ key: c.key, idGenerated: c.idGenerated, title: c.fields.title || c.fields.description || '', steps: c.steps, expected: c.fields.expected || '', rows: c.source.rows })),
  };
};

/** Write generated code into an EXISTING framework: new files only, properties files only appended to. */
/**
 * After writing (D40): a generated "<Module>AgentTest" (made because the team already has "<Module>Test") is merged into
 * the team's class inside a marked block, and every generated test is registered in the chosen team suite between
 * marker comments. State in .mobile-agent/merged.json so the next generation refreshes it and "start over" undoes it.
 */
Panel.prototype.applyTeamMerge = function applyTeamMerge(p, fwCfg, { dryRun = false } = {}) {
  const MT = require('./gen/mergeTeam');
  // dryRun (preview): the same steps on an in-memory overlay of the project — nothing on disk changes, and the result
  // lists every file as it will be after "Write" (team files with their marked blocks, generated files that stay)
  const overlay = new Map();   // abs path → text, or null when removed
  if (dryRun) for (const f of p.gen.files) overlay.set(path.join(p.root, ...f.path.split('/')), f.content);
  const io = {
    exists: (a) => (overlay.has(a) ? overlay.get(a) !== null : fs.existsSync(a)),
    read: (a) => (overlay.has(a) ? overlay.get(a) : fs.readFileSync(a, 'utf8')),
    write: (a, s) => { if (dryRun) overlay.set(a, s); else fs.writeFileSync(a, s); },
    rm: (a) => { if (dryRun) overlay.set(a, null); else fs.rmSync(a, { force: true }); },
    readdir: (d) => {
      let names = []; try { names = fs.readdirSync(d); } catch { names = []; }
      for (const [a, v] of overlay) if (path.dirname(a) === d && v !== null && !names.includes(path.basename(a))) names.push(path.basename(a));
      return names.filter((n) => { const a = path.join(d, n); return !(overlay.has(a) && overlay.get(a) === null); });
    },
    backup: (a, s) => { if (!dryRun && !fs.existsSync(`${a}.agent-merge-backup`)) fs.writeFileSync(`${a}.agent-merge-backup`, s); },
  };
  const statePath = path.join(p.root, '.mobile-agent', 'merged.json');
  let state = {}; try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { state = {}; }
  const manifestPath = path.join(p.root, '.mobile-agent', 'generated.json');
  let manifest = {}; try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { manifest = {}; }
  const generatedNow = new Set(p.gen.files.map((f) => f.path));
  const isAgentFile = (rel) => !!manifest[rel] || generatedNow.has(rel);   // never mistake a generated class for the team's
  const out = { merged: [], suite: null, teamFiles: [] };
  const entries = [];
  const renames = {};
  const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
  const relOf = (a) => path.relative(p.root, a).split(path.sep).join('/');
  const touched = (a) => { const r = relOf(a); if (!out.teamFiles.includes(r)) out.teamFiles.push(r); };
  // 1) page objects and features of modules the team already has (D40/D41): elements into the team's page object, an
  //    empty generated feature is dropped for the team's feature; the generated tests then use the team's classes
  const typeRenames = {}; const getterRenames = {};
  if (fwCfg.mergeIntoTeam) {
    const moduleKey = (n) => n.replace(/\.java$/, '').replace(/(PageObject|PageObj|Page|Feature)$/, '').replace(/Agent$/, '').toLowerCase();
    const teamFor = (abs) => {
      const dir = path.dirname(abs); const want = moduleKey(path.basename(abs));
      const hits = io.readdir(dir).filter((n) => /\.java$/.test(n) && n !== path.basename(abs) && moduleKey(n) === want
        && !isAgentFile(relOf(path.join(dir, n))) && /(PageObject|PageObj|Page|Feature)\.java$/.test(n)
        && /(Feature)\.java$/.test(n) === /Feature\.java$/.test(path.basename(abs)));
      return hits.length === 1 ? path.join(dir, hits[0]) : null;
    };
    const merge1 = (f, kind) => {
      const abs = path.join(p.root, ...f.path.split('/'));
      if (!io.exists(abs)) return;
      const teamPath = teamFor(abs); if (!teamPath) return;
      const agentCls = path.basename(abs, '.java'); const teamCls = path.basename(teamPath, '.java');
      const relTeam = relOf(teamPath);
      const pkg = (/^package\s+([\w.]+);/m.exec(f.content) || [])[1] || '';
      const prev = state[relTeam];
      const clean = MT.unmerge(io.read(teamPath), prev ? prev.addedImports : []);
      if (kind === 'feature') {
        const agentSrc = io.read(abs);
        const agentPage = (/\bclass\s+\w+\s+extends\s+(\w+)/.exec(agentSrc) || [])[1];
        const teamPage = (/\bclass\s+\w+\s+extends\s+(\w+)/.exec(clean) || [])[1];
        if ((typeRenames[agentPage] || agentPage) !== teamPage) { out.merged.push(`${agentCls}: kept separate (${teamCls} does not extend ${typeRenames[agentPage] || agentPage})`); return; }
        if (!MT.emptyClass(agentSrc)) {
          const r = MT.mergeIntoTeamClass(clean, agentSrc, { pkg, teamClass: teamCls });
          io.backup(teamPath, clean); io.write(teamPath, r.text); touched(teamPath);
          state[relTeam] = { addedImports: r.addedImports, from: agentCls, kind, at: new Date().toISOString() };
        }
        getterRenames[teamCls] = getterRenames[teamPage] || {};
      } else {
        const r = MT.mergeElements(clean, io.read(abs), { pkg });
        io.backup(teamPath, clean); io.write(teamPath, r.text); touched(teamPath);
        state[relTeam] = { addedImports: r.addedImports, from: agentCls, kind, at: new Date().toISOString() };
        getterRenames[teamCls] = r.getters;
        out.merged.push(`${agentCls} → ${teamCls} (${r.added} element(s) added, ${r.reused} reused from the team's)`);
      }
      typeRenames[agentCls] = teamCls;
      io.rm(abs); delete manifest[f.path];
      if (kind === 'feature') out.merged.push(`${agentCls} → ${teamCls}`);
    };
    // one file that cannot be read safely stays separate instead of stopping the write
    const safe = (f, kind) => { try { merge1(f, kind); } catch (e) { out.merged.push(`${path.basename(f.path, '.java')}: kept separate (${e.message})`); } };
    p.gen.files.filter((f) => /\/pageObjects\/\w+\.java$/.test(f.path)).forEach((f) => safe(f, 'page'));
    p.gen.files.filter((f) => /\/features\/\w+\.java$/.test(f.path) && !/AgentScreenText/.test(f.path)).forEach((f) => safe(f, 'feature'));
    // the generated files that remain use the team's classes, holder variables and getter names
    const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
    if (Object.keys(typeRenames).length) {
      for (const f of p.gen.files.filter((x) => /\.java$/.test(x.path))) {
        const abs = path.join(p.root, ...f.path.split('/')); if (!io.exists(abs)) continue;
        let t = io.read(abs); const before = t;
        for (const [a, b] of Object.entries(typeRenames)) t = t.replace(new RegExp(`\\b${a}\\b`, 'g'), b).replace(new RegExp(`\\b${lower(a)}\\b`, 'g'), lower(b));
        for (const [cls, map] of Object.entries(getterRenames)) {
          for (const [o, n] of Object.entries(map || {})) t = t.replace(new RegExp(`\\b(${lower(cls)}|${cls})\\.${o}\\(`, 'g'), `$1.${n}(`);
        }
        if (t !== before) { io.write(abs, t); manifest[f.path] = sha(t); }
      }
    }
  }
  // 2) test classes: "<Module>AgentTest" into the team's "<Module>Test"
  for (const f of p.gen.files.filter((x) => /\/tests\/.*Test\.java$/.test(x.path) || /Test\.java$/.test(x.path) && /package\s+tests\./.test(x.content))) {
    const abs = path.join(p.root, ...f.path.split('/')); const dir = path.dirname(abs); const base = path.basename(f.path, '.java');
    const pkg = (/^package\s+([\w.]+);/m.exec(f.content) || [])[1] || '';
    let cls = `${pkg}.${base}`; let methods = null;
    if (fwCfg.mergeIntoTeam && /AgentTest$/.test(base) && io.exists(abs)) {
      const want = `${base.replace(/AgentTest$/, 'Test')}.java`.toLowerCase();
      const teamName = io.readdir(dir).find((n) => n.toLowerCase() === want && !isAgentFile(relOf(path.join(dir, n)))) || null;
      if (teamName) {
        const teamPath = path.join(dir, teamName); const relTeam = relOf(teamPath);
        const prev = state[relTeam];
        const clean = MT.unmerge(io.read(teamPath), prev ? prev.addedImports : []);
        let r;
        try { r = MT.mergeIntoTeamClass(clean, io.read(abs), { pkg, teamClass: teamName.replace(/\.java$/, '') }); } catch (e) { out.merged.push(`${base}: kept separate (${e.message})`); entries.push({ cls, methods }); continue; }
        io.backup(teamPath, clean); io.write(teamPath, r.text); touched(teamPath);
        io.rm(abs); delete manifest[f.path];
        state[relTeam] = { addedImports: r.addedImports, from: base, methods: r.methods, at: new Date().toISOString() };
        cls = `${pkg}.${teamName.replace(/\.java$/, '')}`; methods = r.methods; renames[`${pkg}.${base}`] = cls;
        out.merged.push(`${base} → ${teamName} (${r.methods.length} runnable test(s))`);
      }
    }
    entries.push({ cls, methods });
  }
  // AGENT.Generated.xml lists the team class instead of the merged one
  const agentSuite = p.gen.files.map((f) => f.path).find((k) => /AGENT\.Generated\.xml$/.test(k));
  if (agentSuite && Object.keys(renames).length) {
    const sp = path.join(p.root, ...agentSuite.split('/'));
    if (io.exists(sp)) {
      let x = io.read(sp); for (const [a, b] of Object.entries(renames)) x = x.split(`"${a}"`).join(`"${b}"`);
      io.write(sp, x); manifest[agentSuite] = sha(x);
    }
  }
  if (fwCfg.suiteFile) {
    const sp = path.join(p.root, ...fwCfg.suiteFile.split('/'));
    if (!fs.existsSync(sp)) throw new Error(`The suite ${fwCfg.suiteFile} is not in the project any more.`);
    const xml = io.read(sp);
    io.backup(sp, MT.stripSuite(xml));
    const r = MT.registerInSuite(xml, entries);
    io.write(sp, r.text); touched(sp);
    state.__suite = fwCfg.suiteFile;
    out.suite = { file: fwCfg.suiteFile, added: r.added };
  }
  if (dryRun) {
    // what the preview shows: every generated file that stays (with the renames) and every team file with its block
    out.files = [];
    for (const f of p.gen.files) {
      const a = path.join(p.root, ...f.path.split('/'));
      if (overlay.get(a) !== null) out.files.push({ path: f.path, content: overlay.get(a) });
    }
    for (const rel of out.teamFiles) out.files.push({ path: rel, content: overlay.get(path.join(p.root, ...rel.split('/'))), team: true });
    out.removed = p.gen.files.filter((f) => overlay.get(path.join(p.root, ...f.path.split('/'))) === null).map((f) => f.path);
    return out;
  }
  fs.writeFileSync(statePath, JSON.stringify(state, null, 1));
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
  return out;
};

/**
 * AI-first generation (C64): GitHub Copilot writes the scripts, the agent checks, writes, compiles and asks Copilot to
 * fix compile errors. Result saved to <client>/ai-generate-last.json. Needs Copilot inside VS Code (vscode.lm).
 */
Panel.prototype.runAiGenerate = async function runAiGenerate(clientId, ids) {
  if (vscode.__standalone || !vscode.lm) {
    const e = new Error('Direct Copilot generation runs in VS Code. In IntelliJ use "Generate with AI (Copilot)", which hands the work to Copilot Chat.'); e.code = 'AI_UNAVAILABLE'; throw e;
  }
  const list = [...new Set((ids || []).map(String).filter(Boolean))].slice(0, 15);
  if (!list.length) throw new Error('Choose one or more test cases first.');
  const d = this.lastDoctor || (this.lastDoctor = await doctor.diagnose({ toolsDir: this.toolsDir() }));
  const reviewId = this.reviewSnapshot('ai', `Copilot wrote ${list.join(', ')}`, list);   // D65: checked before it is kept
  const out = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'GitHub Copilot is writing the test scripts' }, async (progress) => aiGenerate({
    store: this.store, clientId, ids: list,
    complete: (prompt, opts) => this.copilot.complete(prompt, { feature: 'ai generation', ...opts }),
    compile: async (root) => {
      if (!d.paths.maven) return { ok: true, output: 'Maven not found — not compiled.', skipped: true };
      const m = await this.mavenFor(root, { clientId }); const r = await doctor.run(d.paths.maven, ['-B', '-q', 'test-compile'], { cwd: m.cwd, timeout: 900000, env: m.env });
      return { ok: r.ok, output: r.ok ? '' : r.out.slice(-6000) };
    },
    report: (m) => progress.report({ message: m }),
  }));
  if (reviewId) out.reviewId = reviewId;
  fs.writeFileSync(path.join(this.store.dir(clientId), 'ai-generate-last.json'), JSON.stringify(out, null, 1));
  return out;
};

/** D65: the Reviewer on previewed files (compared with the project on disk) — shown before anything is written. */
Panel.prototype.previewReview = function previewReview(ctx, root, files) {
  try {
    const all = require('./review/workSession').projectFiles(root);
    const changes = files.map((f) => ({ path: f.path, before: all[f.path] ? fs.readFileSync(all[f.path], 'utf8') : null, after: f.content }));
    const existing = Object.entries(all).filter(([rel]) => /\.java$/i.test(rel) && !files.some((f) => f.path === rel)).map(([rel, abs]) => ({ path: rel, content: fs.readFileSync(abs, 'utf8') }));
    const db = ctx.repo.load(); const known = new Set(); for (const e of Object.values(db.elements || {})) for (const st of e.strategies || []) known.add(st.value);
    const r = REVIEWER.review({ changes, existing, known, origin: 'rules' });
    return { verdict: r.verdict, findings: r.findings.filter((x) => x.level !== 'info').slice(0, 60), info: r.findings.filter((x) => x.level === 'info').length };
  } catch (e) { return { verdict: 'unknown', findings: [], error: e.message }; }
};

/** D65: copy the project before a change so the Reviewer can check it and a person can undo it. Never stops the work. */
Panel.prototype.reviewSnapshot = function reviewSnapshot(origin, label, cases) {
  try { return Panel.prototype.handlers.reviewBegin.call(this, { origin, label, cases }).id; } catch { return null; }
};

Panel.prototype.genWriteStyled = async function genWriteStyled(p) {
  const written = CG.writeGenerated(p.root, p.gen.files);
  if (Object.keys(p.gen.fingerprints || {}).length) {
    // self-healing descriptions of the elements the tests use: merged, newest capture wins
    const fpPath = path.join(p.root, 'src', 'test', 'resources', 'healing', 'fingerprints.json');
    let fps = {}; try { fps = JSON.parse(fs.readFileSync(fpPath, 'utf8')); } catch { fps = {}; }
    Object.assign(fps, p.gen.fingerprints);
    fs.mkdirSync(path.dirname(fpPath), { recursive: true });
    fs.writeFileSync(fpPath, JSON.stringify(fps, null, 1));
  }
  if (p.cloned && fs.existsSync(this.runtimeJar())) installRuntime(p.root, this.runtimeJar());
  // agent-owned copy: generated classes that are no longer written (renamed modules) are removed, unless edited
  // generated classes no longer written are removed — only files the agent wrote and nobody changed since
  const removed = CG.removeStaleGenerated(p.root, new Set(p.gen.files.map((f) => f.path)), (rel) => /\.java$|AGENT\.Generated\.xml$/.test(rel));
  if (removed.length) written.removed = removed;
  // the person chose: generated tests inside the team's own classes and/or registered in the team's suite (D40)
  const fwCfg = (this.store.get(p.clientId) || {}).framework || {};
  if (fwCfg.mergeIntoTeam || fwCfg.suiteFile) written.team = this.applyTeamMerge(p, fwCfg);
  const appended = [];
  for (const a of p.gen.appends) {
    const file = path.join(p.root, ...a.file.split('/'));
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const merged = CG.mergeTestData(before, a.entries, { overwrite: a.overwrite });
    if (merged.added.length || merged.replaced.length) {
      if (!fs.existsSync(`${file}.agent-backup`)) fs.writeFileSync(`${file}.agent-backup`, before);   // one-time copy of the original
      fs.writeFileSync(file, merged.text);
    }
    appended.push({ file: a.file, label: a.label, added: merged.added, replaced: merged.replaced, conflicts: merged.conflicts });
  }
  let compile = { ran: false };
  const d = this.lastDoctor || await doctor.diagnose({ toolsDir: this.toolsDir() });
  if (d.paths.maven) {
    compile = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Compiling the project with the generated tests…' },
      async () => { const m = await this.mavenFor(p.root, { clientId: p.clientId }); const r = await doctor.run(d.paths.maven, ['-B', '-q', 'test-compile'], { cwd: m.cwd, timeout: 1800000, env: m.env }); return { ran: true, ok: r.ok, output: r.ok ? '' : r.out.slice(-4000) }; });
  }
  const cs = new CaseStore(this.store.dir(p.clientId));
  new RunStore(this.store.dir(p.clientId)).recordAutomation(p.gen.cases);
  if (!compile.ran || compile.ok) {
    cs.recordGenerated(p.gen.cases.filter((c) => !c.draft).map((c) => c.key), p.gen.cases.filter((c) => c.draft).map((c) => c.key));
  }
  this.pendingGen = null;
  return { styled: true, written, appended, notes: p.gen.notes, compile, testData: { added: [], conflicts: [] },
    cases: p.gen.cases.map((c) => ({ id: c.id, draft: c.draft, method: c.method, testClass: c.testClass })) };
};

Panel.prototype.scanAndSave = function scanAndSave(id, framework) {
  const report = scanFramework(framework.path);
  // copy of another client's framework: that framework's CURRENT learned style, with this client's packages and login
  const srcStyle = framework.clonedFrom && framework.inherit ? this.store.readJson(framework.clonedFrom, 'style.json') : null;
  const inherited = srcStyle ? inheritStyle(srcStyle, framework.inherit.m, framework.inherit.login) : null;
  if (inherited) report.profile.source = 'cloned';
  this.store.writeJson(id, 'framework-scan.json', report);
  this.store.writeJson(id, 'framework-profile.json', report.profile);
  // existing frameworks: learn the house style so generated tests look like the team's own (C26)
  if (inherited) {
    this.store.writeJson(id, 'style.json', inherited);      // copy of another client's framework: its style (C44)
  } else if (report.profile.source !== 'generated') {
    try {
      // the team's style comes from the team's code only — never from classes the agent generated earlier
      const agentFiles = CG.generatedFiles(framework.path);
      const st = learnStyle(framework.path, { ...report, classes: (report.classes || []).filter((x) => !agentFiles.has(String(x.file || '').replace(/\\/g, '/'))) });
      // self-healing added to this framework (frameworkAddHealing): generated tests get healing descriptions
      try { st.healing = /AgentSupport\.healTap\(/.test(fs.readFileSync(path.join(framework.path, 'src', 'test', 'java', 'utils', 'MobileDriverUtility.java'), 'utf8')); } catch { st.healing = false; }
      this.store.writeJson(id, 'style.json', st);
    } catch (e) { this.store.writeJson(id, 'style.json', null); console.error('style learning failed', e); }
  } else {
    this.store.writeJson(id, 'style.json', null);            // agent-created framework: its own generator is used
  }
  // seed the locator repository with the locators already in the project (never overwrites)
  // the agent's own generated classes are not imported back (their elements came from the repository already)
  const generated = new Set([...CG.generatedFiles(framework.path)].map((f) => path.basename(f, '.java')));
  new LocatorRepo(this.store.dir(id)).importFromScan(report.locators.rows.filter((r) => !generated.has(r.class)), { classPrefix: report.conventions.naming.classPrefix });
  const c = this.store.get(id);
  c.framework = { ...framework, lastScanAt: report.scannedAt, scenario: report.assessment.scenario };
  this.store.save(c);
  return { state: this.state() };
};

/** Trim the full scan report to what the UI shows. */
function summarise(r) {
  const roles = {};
  for (const [k, v] of Object.entries(r.roles || {})) roles[k] = { label: v.label || (ROLE_INFO[k] || {}).label, explain: v.explain, count: v.classes.length, sample: v.classes.slice(0, 40) };
  const caps = {};
  for (const [k, v] of Object.entries(r.capabilities || {})) caps[k] = { label: v.label, explain: v.explain, count: v.files.length };
  const l = r.locators || {};
  return {
    root: r.root, scannedAt: r.scannedAt, fileCount: r.fileCount, truncated: r.truncated, durationMs: r.durationMs,
    javaFiles: (r.classes || []).length, parseErrors: (r.parseErrors || []).length,
    build: { tool: r.build.tool, file: r.build.file, javaVersion: r.build.javaVersion, libraries: r.build.libraries, dependencyCount: r.build.dependencies.length },
    roles, capabilities: caps, assessment: r.assessment, conventions: r.conventions, profile: r.profile,
    locators: { total: l.total, elements: l.elements, byStrategy: l.byStrategy, byPlatform: l.byPlatform, xpathShare: l.xpathShare,
      caseDuplicates: (l.caseDuplicates || []).slice(0, 25), valueDuplicates: (l.valueDuplicates || []).slice(0, 25),
      caseDuplicateCount: (l.caseDuplicates || []).length, valueDuplicateCount: (l.valueDuplicates || []).length },
    suites: r.suites, agentFiles: r.agentFiles, ci: r.ci, propertiesCount: r.properties.length, dataFileCount: r.dataFiles.length, featureFileCount: r.featureFiles.length,
  };
}

// 0.10.29: App Lab (bug reproducer, build compare, bug hunter, network lab, language check)
require('./lab/handlers').install(Panel, { loginFromTestData });
require('./improve/handlers').install(Panel);

module.exports = { Panel, summarise };
