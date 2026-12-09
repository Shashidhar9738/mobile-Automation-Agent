'use strict';
/**
 * Execution history per client (chunk C30): runs/<runId>/run.json (+ maven.log, testng-results.xml),
 * which test method automates which test case (automation.json), and the last results per test case.
 */
const fs = require('fs');
const path = require('path');

const MAX_CASE_HISTORY = 20;

class RunStore {
  constructor(clientDir) { this.dir = clientDir; this.runsDir = path.join(clientDir, 'runs'); }

  newId() {
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    let id = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    let i = 2; while (fs.existsSync(path.join(this.runsDir, id))) id = `${id.split('_')[0]}_${i++}`;
    return id;
  }

  runDir(id) { if (!/^[\w-]+$/.test(id)) throw new Error('Bad run id.'); return path.join(this.runsDir, id); }

  save(run) {
    const d = this.runDir(run.id); fs.mkdirSync(d, { recursive: true });
    const t = path.join(d, 'run.json.tmp'); fs.writeFileSync(t, JSON.stringify(run, null, 1)); fs.renameSync(t, path.join(d, 'run.json'));
    return run;
  }

  get(id) { try { return JSON.parse(fs.readFileSync(path.join(this.runDir(id), 'run.json'), 'utf8')); } catch { return null; } }

  list() {
    let ids = []; try { ids = fs.readdirSync(this.runsDir); } catch { return []; }
    return ids.map((id) => this.get(id)).filter(Boolean).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  }

  // which generated test method automates which test case
  readMap() { try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'automation.json'), 'utf8')); } catch { return {}; } }

  recordAutomation(cases) {
    const m = this.readMap();
    for (const c of cases) if (c.key && c.testClass && c.method) m[c.key] = { testClass: c.testClass, method: c.method, draft: !!c.draft, at: new Date().toISOString() };
    fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(path.join(this.dir, 'automation.json'), JSON.stringify(m, null, 1));
    return m;
  }

  /** Attach results to test cases (by the automation map) and keep the last results per case. */
  recordCaseResults(run) {
    const map = this.readMap(); const byMethod = new Map(Object.entries(map).map(([k, v]) => [`${v.testClass}#${v.method}`, k]));
    let hist = {}; try { hist = JSON.parse(fs.readFileSync(path.join(this.dir, 'case-results.json'), 'utf8')); } catch { /* first */ }
    const linked = [];
    for (const t of run.tests || []) {
      const key = byMethod.get(`${t.className}#${t.method}`); if (!key) continue;
      t.caseKey = key; linked.push(key);
      hist[key] = [{ runId: run.id, status: t.status, at: run.startedAt, message: t.error ? t.error.message.slice(0, 300) : '' }, ...(hist[key] || [])].slice(0, MAX_CASE_HISTORY);
    }
    fs.writeFileSync(path.join(this.dir, 'case-results.json'), JSON.stringify(hist, null, 1));
    return linked;
  }

  caseResults() { try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'case-results.json'), 'utf8')); } catch { return {}; } }
}

module.exports = { RunStore };
