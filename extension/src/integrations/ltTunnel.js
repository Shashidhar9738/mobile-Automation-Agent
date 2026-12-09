'use strict';
/**
 * D61: LambdaTest tunnel for team frameworks. Some team frameworks start the tunnel themselves through the
 * LambdaTest Java library, which downloads/updates LT.exe first; on networks that block that download the file is
 * replaced by a block page and every session is refused ("tunnel is not running"). When the project already has a
 * real LT.exe in .lambdatest/, the agent starts it before the run (with the tunnel name the team's code uses) and
 * stops it afterwards; the framework then sees LT.exe running and skips its own start. The key never appears in logs.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const MIN_SIZE = 1024 * 1024;   // the real LT.exe is ~25 MB; a blocked download leaves a few KB

function tunnelNameIn(root) {
  const dirs = [path.join(root, 'src', 'test', 'java'), path.join(root, 'src', 'main', 'java')];
  const stack = dirs.filter((d) => fs.existsSync(d));
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name.endsWith('.java')) {
        const t = fs.readFileSync(p, 'utf8');
        if (!t.includes('com.lambdatest.tunnel')) continue;
        const m = t.match(/TUNNEL_NAME\s*=\s*"([^"]+)"/) || t.match(/"tunnelName"\s*,\s*"([^"]+)"/);
        if (m) return m[1];
      }
    }
  }
  return null;
}

/** { exe, name } when the project starts a LambdaTest tunnel itself and has LT.exe; { broken } when LT.exe is not real. */
function findTeamTunnel(root) {
  const exe = path.join(root, '.lambdatest', process.platform === 'win32' ? 'LT.exe' : 'LT');
  const name = tunnelNameIn(root);
  if (!name) return null;
  if (!fs.existsSync(exe)) return { name, missing: exe };
  if (fs.statSync(exe).size < MIN_SIZE) return { name, broken: exe };
  return { exe, name };
}

function startTunnel({ exe, name, user, key, logFile, timeoutMs = 120000 }) {
  return new Promise((resolve, reject) => {
    // 0.10.4: the login goes in a config file only this Windows user can read (never on the command line, where any
    // program can see it in the process list); the file is deleted as soon as the tunnel has connected, failed or stopped.
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), "maa-lt-"));
    const cfg = path.join(cfgDir, "lt.yaml");
    const q = (v) => JSON.stringify(String(v));
    fs.writeFileSync(cfg, `user: ${q(user)}
key: ${q(key)}
tunnelName: ${q(name)}
`, { mode: 0o600 });
    const dropCfg = () => { try { fs.rmSync(cfgDir, { recursive: true, force: true }); } catch { /* temp */ } };
    let child;
    try { child = spawn(exe, ["--config", cfg], { cwd: path.dirname(exe), windowsHide: true }); } catch (e) { dropCfg(); throw e; }
    const hide = (s) => String(s).split(key).join('****').replace(/\x1b\[[0-9;]*m/g, '');
    let done = false; let seen = '';
    const finish = (err) => { if (done) return; done = true; clearTimeout(timer); dropCfg(); if (err) { try { child.kill(); } catch { /* gone */ } reject(err); } else resolve(child); };
    const onData = (b) => {
      const s = hide(b); seen = (seen + s).slice(-4000);
      if (logFile) try { fs.appendFileSync(logFile, s); } catch { /* log only */ }
      if (/start testing|tunnel (is )?(now )?connected|secure connection established/i.test(s)) finish();
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('error', (e) => finish(new Error(`The LambdaTest tunnel could not start: ${hide(e.message)}`)));
    child.on('exit', (code) => {
      // LambdaTest makes the tunnel update itself; where the network blocks that download the new LT.exe is broken:
      // put the working one back and say what is needed (the newest LT_Windows.zip), instead of a raw log line.
      const old = path.join(path.dirname(exe), '.LT.exe.old');
      const m = seen.match(/update from version (\S+) to (\S+)/i);
      if (m && /corrupted|failed to restart/i.test(seen)) {
        try { if (fs.existsSync(old) && fs.statSync(old).size >= MIN_SIZE) { fs.copyFileSync(old, exe); fs.unlinkSync(old); } } catch { /* leave as is */ }
        return finish(new Error(`LambdaTest requires tunnel version ${m[2]}, but this network blocks its download, so the tunnel cannot start (the working ${m[1]} was put back). Download the newest LT_Windows.zip from https://downloads.lambdatest.com/tunnel/v3/windows/64bit/LT_Windows.zip on another network (e.g. a phone hotspot), unzip LT.exe into ${path.dirname(exe)}, then run again.`));
      }
      if (/status code: 401|unauthori[sz]ed|invalid (user|key|credentials)/i.test(seen)) return finish(new Error('LambdaTest refused the user name or access key, so the tunnel cannot start. Check them on the Cloud page (LambdaTest > Account settings > Password & Security shows the access key).'));
      finish(new Error(`The LambdaTest tunnel stopped (exit ${code}). ${seen.trim().split(/\r?\n/).slice(-3).join(' ')}`));
    });
    const timer = setTimeout(() => finish(new Error('The LambdaTest tunnel did not connect within 2 minutes.')), timeoutMs);
  });
}

const DOWNLOAD = 'https://downloads.lambdatest.com/tunnel/v3/windows/64bit/LT_Windows.zip';
const real = (f) => { try { return fs.statSync(f).size >= MIN_SIZE; } catch { return false; } };

/**
 * Everything a person needs to know about the tunnel of one client (0.10.2), without starting it:
 *  - team: the team's code starts a tunnel (com.lambdatest.tunnel); the agent starts the project's .lambdatest/LT.exe
 *    first with the same name, so the framework finds it running.
 *  - agent: a project the agent created; the agent starts LT.exe itself and adds tunnel=true + tunnelName to the
 *    LambdaTest options of the run.
 *  - none: a team project that never asks for a tunnel (nothing to start).
 * state: ready | missing | broken. The access key is never part of it.
 */
function tunnelInfo(root, { generated, toolsDir, clientId } = {}) {
  const exeName = process.platform === 'win32' ? 'LT.exe' : 'LT';
  const inProject = path.join(root, '.lambdatest', exeName);
  if (!generated) {
    const name = tunnelNameIn(root);
    if (!name) return { kind: 'none' };
    return { kind: 'team', name, exe: inProject, state: !fs.existsSync(inProject) ? 'missing' : real(inProject) ? 'ready' : 'broken', download: DOWNLOAD };
  }
  const places = [inProject, toolsDir && path.join(toolsDir, 'lambdatest', exeName)].filter(Boolean);
  const exe = places.find(real) || places.find((f) => fs.existsSync(f)) || places[places.length - 1];
  const name = `maa-${String(clientId || 'client').replace(/[^\w-]/g, '-')}`;
  return { kind: 'agent', name, exe, places, state: !fs.existsSync(exe) ? 'missing' : real(exe) ? 'ready' : 'broken', download: DOWNLOAD };
}

/** Whether a run uses the tunnel: team projects unless switched off, agent projects only when switched on. */
function wanted(info, prop) {
  if (!info || info.kind === 'none') return false;
  const v = String(prop || '');
  return info.kind === 'team' ? v !== 'false' : v === 'true';
}

/** What to do when the tunnel cannot start, in words a person can follow. */
function problem(info) {
  if (!info || info.state === 'ready') return null;
  const why = info.state === 'broken' ? `${info.exe} is not the real LambdaTest tunnel (a blocked download leaves a small file instead)` : `the tunnel program is not at ${info.exe}`;
  return `The LambdaTest tunnel "${info.name}" cannot start: ${why}. Download ${DOWNLOAD} (on another network if this one blocks it), unzip LT.exe to ${info.exe}, then run again — or switch the tunnel off if the app does not need your company network.`;
}

module.exports = { findTeamTunnel, startTunnel, tunnelNameIn, tunnelInfo, wanted, problem, DOWNLOAD };
