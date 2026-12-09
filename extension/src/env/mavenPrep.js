'use strict';
/**
 * Checked before every Maven build or run, and corrected where that is safe (D48):
 *
 *  1. Where is pom.xml?  Missing in the project folder but in exactly one sub-folder (an unzipped copy, a folder moved
 *     one level down): that folder is used. Missing in a project the AGENT created (.mobile-agent/framework.json,
 *     type "standard"): pom.xml is written again from the generator. Otherwise: a plain message, nothing guessed.
 *  2. Which Java?  The project asks for Java N (maven.compiler.release / source / <release> / java.version). The newest
 *     installed JDK that is >= N is used. An agent-created project asking for more than 11 is set to 11 (D47: its
 *     libraries are Java 11 classes), with a backup. A team's own pom.xml is never changed: when no installed JDK is new
 *     enough, the message says which one to install.
 *
 * Every change is reported in `fixed` (plain sentences) so the panel can show what was corrected.
 */
const fs = require('fs');
const path = require('path');
const doctor = require('./doctor');

const AGENT_JAVA = 11;
const SKIP = /^(\.git|\.idea|\.vscode|node_modules|target|lib-repo|\.mobile-agent|reports|logs)$/i;

function readMarker(root) {
  try { const m = JSON.parse(fs.readFileSync(path.join(root, '.mobile-agent', 'framework.json'), 'utf8')); return m && m.generator === 'mobile-automation-agent' ? m : null; } catch { return null; }
}

/** pom.xml files up to `depth` folders below root (not inside build output or libraries). */
function findPoms(root, depth = 2) {
  const out = [];
  const walk = (dir, d) => {
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isFile() && e.name === 'pom.xml' && dir !== root) out.push(dir);
      else if (e.isDirectory() && d < depth && !SKIP.test(e.name)) walk(path.join(dir, e.name), d + 1);
    }
  };
  walk(root, 0);
  return out;
}

/** The Java version a pom.xml asks for, or null. Properties like ${java.version} are followed one step. */
function requiredJava(pomText) {
  const t = pomText.replace(/<!--[\s\S]*?-->/g, '');
  const prop = (name) => { const m = new RegExp(`<${name.replace(/\./g, '\\.')}>\\s*([^<\\s]+)\\s*</`).exec(t); return m ? m[1] : null; };
  const resolve = (v) => { const m = /^\$\{([^}]+)\}$/.exec(v || ''); return m ? prop(m[1]) : v; };
  const num = (v) => { const s = String(resolve(v) || ''); const m = /^(?:1\.)?(\d+)/.exec(s); return m ? Number(m[1]) : null; };
  const cands = [prop('maven.compiler.release'), prop('maven.compiler.source'), prop('maven.compiler.target'), prop('java.version')];
  const plug = /<artifactId>maven-compiler-plugin<\/artifactId>[\s\S]*?<\/plugin>/.exec(t);
  if (plug) for (const tag of ['release', 'source', 'target']) { const m = new RegExp(`<${tag}>\\s*([^<\\s]+)\\s*</${tag}>`).exec(plug[0]); if (m) cands.push(m[1]); }
  const nums = cands.map(num).filter((n) => n && n >= 5 && n < 100);
  return nums.length ? Math.max(...nums) : null;
}

/** Lower every Java version setting in an agent-made pom.xml to `to`. Returns the new text (or the same text). */
function lowerJava(pomText, to) {
  return pomText.replace(/(<(maven\.compiler\.(?:release|source|target)|java\.version|release|source|target)>\s*)(?:1\.)?(\d+)(\s*<\/\2>)/g,
    (all, a, tag, n, b) => (Number(n) > to ? `${a}${to}${b}` : all));
}

/**
 * @param root     the project folder the client points to
 * @param o.javas  installed JDKs [{bin, major}] (doctor.findJavas), newest first
 * @param o.regeneratePom  () => pom.xml text from the generator (only used for agent-made projects)
 * @returns {{ cwd, javaBin, javaMajor, env, fixed: string[], required }}
 */
function prepare(root, { javas = [], regeneratePom = null, baseEnv = process.env } = {}) {
  const fixed = [];
  if (!root || !fs.existsSync(root)) throw new Error(`The project folder is not there any more: ${root}. It may have been moved, renamed or removed by OneDrive. Open "Automation framework" and choose the project again.`);
  let cwd = root;
  if (!fs.existsSync(path.join(root, 'pom.xml'))) {
    const marker = readMarker(root);
    const below = findPoms(root);
    if (below.length === 1) { cwd = below[0]; fixed.push(`pom.xml is not in ${root} but in ${path.relative(root, cwd)}; that folder is used.`); }
    else if (marker && marker.type === 'standard' && regeneratePom) {
      fs.writeFileSync(path.join(root, 'pom.xml'), regeneratePom(marker));
      fixed.push('pom.xml was missing from the project the agent created; it was written again.');
    } else if (below.length > 1) {
      throw new Error(`${root} has no pom.xml, but these folders inside it do: ${below.map((b) => path.relative(root, b)).join(', ')}. Open "Automation framework" and choose the right one.`);
    } else {
      throw new Error(`${root} has no pom.xml (the file that tells Maven how to build the project), so it cannot be built. If the folder is in OneDrive, check that the file was not moved or removed; otherwise open "Automation framework" and choose the project folder again.`);
    }
  }
  const pomFile = path.join(cwd, 'pom.xml');
  let pom = fs.readFileSync(pomFile, 'utf8');
  let required = requiredJava(pom);
  const marker = readMarker(cwd) || readMarker(root);
  const usable = javas.filter((j) => j && j.major);
  const best = usable.length ? usable[0] : null;   // newest

  if (marker && marker.type === 'standard' && required && required > AGENT_JAVA) {
    const lowered = lowerJava(pom, AGENT_JAVA);
    if (lowered !== pom) {
      fs.writeFileSync(`${pomFile}.agent-backup`, pom);
      fs.writeFileSync(pomFile, lowered);
      fixed.push(`The project asked for Java ${required}; it was set to Java ${AGENT_JAVA}, which is all its libraries need, so it builds on every computer (backup: pom.xml.agent-backup).`);
      pom = lowered; required = requiredJava(pom);
    }
  }
  let java = best;
  if (required) {
    const fit = usable.filter((j) => j.major >= required);
    // prefer a real JDK folder over a shortcut (Oracle's javapath has no JAVA_HOME)
    java = fit.find((j) => fs.existsSync(path.join(path.dirname(path.dirname(j.bin)), 'lib'))) || fit[0] || null;
    if (!java) {
      throw new Error(`This project needs Java ${required}, but the newest Java on this computer is ${best ? best.major : 'none'}. Install JDK ${required} (for example "Microsoft Build of OpenJDK ${required}" or "Eclipse Temurin ${required}"), then restart VS Code. The project's own pom.xml was not changed.`);
    }
  }
  const env = doctor.javaEnv(java && java.bin, baseEnv);
  return { cwd, javaBin: java && java.bin, javaMajor: java && java.major, env, fixed, required };
}

module.exports = { prepare, requiredJava, lowerJava, findPoms, readMarker, AGENT_JAVA };
