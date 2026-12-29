'use strict';
const vscode = require('vscode');
const { Panel } = require('./panel');
const { runCopilotSelfTest } = require('./ai/selfTest');
const path = require('path');

function activate(context) {
  const panel = new Panel(context);
  activePanel = panel;
  context.subscriptions.push(
    vscode.commands.registerCommand('mobileAgent.open', () => panel.show()),
    vscode.commands.registerCommand('mobileAgent.uploadFramework', () => panel.show('framework')),
    vscode.commands.registerCommand('mobileAgent.copilotSelfTest', () => selfTest(panel)),
  );
  // vscode://ShashidharYadala.mobile-automation-agent/open[?section=import] opens the panel;
  // .../copilot-selftest runs the same Copilot self-test as the command (made-up data only)
  if (vscode.window.registerUriHandler) {
    context.subscriptions.push(vscode.window.registerUriHandler({ handleUri(uri) {
      if (uri.path === '/copilot-selftest') selfTest(panel);
      if (uri.path === '/ai-generate') {
        const q = new URLSearchParams(uri.query || '');
        const client = q.get('client'); const ids = String(q.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
        panel.show('cases');
        panel.runAiGenerate(client, ids).then((r) => vscode.window.showInformationMessage(`Copilot wrote ${r.written.length} file(s) for ${ids.length - r.missingIds.length} of ${ids.length} test case(s); compile: ${r.compile ? (r.compile.ok ? 'OK' : 'failed') : 'not run'}.`),
          (err) => vscode.window.showWarningMessage(`AI generation: ${err.message}`));
      }
      if (uri.path === '/open') panel.show((/(?:^|&)section=([\w-]+)/.exec(uri.query || '') || [])[1]);
    } }));
  }
  // D54: the person added a client's project to a one-folder window; VS Code restarted the extensions: open the panel again
  const reopen = context.globalState.get(Panel.REOPEN_KEY);
  if (reopen) {
    context.globalState.update(Panel.REOPEN_KEY, undefined);
    if (Date.now() - (reopen.at || 0) < 2 * 60 * 1000) panel.show(reopen.section);
  }
  // open the panel by itself right after the extension is installed or updated (once per version)
  const version = (context.extension && context.extension.packageJSON.version) || '';
  const shown = context.globalState.get('mobileAgent.openedForVersion');
  if (version && shown !== version && vscode.workspace.getConfiguration('mobileAgent').get('openAfterInstall') !== false) {
    context.globalState.update('mobileAgent.openedForVersion', version);
    panel.show();
  }
  // Activity Bar icon -> "Sections" list; clicking an item opens the agent at that section
  context.subscriptions.push(vscode.commands.registerCommand('mobileAgent.openSection', (s) => panel.show(s)));
  if (vscode.window.registerTreeDataProvider) {
    context.subscriptions.push(vscode.window.registerTreeDataProvider('mobileAgent.sections', sectionsTree()));
  }
  const sb = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  sb.text = '$(device-mobile) Mobile Agent';
  sb.tooltip = 'Open Mobile Automation Agent';
  sb.command = 'mobileAgent.open';
  sb.show();
  context.subscriptions.push(sb);
  // the agent as an MCP server for Copilot's agent mode (read-only tools, src/mcp/server.js, D36)
  if (vscode.lm && vscode.lm.registerMcpServerDefinitionProvider && vscode.McpStdioServerDefinition) {
    context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider('mobileAgent.mcp', {
      provideMcpServerDefinitions: async () => {
        let java = 'java';
        try { const d = panel.lastDoctor || (panel.lastDoctor = await require('./env/doctor').diagnose({ toolsDir: panel.toolsDir() })); if (d.paths.java) java = d.paths.java; } catch { /* PATH java */ }
        // VS Code's own runtime runs the script as plain Node (no separate Node install needed)
        return [new vscode.McpStdioServerDefinition('Mobile Automation Agent', process.execPath, [path.join(context.extensionPath, 'src', 'mcp', 'server.js')],
          { ELECTRON_RUN_AS_NODE: '1', MAA_HOME: panel.store.home, MAA_JAVA: java, MAA_RUNTIME_JAR: panel.runtimeJar() }, version)];
      },
    }));
  }
  if (vscode.lm && vscode.lm.onDidChangeChatModels) {
    context.subscriptions.push(vscode.lm.onDidChangeChatModels(() => panel.post({ type: 'copilotChanged' })));
  }
  return { panel };
}

async function selfTest(panel) {
  const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Mobile Automation Agent: testing GitHub Copilot (made-up sample data only)…' },
    () => runCopilotSelfTest(panel.copilot, panel.store.home));
  const failed = r.steps.filter((s) => !s.ok).map((s) => s.name);
  const msg = `Copilot self-test: ${r.passed} of ${r.total} passed${r.model ? ` (model ${r.model})` : ''}.${failed.length ? ` Not passed: ${failed.join('; ')}.` : ''}`;
  (r.passed === r.total ? vscode.window.showInformationMessage : vscode.window.showWarningMessage)(msg);
  return r;
}

// same sections and order as the panel's menu (media/panel.js NAV)
const SECTIONS = [
  ['Prerequisites', 'checklist', [['home', 'Getting started'], ['clients', 'Clients & apps'], ['framework', 'Automation framework'], ['setup', 'Computer setup'], ['cloud', 'Cloud devices'], ['ai', 'GitHub Copilot'], ['locatorforge', 'LocatorForge']]],
  ['Automate', 'wand', [['fdoctor', 'Framework Doctor'], ['import', 'Import test cases'], ['cases', 'Test cases'], ['screen', 'Screen analyzer'], ['generator', 'Generate scripts'], ['locators', 'Locator repository']]],
  ['Run', 'play', [['execution', 'Run tests'], ['reports', 'Reports & history'], ['dashboard', 'Dashboard']   /* Self-healing: phase 2 */]],
  ['Help', 'question', [['glossary', 'Words explained']]],
];

function sectionsTree() {
  return {
    getTreeItem: (e) => e,
    getChildren: (e) => {
      if (!e) {
        return [Object.assign(new vscode.TreeItem('Open Mobile Automation Agent'), {
          iconPath: new vscode.ThemeIcon('device-mobile'), command: { command: 'mobileAgent.open', title: 'Open' }, tooltip: 'Open the agent (Ctrl+Alt+M)',
        })].concat(SECTIONS.map(([g, icon, items]) => Object.assign(new vscode.TreeItem(g, vscode.TreeItemCollapsibleState[g === 'Prerequisites' || g === 'Help' ? 'Collapsed' : 'Expanded']), { iconPath: new vscode.ThemeIcon(icon), items })));
      }
      return (e.items || []).map(([id, label]) => Object.assign(new vscode.TreeItem(label), {
        command: { command: 'mobileAgent.openSection', title: label, arguments: [id] }, tooltip: `Open "${label}"`,
      }));
    },
  };
}

let activePanel = null;
/** A cloud phone opened from the Screen analyzer is closed with VS Code, so it stops using cloud minutes. */
function deactivate() {
  try { if (activePanel && activePanel.stopKeptTunnels) activePanel.stopKeptTunnels(); } catch { /* closing anyway */ }   // 0.10.28
  const cs = activePanel && activePanel.cloudScreen; return cs ? cs.close('VS Code closed').catch(() => {}) : undefined;
}

module.exports = { activate, deactivate };
