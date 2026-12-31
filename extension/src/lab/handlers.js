'use strict';
/**
 * 0.10.29 App Lab: the panel's handlers for the lab pages (bug reproducer, build compare, bug hunter, network lab,
 * language check). Installed on Panel.prototype.handlers by panel.js. Every live run uses the client's cloud phone
 * through Panel.cloudSession; evidence and a report go to <client>/lab/<kind>-<time>/.
 */
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const CG = require('../gen/codegen');
const BUG = require('./bugRepro');
const P = require('./player');
const SCR = require('./screen');
const BC = require('./buildCompare');
const HUNT = require('./bugHunter');
const NET = require('./network');
const LA = require('./languageAudit');
const REP = require('./labReport');
const CLOUD = require('../integrations/cloud');

const appPackageOf = (client) => (((client.projects || [])[0] || {}).apps ? ((client.projects[0].apps[0] || {}).androidPackage || '') : '');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const inside = (base, f) => { const r = path.relative(base, f); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

/** Locators from the repository for a step's element name (only confident matches). */
function resolverFor(ctx) {
  const db = ctx.repo.load();
  return (name) => {
    if (!name) return [];
    const m = ctx.repo.match(name, { db }).filter((x) => x.score >= 0.8)[0];
    const el = m && db.elements[m.key];
    return el ? el.strategies.filter((s) => s.platform !== 'ios' && !s.broken && ['id', 'accessibilityId', 'xpath', 'androidUiAutomator'].includes(s.strategy)).map((s) => ({ strategy: s.strategy, value: s.value })) : [];
  };
}

/** Values a case's steps may need: client test data, testdata.properties (TC_xx.key), the case's own answers. */
function valuesFor(ctx, store, key) {
  const v = { ...(((store.readJson(ctx.id, 'testdata.json') || {}).values) || {}) };
  const tc = key && ctx.cases.load().cases[key];
  const root = (ctx.client.framework || {}).path;
  if (tc && root) {
    let text = ''; try { text = fs.readFileSync(path.join(root, 'src', 'test', 'resources', 'testdata', 'testdata.properties'), 'utf8'); } catch { text = ''; }
    for (const line of text.split(/\r?\n/)) { const m = /^\s*([^#!=\s][^=]*?)\s*=\s*(.*?)\s*$/.exec(line); if (m && m[1].startsWith(`${tc.id}.`)) v[m[1].slice(tc.id.length + 1)] = m[2]; }
  }
  const A = key ? (ctx.answers.cases[key] || {}) : {};
  for (const [k, x] of Object.entries(A)) if (k.startsWith('value:')) v[k.slice(6)] = x;
  if (tc && tc.data) Object.assign(v, tc.data);
  return v;
}

/** Login steps from the locator repository's Login screen and the saved / test data login. */
function loginSteps(ctx, store, loginFromTestData) {
  const db = ctx.repo.load();
  const L = CG.findLoginElements((p, sc) => ctx.repo.match(p, { screen: sc, db }), db);
  if (!L.user || !L.secret || !L.submit) throw new Error('The locator repository has no complete Login screen yet (mobile number, PIN and log in button). Capture the login screen once, or untick "Log in first".');
  let user; let secret;
  const login = ctx.answers.client.login;
  if (login && login.user && /^env:/.test(login.secret || '')) { user = login.user; secret = login.secret; }
  else { const td = loginFromTestData((ctx.client.framework || {}).path); if (!td) throw new Error('No login is saved for this client (answer the login question on a test case, or fill testdata.properties).'); if (td.missingEnv) throw new Error(`The PIN is env:${td.missingEnv}, which is not set on this computer.`); user = td.user; secret = td.secret; }
  return [
    { text: `Enter the mobile number in "${L.user.name}"`, action: 'type', target: L.user.name, value: user },
    { text: `Enter the PIN in "${L.secret.name}"`, action: 'type', target: L.secret.name, value: secret, secret: true },
    { text: `Tap "${L.submit.name}"`, action: 'tap', target: L.submit.name },
  ];
}

function listRecordings(dir) {
  const base = path.join(dir, 'screens'); const out = [];
  let names = []; try { names = fs.readdirSync(base); } catch { return out; }
  for (const n of names.filter((x) => /^explore-/.test(x)).sort().reverse()) {
    const d = path.join(base, n); let count = 0; try { count = fs.readdirSync(d).filter((f) => /\.xml$/i.test(f) && !f.startsWith('_')).length; } catch { continue; }
    if (count) out.push({ dir: d, name: n.replace(/^explore-/, '').replace(/T(\d\d)-(\d\d)-(\d\d)-\d+Z$/, ' $1:$2:$3 UTC'), screens: count });
  }
  const loose = names.filter((f) => /\.xml$/i.test(f)).length;
  if (loose) out.push({ dir: base, name: 'Screens captured one by one (Screen analyzer)', screens: loose, loose: true });
  return out;
}

function listRuns(dir) {
  const base = path.join(dir, 'lab'); let names = []; try { names = fs.readdirSync(base); } catch { return []; }
  return names.sort().reverse().slice(0, 30).map((n) => {
    const r = readJson(path.join(base, n, 'result.json'), null);
    return r ? { dir: path.join(base, n), kind: r.kind, title: r.title, at: r.at, grade: r.grade, summary: r.summary, report: fs.existsSync(path.join(base, n, 'report.html')) ? path.join(base, n, 'report.html') : null } : null;
  }).filter(Boolean);
}

function saveResult(dir, r) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ at: new Date().toISOString(), ...r }, null, 1)); }

/** Add cases to the case store (new keys only; an existing case is never replaced). */
function addCases(ctx, cases, origin) {
  const db = ctx.cases.load(); const now = new Date().toISOString(); const added = [];
  for (const c of cases) {
    let key = c.key; let n = 2; while (db.cases[key]) key = `${c.key}_${n++}`;
    db.cases[key] = { ...c, key, id: key, source: { originalName: origin, sheet: 'App Lab' }, status: 'not-automated', importedAt: now, updatedAt: now, history: [] };
    added.push(key);
  }
  ctx.cases.save(db); return added;
}

function install(Panel, { loginFromTestData }) {
  Object.assign(Panel.prototype.handlers, {
    /** What the lab pages show: recordings to compare / check, test cases for the network lab, earlier lab runs. */
    labState() {
      const ctx = this.genCtx(); const cfg = ctx.client.cloud || {};
      return {
        cloud: cfg.provider ? { provider: CLOUD.provider(cfg.provider).name, device: (cfg.device || {}).name || '', netControl: cfg.provider === 'lambdatest' } : null,
        appPackage: appPackageOf(ctx.client), recordings: listRecordings(ctx.dir), runs: listRuns(ctx.dir),
        cases: Object.values(ctx.cases.load().cases).map((c) => ({ key: c.key, id: c.id, title: c.fields.title || c.fields.description || '', steps: ((ctx.answers.cases[c.key] || {}).recorded || c.steps || []).length })),
      };
    },

    /** Read a bug report and show how the agent understood it (nothing runs). */
    labBugParse({ text }) {
      const bug = BUG.parseBug(text);
      if (!bug.steps.length) throw new Error('No steps were found. Write them as a numbered list (1. Tap … 2. Enter …), under "Steps to reproduce".');
      const plan = P.planSteps([...bug.steps, ...BUG.expectedChecks(bug)]);
      return { bug, plan: plan.map((s) => ({ text: s.text, action: s.action, target: s.target, understood: !['unknown', 'verifyOutcome'].includes(s.action) })) };
    },

    /** Follow a bug's steps on the cloud phone and say whether it shows. */
    async labBugRun({ text, login, allowFinal }) {
      this.labStopRequested = false;
      const ctx = this.genCtx(); const bug = BUG.parseBug(text);
      if (!bug.steps.length) throw new Error('No steps were found in the bug report.');
      if (allowFinal) {
        const ok = await vscode.window.showWarningMessage('Allow the agent to tap confirm / pay / send steps of this bug?', { modal: true, detail: 'Only on a TEST server with a TEST account: these steps really happen (money moves, messages are sent).' }, 'Allow for this run');
        if (ok !== 'Allow for this run') return { cancelled: true };
      }
      const plan = P.planSteps([...bug.steps, ...BUG.expectedChecks(bug)]);
      const nChecks = BUG.expectedChecks(bug).length;
      const appPackage = appPackageOf(ctx.client); const resolve = resolverFor(ctx); const values = valuesFor(ctx, this.store, null);
      const out = await this.cloudSession('Reproducing a bug', async ({ wd, dir, log, token, redact, session }) => {
        if (!login) await P.skipIntro(wd, { log });
        const run = await P.play(wd, plan, { dir, appPackage, resolve, values, allowFinal: !!allowFinal, log, stop: () => token.isCancellationRequested || this.labStopRequested, redact });
        const checks = run.steps.slice(plan.length - nChecks);
        run.expectedFound = nChecks && checks.length === nChecks ? checks.every((s) => s.ok) : null;   // not reached: unknown
        // the expected checks failing IS the bug showing, not a blocked step
        for (const s of run.steps) if (s.i >= plan.length - nChecks && !s.ok) s.check = s.check || { found: false };
        const v = BUG.verdict(bug, run);
        const device = `${session.device.name} (${session.providerName})`;
        const report = REP.bugReport(dir, { bug, result: run, verdict: v, device, sessionUrl: CLOUD.provider(session.provider).dashboard });
        saveResult(dir, { kind: 'bug', title: bug.title || 'Bug', grade: v.verdict === 'reproduced' ? 'bad' : v.verdict === 'blocked' ? 'warn' : 'good', summary: v.why, bug, verdict: v,
          steps: run.steps.map(({ xmlFile, ...s }) => s) });
        return { dir, report, verdict: v, steps: run.steps.map((s) => ({ i: s.i, text: s.text, ok: s.ok, error: s.error, ms: s.ms, appSaid: s.appSaid })) };
      }, { login: !!login, raw: true, dirName: 'bug' });
      return out;
    },

    /** A reproduced (or any) bug becomes a regression test case. */
    labBugToCase({ dir }) {
      const ctx = this.genCtx(); if (!inside(path.join(ctx.dir, 'lab'), dir)) throw new Error('That lab run is not this client\'s.');
      const r = readJson(path.join(dir, 'result.json'), null); if (!r || r.kind !== 'bug') throw new Error('That run is not a bug reproduction.');
      const n = Object.keys(ctx.cases.load().cases).filter((k) => /^BUG_\d+/.test(k)).length + 1;
      const c = BUG.regressionCase(r.bug, { id: `BUG_${String(n).padStart(2, '0')}`, verdictText: r.verdict.why });
      const [key] = addCases(ctx, [c], 'Bug reproducer');
      return { key, id: key };
    },

    /** Compare two recordings of the app (old build, new build). */
    labCompare({ oldDir, newDir }) {
      const ctx = this.genCtx();
      for (const d of [oldDir, newDir]) if (!inside(path.join(ctx.dir, 'screens'), d) && path.resolve(d) !== path.join(ctx.dir, 'screens')) throw new Error('Choose recordings of this client.');
      if (path.resolve(oldDir) === path.resolve(newDir)) throw new Error('Choose two different recordings: the old build and the new build.');
      const r = BC.compare(oldDir, newDir, { db: ctx.repo.load() });
      const dir = path.join(ctx.dir, 'lab', `compare-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      const report = REP.compareReport(dir, r);
      const s = r.summary;
      saveResult(dir, { kind: 'compare', title: 'Build compare', grade: r.heal.length || s.goneScreens ? 'warn' : 'good', summary: `${s.newScreens} new, ${s.goneScreens} gone, ${s.changedScreens} changed screen(s); ${r.heal.length} locator(s) to fix.`, heal: r.heal, drafts: r.drafts });
      return { dir, report, summary: s, heal: r.heal, drafts: r.drafts.map((d) => ({ id: d.id, title: d.fields.title, steps: d.steps })), screens: r.screens.filter((x) => !x.same).map(({ oldPng, newPng, ...x }) => x), added: r.added.map((a) => a.name), gone: r.gone.map((g) => g.name) };
    },

    /** Approve locator fixes found by Build compare: the new locator is ADDED to the element (old ones stay). */
    labHealApply({ dir, keys }) {
      const ctx = this.genCtx(); if (!inside(path.join(ctx.dir, 'lab'), dir)) throw new Error('That lab run is not this client\'s.');
      const r = readJson(path.join(dir, 'result.json'), null); if (!r || r.kind !== 'compare') throw new Error('That run is not a build compare.');
      const db = ctx.repo.load(); let added = 0;
      for (const h of r.heal.filter((x) => (keys || []).includes(x.key) && x.suggest.length)) {
        const el = db.elements[h.key]; if (!el) continue;
        for (const l of h.suggest) { const x = ctx.repo.add(db, { name: el.name, screen: el.screen, platform: 'android', strategy: l.strategy, value: l.value, source: 'buildcompare', field: el.field }); if (x.added) added++; }
      }
      ctx.repo.save(db);
      return { added };
    },

    /** Add Build compare's draft test cases for new screens to the test cases. */
    labDraftsAdd({ dir, ids }) {
      const ctx = this.genCtx(); if (!inside(path.join(ctx.dir, 'lab'), dir)) throw new Error('That lab run is not this client\'s.');
      const r = readJson(path.join(dir, 'result.json'), null); if (!r || r.kind !== 'compare') throw new Error('That run is not a build compare.');
      const keys = addCases(ctx, r.drafts.filter((d) => (ids || []).includes(d.id)), 'Build compare');
      return { added: keys };
    },

    /** Explore the app by itself for some minutes and report everything that goes wrong. */
    async labHunt({ minutes, login, network, seed }) {
      this.labStopRequested = false;
      const ctx = this.genCtx(); const appPackage = appPackageOf(ctx.client);
      const mins = Math.min(30, Math.max(1, Number(minutes) || 5));
      return this.cloudSession('Bug hunter', async ({ wd, dir, log, token, redact, session }) => {
        const net = network && session.provider === 'lambdatest' ? NET.controller({ provider: 'lambdatest', sessionId: session.id, username: session.username, key: session.key }) : null;
        const result = await HUNT.hunt(wd, { dir, appPackage, minutes: mins, seed: seed ? Number(seed) : undefined, chaos: { rotate: true, background: true, network: !!net }, net, log, stop: () => token.isCancellationRequested || this.labStopRequested, redact });
        const report = REP.hunterReport(dir, { result, device: `${session.device.name} (${session.providerName})` });
        saveResult(dir, { kind: 'hunt', title: 'Bug hunter', grade: result.findings.length ? 'bad' : 'good', summary: `${result.findings.length} finding(s) in ${result.actions} actions on ${result.screens} screens (seed ${result.seed}).`, findings: result.findings.map(({ xmlFile, ...f }) => f), seed: result.seed });
        return { dir, report, findings: result.findings.map((f) => ({ kind: f.kind, message: f.message, times: f.times, trail: f.trail })), actions: result.actions, screens: result.screens, seed: result.seed };
      }, { login: !!login, raw: true, dirName: 'hunt' });
    },

    /** Play one test case under network problems (lost mid-flow, offline, unstable) and say how the app copes. */
    async labNetwork({ caseKey, login, dropAt, seconds, allowFinal }) {
      this.labStopRequested = false;
      const ctx = this.genCtx(); const tc = ctx.cases.load().cases[caseKey];
      if (!tc) throw new Error('Choose the test case to play.');
      const cfg = ctx.client.cloud || {};
      if (cfg.provider !== 'lambdatest') throw new Error('The network lab switches the network through LambdaTest: choose LambdaTest on the Cloud devices page.');
      if (allowFinal) {
        const ok = await vscode.window.showWarningMessage('Allow confirm / pay / send steps in the network lab?', { modal: true, detail: 'Only on a TEST server with a TEST account: each scenario really performs them (up to 4 times).' }, 'Allow for this run');
        if (ok !== 'Allow for this run') return { cancelled: true };
      }
      const lines = (ctx.answers.cases[caseKey] || {}).recorded || tc.steps || String(tc.fields.steps || '').split(/\n/);
      const values = valuesFor(ctx, this.store, caseKey);
      let plan = P.planSteps(lines, values);
      const exp = String(tc.fields.expected || '').match(/["“]([^"”]{2,80})["”]/g);
      if (exp) plan = plan.concat(P.planSteps(exp.map((q) => `Check that ${q} is shown`)));
      if (login) plan = loginSteps(ctx, this.store, loginFromTestData).concat(plan);
      if (!plan.length) throw new Error('That test case has no steps.');
      const unknown = plan.filter((s) => ['unknown', 'verifyOutcome'].includes(s.action));
      if (unknown.length) throw new Error(`The agent cannot play ${unknown.length} step(s) of this case by itself yet, e.g. "${unknown[0].text}". Reword them on the Test cases page ("Tap …", "Enter … in …", "Check that … is shown").`);
      const appPackage = appPackageOf(ctx.client); const resolve = resolverFor(ctx);
      const secs = Math.min(60, Math.max(3, Number(seconds) || 10));
      const list = NET.scenarios(plan, { dropAt: dropAt === '' || dropAt === undefined || dropAt === null ? null : Number(dropAt) - 1, seconds: secs });
      return this.cloudSession(`Network lab: ${tc.id}`, async ({ wd, dir, log, token, redact, session }) => {
        const net = NET.controller({ provider: 'lambdatest', sessionId: session.id, username: session.username, key: session.key });
        const rows = []; let base = null;
        for (const sc of list) {
          if (token.isCancellationRequested || this.labStopRequested) break;
          log(`${sc.title}…`);
          if (appPackage) { await wd.restartApp(appPackage, { clear: !!login }).catch(() => {}); await new Promise((r) => setTimeout(r, 4000)); }
          await P.skipIntro(wd, { log });
          const before = async (i) => {
            if (sc.id === 'drop' && i === sc.at) { await net.offline(true); log(`network off for ${sc.seconds} s`); await new Promise((r) => setTimeout(r, sc.seconds * 1000)); await net.offline(false); }
            if (sc.id === 'offline' && i === sc.at) await net.offline(true);
            if (sc.id === 'flaky' && i > 0 && i % sc.every === 0) { await net.offline(true); await new Promise((r) => setTimeout(r, sc.seconds * 1000)); await net.offline(false); }
          };
          let run;
          try { run = await P.play(wd, plan, { dir: path.join(dir, sc.id), appPackage, resolve, values, allowFinal: !!allowFinal, log, before, busyMs: 90000, stop: () => token.isCancellationRequested || this.labStopRequested, redact }); }
          finally { await net.offline(false).catch(() => {}); }
          if (sc.id === 'normal') base = run;
          rows.push({ sc, run, judge: NET.judge(sc, run, base) });
        }
        const report = REP.networkReport(dir, { title: `${tc.id} ${tc.fields.title || ''}`, rows, device: `${session.device.name} (${session.providerName})` });
        const worst = rows.some((r) => r.judge.grade === 'bad') ? 'bad' : rows.some((r) => r.judge.grade === 'warn') ? 'warn' : 'good';
        saveResult(dir, { kind: 'network', title: `Network lab: ${tc.id}`, grade: worst, summary: rows.map((r) => `${r.sc.title}: ${r.judge.verdict}`).join(' | '), rows: rows.map((r) => ({ scenario: r.sc, judge: r.judge })) });
        return { dir, report, rows: rows.map((r) => ({ title: r.sc.title, explain: r.sc.explain, grade: r.judge.grade, verdict: r.judge.verdict, details: r.judge.details })) };
      }, { login: false, raw: true, dirName: 'network' });
    },

    /** Check a recording's texts for language problems (no phone needed). */
    labLanguage({ dir, lang }) {
      const ctx = this.genCtx(); const base = path.join(ctx.dir, 'screens');
      if (!(inside(base, dir) || path.resolve(dir) === base)) throw new Error('Choose a recording of this client.');
      const screens = path.resolve(dir) === base
        ? fs.readdirSync(base).filter((f) => /\.xml$/i.test(f)).map((f) => ({ name: f.replace(/\.xml$/i, ''), xml: fs.readFileSync(path.join(base, f), 'utf8') }))
        : BC.loadRecording(dir).map((s) => ({ name: [...s.path, s.name].join(' › '), xml: s.xml }));
      if (!screens.length) throw new Error('That recording has no screens.');
      const r = LA.audit(screens, { lang: lang || '', appPackage: appPackageOf(ctx.client) });
      const out = path.join(ctx.dir, 'lab', `language-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      const report = REP.languageReport(out, r, { title: path.basename(dir) });
      saveResult(out, { kind: 'language', title: `Language check (${r.langName})`, grade: r.findings.length ? 'warn' : 'good', summary: `${r.findings.length} finding(s) on ${r.screens} screen(s).`, findings: r.findings });
      return { dir: out, report, ...r };
    },

    /** Stop the running lab run after its current step (the IntelliJ version has no cancel on its progress note). */
    labStop() { this.labStopRequested = true; return { stopping: true }; },

    /** Open a lab report in the browser. */
    labOpen({ file }) {
      const ctx = this.genCtx(); if (!inside(path.join(ctx.dir, 'lab'), file) || !fs.existsSync(file)) throw new Error('That report is not there any more.');
      vscode.env.openExternal(vscode.Uri.file(file)); return { opened: true };
    },
  });
}

module.exports = { install, resolverFor, valuesFor, listRecordings, listRuns, addCases, SCR };
