#!/usr/bin/env node
'use strict';
/**
 * Builds the IntelliJ plugin (C60) with the Java compiler that ships inside IntelliJ (its JBR) — no Gradle, no downloads.
 *   node intellij-plugin/build.js ["C:\Program Files\JetBrains\IntelliJ IDEA Community Edition 2025.1"]
 * Output: standalone/intellij-plugin.jar (install-intellij.js copies it into IntelliJ's plugins folder).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = __dirname;
const OUT = path.join(HERE, '..', 'standalone', 'intellij-plugin.jar');
function findIde() {
  if (process.argv[2]) return process.argv[2];
  const root = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'JetBrains');
  const d = fs.readdirSync(root).filter((x) => /intellij idea/i.test(x)).sort().reverse()[0];
  if (!d) throw new Error('IntelliJ IDEA not found — pass its folder.');
  return path.join(root, d);
}
const ide = findIde();
const exe = process.platform === 'win32' ? '.exe' : '';
const javac = path.join(ide, 'jbr', 'bin', `javac${exe}`);
function findJar() {      // IntelliJ's JBR has javac but not jar: use any JDK's jar (only zips the files)
  const c = [path.join(ide, 'jbr', 'bin', `jar${exe}`)];
  if (process.env.JAVA_HOME) c.push(path.join(process.env.JAVA_HOME, 'bin', `jar${exe}`));
  for (const root of [path.join(process.env.ProgramFiles || 'C:\Program Files', 'Java'), path.join(process.env.ProgramFiles || 'C:\Program Files', 'Eclipse Adoptium')]) {
    try { for (const d of fs.readdirSync(root)) c.push(path.join(root, d, 'bin', `jar${exe}`)); } catch { /* none */ }
  }
  for (const d of String(process.env.PATH || '').split(path.delimiter)) if (d) c.push(path.join(d, `jar${exe}`));
  const hit = c.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('No "jar" tool found — install any JDK (11+).');
  return hit;
}
const jar = findJar();
const build = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-ij-'));
const classes = path.join(build, 'classes');
fs.mkdirSync(classes);
const sources = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.java')) sources.push(p); } })(path.join(HERE, 'src'));
execFileSync(javac, ['--release', '17', '-encoding', 'UTF-8', '-nowarn', '-cp', path.join(ide, 'lib', '*'), '-d', classes, ...sources], { stdio: 'inherit' });
fs.cpSync(path.join(HERE, 'resources'), classes, { recursive: true });
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'));
const xmlFile = path.join(classes, 'META-INF', 'plugin.xml');
fs.writeFileSync(xmlFile, fs.readFileSync(xmlFile, 'utf8').replace(/<version>[^<]*<\/version>/, `<version>${pkg.version}</version>`));
fs.rmSync(OUT, { force: true });
execFileSync(jar, ['--create', '--file', OUT, '-C', classes, '.'], { stdio: 'inherit' });
fs.rmSync(build, { recursive: true, force: true });
// JetBrains Marketplace zip: MobileAutomationAgent/lib/<jar> + MobileAutomationAgent/app (the agent itself, no dependencies)
const ROOT = path.join(HERE, '..');
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-ijzip-'));
const top = path.join(stage, 'MobileAutomationAgent');
fs.mkdirSync(path.join(top, 'lib'), { recursive: true });
fs.copyFileSync(OUT, path.join(top, 'lib', 'mobile-automation-agent.jar'));
for (const d of ['src', 'media', 'runtime', 'standalone']) {
  fs.cpSync(path.join(ROOT, d), path.join(top, 'app', d), { recursive: true, filter: (p) => !/intellij-plugin\.jar$|\.agent-backup$/.test(p) });
}
for (const f of ['package.json', 'README.md', 'LICENSE']) if (fs.existsSync(path.join(ROOT, f))) fs.copyFileSync(path.join(ROOT, f), path.join(top, 'app', f));
const ZIP = path.join(ROOT, `mobile-automation-agent-intellij-${pkg.version}.zip`);
fs.rmSync(ZIP, { force: true });
execFileSync(jar, ['--create', '--no-manifest', '--file', ZIP, '-C', stage, 'MobileAutomationAgent'], { stdio: 'inherit' });
fs.rmSync(stage, { recursive: true, force: true });
console.log(`Built ${ZIP} (${Math.round(fs.statSync(ZIP).size / 1024)} KB) for the JetBrains Marketplace`);
console.log(`Built ${OUT} (${Math.round(fs.statSync(OUT).size / 1024)} KB) against ${path.basename(ide)}`);
