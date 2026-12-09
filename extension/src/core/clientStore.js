'use strict';
/**
 * Multi-client configuration store (chunk C02).
 *
 * Layout (one folder per client, nothing shared between clients):
 *   <home>/clients/<clientId>/client.json            settings for the client
 *   <home>/clients/<clientId>/framework/              ZIP-uploaded framework (if uploaded as ZIP)
 *   <home>/clients/<clientId>/framework-scan.json     last scan report
 *   <home>/clients/<clientId>/framework-profile.json  conventions used by the generator
 *
 * Pure Node — no `vscode` import, so it is unit-testable.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ID_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;
const SECRET_REF_RE = /^(env):[A-Za-z_][A-Za-z0-9_]*$/;

function defaultHome() { return path.join(os.homedir(), 'MobileAutomationAgent'); }

/**
 * A folder saved on another computer or by another Windows user, found again here (D50):
 * C:\Users\<old>\MobileAutomationAgent\… -> this agent's home; C:\Users\<old>\Downloads\X -> <this user>\Downloads\X,
 * also inside OneDrive folders (Desktop, Documents and Downloads are often moved there). null when not found.
 */
function relocate(oldPath, home = defaultHome(), userHome = os.homedir()) {
  const parts = String(oldPath).split(/[\\/]+/);
  const agent = parts.findIndex((p) => p.toLowerCase() === 'mobileautomationagent');
  const cands = [];
  if (agent >= 0) cands.push(path.join(home, ...parts.slice(agent + 1)));
  const users = parts.findIndex((p) => p.toLowerCase() === 'users');
  if (users >= 0 && parts.length > users + 2) {
    const rest = parts.slice(users + 2);
    const bases = [userHome];
    try { for (const e of fs.readdirSync(userHome)) if (/^OneDrive/i.test(e)) bases.push(path.join(userHome, e)); } catch { /* no home listing */ }
    for (const b of bases) {
      cands.push(path.join(b, ...rest));
      if (/^OneDrive/i.test(rest[0] || '')) cands.push(path.join(b, ...rest.slice(1)));   // was in OneDrive, now not (or the other way)
    }
  }
  return cands.find((p) => fs.existsSync(p)) || null;
}

/** "Acme Bank – Consumer" -> "acme-bank-consumer" */
function slugify(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '')
    .trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
}

function emptyClient(name, opts = {}) {
  const id = slugify(name);
  return {
    schemaVersion: 1,
    id,
    name: String(name || '').trim(),
    createdAt: new Date().toISOString(),
    projects: [],
    environments: [],
    framework: null,          // { sourceType: 'folder'|'zip', path, originalName, lastScanAt, scenario }
    locatorForge: { url: opts.locatorForgeUrl || '' },
    ai: { allowScreenshots: false },
  };
}

/** Returns a list of human-readable problems; empty list = valid. */
function validateClient(c) {
  const errs = [];
  if (!c || typeof c !== 'object') return ['Client settings are missing.'];
  if (!c.name || !String(c.name).trim()) errs.push('Please enter a client name.');
  if (!ID_RE.test(c.id || '')) errs.push('The client name must contain at least one letter or number.');
  // two environments called "QA" make the Run page ambiguous (MAA-023)
  const envNames = (c.environments || []).map((e) => String(e.name || '').trim().toLowerCase()).filter(Boolean);
  const dupEnv = envNames.find((n, i) => envNames.indexOf(n) !== i);
  if (dupEnv) errs.push(`There are two environments called "${(c.environments.find((e) => String(e.name || '').trim().toLowerCase() === dupEnv) || {}).name}". Give each environment its own name.`);
  for (const env of c.environments || []) {
    if (!env.name) errs.push('Every environment needs a name (for example "QA" or "UAT").');
    for (const [key, val] of Object.entries(env.secrets || {})) {
      if (!SECRET_REF_RE.test(String(val))) {
        errs.push(`Secret "${key}" in environment "${env.name}" must be a reference like env:MY_PASSWORD, not the password itself. Store the real value in a Windows/macOS environment variable.`);
      }
    }
  }
  if (c.locatorForge && c.locatorForge.url && !/^https?:\/\/[^\s]+$/i.test(c.locatorForge.url)) {
    errs.push('The LocatorForge address must start with http:// or https://');
  }
  return errs;
}

class ClientStore {
  constructor(home) { this.home = home || defaultHome(); this.root = path.join(this.home, 'clients'); }

  dir(id) {
    if (!ID_RE.test(id || '')) throw new Error(`Invalid client id "${id}"`);
    return path.join(this.root, id);
  }

  list() {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && ID_RE.test(d.name))
      .map((d) => this.get(d.name))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id) {
    let c; try { c = JSON.parse(fs.readFileSync(path.join(this.dir(id), 'client.json'), 'utf8')); } catch { return null; }
    // the agent's data was copied from another computer or user (D50): find the project again under this user's folders
    const fw = c && c.framework;
    if (fw && fw.path && !fs.existsSync(fw.path)) {
      const found = relocate(fw.path, this.home);
      if (found) { fw.movedFrom = fw.path; fw.path = found; try { this.save(c); } catch { /* read-only: still use it */ } }
    }
    return c;
  }

  exists(id) { return fs.existsSync(path.join(this.dir(id), 'client.json')); }

  create(name, opts = {}) {
    const c = emptyClient(name, opts);
    // a name in Arabic, Chinese… has no Latin letters for the folder name: give it an internal id (MAA-006)
    if (!c.id && c.name) { let n = 1; while (this.exists(`client-${n}`)) n++; c.id = `client-${n}`; }
    const errs = validateClient(c);
    if (errs.length) throw new Error(errs.join(' '));
    if (this.exists(c.id)) {
      const other = this.get(c.id);
      throw new Error(other && other.name !== c.name ? `A client called "${other.name}" already exists, and "${c.name}" is the same name. Choose that client, or give the new one a clearly different name.` : `A client called "${c.name}" already exists.`);
    }
    this.save(c);
    return c;
  }

  save(c) {
    const errs = validateClient(c);
    if (errs.length) throw new Error(errs.join(' '));
    c.updatedAt = new Date().toISOString();
    const d = this.dir(c.id);
    fs.mkdirSync(d, { recursive: true });
    const tmp = path.join(d, 'client.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
    fs.renameSync(tmp, path.join(d, 'client.json'));     // atomic replace
    return c;
  }

  writeJson(id, file, data) {
    const d = this.dir(id); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, file), JSON.stringify(data, null, 2));
  }

  readJson(id, file) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir(id), file), 'utf8')); } catch { return null; }
  }
}

module.exports = { ClientStore, slugify, validateClient, emptyClient, defaultHome, relocate };
