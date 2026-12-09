#!/usr/bin/env node
'use strict';
/**
 * Adds the Mobile Automation Agent to IntelliJ IDEA (C59).
 *
 *   node standalone/install-intellij.js              install / update
 *   node standalone/install-intellij.js --uninstall  take it out again (the agent home with your clients is never touched)
 *
 * 1. Copies the agent (src, media, runtime, standalone, package.json) to %LOCALAPPDATA%\MobileAutomationAgent\app
 *    (~/.local/share/mobile-automation-agent/app elsewhere), so it no longer depends on where it was unpacked.
 * 2. Installs the IntelliJ plugin (standalone/intellij-plugin.jar, built by intellij-plugin/build.js): a "Mobile Agent"
 *    tool window with the agent inside IntelliJ. Without the jar it falls back to:
 *    Adds Tools ▸ External Tools ▸ Mobile Automation Agent ▸ (Open, Generate scripts, Run tests, Locator Finder, Stop)
 *    to every IntelliJ IDEA version found (one file per version: <config>/tools/Mobile Automation Agent.xml).
 *    IntelliJ reads it on its next start. Nothing else in IntelliJ's settings is changed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.resolve(__dirname, '..');
const uninstall = process.argv.includes('--uninstall');
const APP = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'MobileAutomationAgent', 'app')
  : path.join(os.homedir(), '.local', 'share', 'mobile-automation-agent', 'app');
const TOOL_FILE = 'Mobile Automation Agent.xml';
const PLUGIN_DIR = 'mobile-automation-agent';

function configDirs() {
  const bases = process.platform === 'win32' ? [path.join(process.env.APPDATA || '', 'JetBrains')]
    : process.platform === 'darwin' ? [path.join(os.homedir(), 'Library', 'Application Support', 'JetBrains')]
      : [path.join(os.homedir(), '.config', 'JetBrains')];
  const out = [];
  for (const b of bases) { try { for (const d of fs.readdirSync(b)) if (/^Idea(IC|IU)?\d{4}\.\d/.test(d)) out.push(path.join(b, d)); } catch { /* none */ } }
  return out;
}
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name); const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function toolsXml(node, server) {
  const tool = (name, desc, params, consoleOn = true) => `  <tool name="${xml(name)}" description="${xml(desc)}" showInMainMenu="true" showInEditor="false" showInProject="true" showInSearchPopup="true" disabled="false" useConsole="${consoleOn}" showConsoleOnStdOut="false" showConsoleOnStdErr="true" synchronizeAfterRun="true">
    <exec>
      <option name="COMMAND" value="${xml(node)}" />
      <option name="PARAMETERS" value="${xml(`"${server}" ${params}`.trim())}" />
      <option name="WORKING_DIRECTORY" value="${xml(path.dirname(path.dirname(server)))}" />
    </exec>
  </tool>`;
  return `<toolSet name="Mobile Automation Agent">
${tool('Open Mobile Automation Agent', 'Start the agent (keeps running in the Run window) and open it in the browser', '')}
${tool('Generate scripts', 'Open the agent on Generate scripts', '--section generator')}
${tool('Run tests', 'Open the agent on Run tests', '--section execution')}
${tool('Locator Finder', 'Open the agent on LocatorForge / Locator Finder', '--section locatorforge')}
${tool('Stop Mobile Automation Agent', 'Stop the running agent', '--stop')}
</toolSet>
`;
}

// GitHub Copilot for JetBrains reads MCP servers from this file; the agent adds itself under one name (C63)
const COPILOT_MCP = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'github-copilot', 'intellij', 'mcp.json');
const MCP_NAME = 'mobile-automation-agent';
function registerCopilot(remove) {
  if (!fs.existsSync(path.dirname(COPILOT_MCP))) { if (!remove) console.log('GitHub Copilot for IntelliJ not found — AI generation needs it (install it from the IntelliJ plugin marketplace, then run this again).'); return; }
  let cfg = { servers: {} };
  if (fs.existsSync(COPILOT_MCP)) {
    try { cfg = JSON.parse(fs.readFileSync(COPILOT_MCP, 'utf8')); } catch { console.log(`Could not read ${COPILOT_MCP} — left unchanged. Add the agent there by hand (see USER_GUIDE).`); return; }
    if (!fs.existsSync(`${COPILOT_MCP}.agent-backup`)) fs.copyFileSync(COPILOT_MCP, `${COPILOT_MCP}.agent-backup`);   // one-time copy of the original
  }
  cfg.servers = cfg.servers || {};
  if (remove) { if (!cfg.servers[MCP_NAME]) return; delete cfg.servers[MCP_NAME]; }
  else cfg.servers[MCP_NAME] = { type: 'stdio', command: process.execPath, args: [path.join(APP, 'src', 'mcp', 'server.js')], ...(process.env.MAA_HOME ? { env: { MAA_HOME: process.env.MAA_HOME } } : {}) };
  fs.writeFileSync(COPILOT_MCP, JSON.stringify(cfg, null, 2));
  console.log(remove ? 'Removed the agent from GitHub Copilot (IntelliJ).' : 'Connected the agent to GitHub Copilot Chat in IntelliJ (MCP server "mobile-automation-agent").');
}

function main() {
  const dirs = configDirs();
  if (uninstall) {
    for (const d of dirs) {
      const f = path.join(d, 'tools', TOOL_FILE); if (fs.existsSync(f)) { fs.unlinkSync(f); console.log(`Removed the menu from ${path.basename(d)}`); }
      const p = path.join(d, 'plugins', PLUGIN_DIR); if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); console.log(`Removed the plugin from ${path.basename(d)}`); }
    }
    registerCopilot(true);
    if (fs.existsSync(APP)) { fs.rmSync(APP, { recursive: true, force: true }); console.log(`Removed ${APP}`); }
    console.log('Done. Your clients, test cases and runs (the agent home folder) were not touched. Restart IntelliJ.');
    return;
  }
  if (path.resolve(SRC) !== path.resolve(APP)) {
    // replace the agent's own folders (not the folder itself: Windows keeps it locked while the agent or IntelliJ uses it)
    fs.mkdirSync(APP, { recursive: true });
    for (const d of ['src', 'media', 'runtime', 'standalone']) {
      const to = path.join(APP, d);
      try { fs.rmSync(to, { recursive: true, force: true }); } catch { /* in use: files are overwritten below */ }
      if (fs.existsSync(path.join(SRC, d))) copyDir(path.join(SRC, d), to);
    }
    for (const f of ['package.json', 'README.md']) if (fs.existsSync(path.join(SRC, f))) fs.copyFileSync(path.join(SRC, f), path.join(APP, f));
  }
  const version = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
  console.log(`Agent ${version} copied to ${APP}`);
  const server = path.join(APP, 'standalone', 'server.js');
  if (!dirs.length) {
    console.log('No IntelliJ IDEA settings folder found. Start IntelliJ once, then run this again — or start the agent yourself:');
    console.log(`  "${process.execPath}" "${server}"`);
    return;
  }
  const pluginJar = path.join(APP, 'standalone', 'intellij-plugin.jar');
  for (const d of dirs) {
    const toolFile = path.join(d, 'tools', TOOL_FILE);
    if (fs.existsSync(pluginJar)) {
      // the plugin: "Mobile Agent" tool window inside IntelliJ + Tools ▸ Mobile Automation Agent
      const lib = path.join(d, 'plugins', PLUGIN_DIR, 'lib');
      fs.mkdirSync(lib, { recursive: true });
      const dest = path.join(lib, 'mobile-automation-agent.jar');
      const same = fs.existsSync(dest) && fs.readFileSync(dest).equals(fs.readFileSync(pluginJar));
      if (!same) {
        try { fs.copyFileSync(pluginJar, dest); } catch (e) {
          console.log(`The plugin in ${path.basename(d)} is in use by IntelliJ. Close IntelliJ, run this again, then start IntelliJ.`); continue;
        }
      }
      if (fs.existsSync(toolFile)) fs.unlinkSync(toolFile);                 // the older browser-only menu is no longer needed
      console.log(`Installed the plugin in ${path.basename(d)} (Mobile Agent tool window, Tools ▸ Mobile Automation Agent)`);
    } else {
      fs.mkdirSync(path.join(d, 'tools'), { recursive: true });
      fs.writeFileSync(toolFile, toolsXml(process.execPath, server));
      console.log(`Added Tools ▸ External Tools ▸ Mobile Automation Agent to ${path.basename(d)}`);
    }
  }
  registerCopilot(false);
  console.log(fs.existsSync(pluginJar)
    ? 'Restart IntelliJ IDEA, then open the "Mobile Agent" panel on the right side (or Tools ▸ Mobile Automation Agent).'
    : 'Restart IntelliJ IDEA, then use Tools ▸ External Tools ▸ Mobile Automation Agent ▸ Open Mobile Automation Agent.');
  console.log(`To take it out again: node "${path.join(APP, 'standalone', 'install-intellij.js')}" --uninstall`);
}
main();
