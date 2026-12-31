'use strict';
/**
 * 0.10.29 improvements to the everyday flow, installed on Panel.prototype.handlers by panel.js:
 *  - Try it now: run one freshly generated test straight away; when an element is not found, the element that is on
 *    the failure screen is offered as its new locator (added to the repository only when the person picks it).
 *  - Jira bug from a failed test (or the text to paste when Jira is not set up).
 *  - New version notice and a diagnostics file (no secrets) to send when something does not work.
 *  - CI pipeline files (Jenkins, GitHub Actions), a demo client with LambdaTest's sample app, runs on several devices.
 */
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RunStore } = require('../run/runStore');
const RUN = require('../run/runner');
const SCR = require('../lab/screen');
const JIRA = require('../integrations/jira');
const CLOUD = require('../integrations/cloud');
const { request } = require('../core/http');

const EXT_ID = 'ShashidharYadala.mobile-automation-agent';
const JIRA_SECRET = (clientId) => `mobileAgent.jira.${clientId}`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/** "1.2.10" > "1.2.9" */
function newer(a, b) {
  const x = String(a || '').split('.').map(Number); const y = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

/** The element a failed test could not find ("Next"), from the plain explanation or the error message. */
function missingElement(test) {
  const e = test.error || {};
  const q = (/"([^"]{1,60})"/.exec((e.plain && e.plain.text) || '') || [])[1];
  if (q) return q;
  const m = /(?:By\.|using=)\s*[\w.]*[:=]\s*([^\s}\]"]{1,80})/.exec(e.message || '') || /@(?:text|content-desc|resource-id)\s*=\s*'([^']{1,60})'/.exec(e.message || '');
  return m ? m[1].replace(/^.*[:/]id\//, '') : null;
}

/** Words of a label or id: "btnSendMoney" / "send_money" / "Send money" -> {send, money} (btn, button… left out). */
const wordSet = (s) => new Set(String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9À-ɏ؀-ۿ]+/)
  .filter((w) => w && !['btn', 'button', 'txt', 'text', 'et', 'tv', 'iv', 'lbl', 'label', 'the', 'id'].includes(w)));

/** Elements on a failure screen that could be the one the test looked for, best first. */
function candidatesOn(xml, name) {
  const list = SCR.nodes(xml).filter((n) => n.visible !== false);
  const words = String(name || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  const scored = [];
  for (const n of list) {
    if (!(n.clickable || n.field || n.text || n.acc)) continue;
    const label = SCR.labelOf ? SCR.labelOf(n) : (n.text || n.acc || n.hint || n.id || '');
    const s = Math.max(SCR.similarity(wordSet(words), wordSet(label)), SCR.similarity(wordSet(words), wordSet(String(n.id || '').replace(/.*\//, ''))));
    if (s >= 0.34) scored.push({ n, label, score: s });
  }
  const exact = SCR.findByLabel(list, name);
  if (exact && !scored.some((x) => x.n === exact)) scored.push({ n: exact, label: SCR.labelOf ? SCR.labelOf(exact) : name, score: 0.99 });
  return scored.sort((a, b) => b.score - a.score).slice(0, 4).map((x) => ({ label: x.label, score: Math.round(x.score * 100) / 100, kind: x.n.field ? 'field' : x.n.clickable ? 'button' : 'text', locators: SCR.locatorsFor(x.n, list) }));
}

/** Text of the diagnostics file: versions, tools, settings without secrets, the last runs and log lines. */
function diagnosticsText({ version, host, doctorSummary, client, runs, logTail, extra = '' }) {
  const hide = (s) => RUN.redactKeys(String(s || ''))
    .replace(/((?:pin|password|passwd|otp|secret|token|key)\w*\s*[=:]\s*)\S+/gi, '$1***')
    .replace(/(Basic|Bearer)\s+[A-Za-z0-9+/=._-]{8,}/g, '$1 ***');
  const lines = [
    `Mobile Automation Agent ${version} - diagnostics ${new Date().toISOString()}`,
    `Host: ${host} · ${os.type()} ${os.release()} · Node ${process.version} · memory free ${Math.round(os.freemem() / 1048576)} MB of ${Math.round(os.totalmem() / 1048576)} MB`,
    '', '== Tools', doctorSummary || '(not checked)',
    '', '== Client', client ? JSON.stringify({ name: client.name, framework: client.framework && { type: client.framework.sourceType, scenario: client.framework.scenario }, apps: (client.projects || []).flatMap((p) => p.apps || []).map((a) => a.androidPackage || a.iosBundleId), cloud: client.cloud && { provider: client.cloud.provider, device: client.cloud.device, app: !!((client.cloud.apps || {}).android || {}).appId } }, null, 1) : '(none chosen)',
    '', '== Last runs',
    ...(runs || []).map((r) => `${r.id} ${r.status} ${r.totals ? `${r.totals.passed}/${r.totals.total} passed` : ''} ${r.target ? r.target.kind : ''}${r.headline ? ` - ${r.headline}` : ''}${r.problem ? ` - PROBLEM: ${String(r.problem).slice(0, 300)}` : ''}${r.networkProblem ? ` - NETWORK: ${r.networkProblem.text}` : ''}`),
    '', '== Log of the last run (last lines)', logTail || '(none)',
    extra ? `\n== More\n${extra}` : '',
  ];
  return hide(lines.join('\n'));
}

/**
 * Jenkinsfile / GitHub Actions workflow for the client's project: the suite with Maven on the cloud devices, with the
 * same -D settings a cloud run from the panel uses (secrets stay env: references, filled from the CI's secret store).
 */
function ciFiles({ suiteFile, provider = 'lambdatest', props = {}, hubUrl = '', tunnelName = '', clientName = '' }) {
  const p = CLOUD.provider(provider);
  const q = (a) => (/[\s'"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const args = ['-B', 'test', ...(suiteFile ? [`-Dsurefire.suiteXmlFiles=${suiteFile}`] : []), ...Object.entries(props).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `-D${k}=${v}`)].map(q).join(' ');
  const mvn = `mvn ${args}`;
  const hubEnvJ = hubUrl ? `\n    MA_CLOUD_URL = "https://\${${p.env.user}}:\${${p.env.key}}@${hubUrl.replace(/^https?:\/\//, '')}"` : '';
  const hubEnvG = hubUrl ? `\n          MA_CLOUD_URL: https://\${{ secrets.${p.env.user} }}:\${{ secrets.${p.env.key} }}@${hubUrl.replace(/^https?:\/\//, '')}` : '';
  const jenkins = `// ${clientName} mobile tests - made by the Mobile Automation Agent.
// Needs the Jenkins credentials "${p.env.user}" and "${p.env.key}" (Secret text), and JDK 17 + Maven on the agent.
pipeline {
  agent any
  triggers { cron('H 2 * * *') }   // every night
  environment {
    ${p.env.user} = credentials('${p.env.user}')
    ${p.env.key} = credentials('${p.env.key}')${hubEnvJ}
  }
  stages {
    stage('Mobile tests') {
      steps {
        script {
          def cmd = '${mvn.replace(/'/g, "\\'")}'
          if (isUnix()) { sh cmd } else { bat cmd }
        }
      }
    }
  }
  post {
    always {
      junit allowEmptyResults: true, testResults: 'target/surefire-reports/*.xml'
      archiveArtifacts allowEmptyArchive: true, artifacts: 'target/surefire-reports/**, target/failure-dumps/**, target/allure-results/**'
    }
  }
}
`;
  const gha = `# ${clientName} mobile tests - made by the Mobile Automation Agent.
# Add the repository secrets ${p.env.user} and ${p.env.key} (Settings > Secrets and variables > Actions).
name: Mobile tests
on:
  workflow_dispatch:
  schedule:
    - cron: '0 2 * * *'   # every night
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: '17', cache: maven }
      - name: Run the tests on ${p.name}
        env:
          ${p.env.user}: \${{ secrets.${p.env.user} }}
          ${p.env.key}: \${{ secrets.${p.env.key} }}${hubEnvG}
        run: ${mvn}
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: test-results
          path: |
            target/surefire-reports
            target/failure-dumps
`;
  const note = tunnelName ? `The app needs the company network: the build machine must be on that network (or the VPN) and run the LambdaTest tunnel named "${tunnelName}" (LT --user ... --key ... --tunnelName ${tunnelName}) before the tests.` : '';
  return { jenkins, gha, note };
}

/** Sample test cases for LambdaTest's public sample app (Proverbial): the whole flow without VPN or accounts. */
const DEMO_CASES = [
  { key: 'DEMO_01', fields: { description: 'Change the colour of the welcome text', expected: 'The welcome text is shown in a new colour', module: 'Home', type: 'Smoke' }, steps: ['Launch the app', 'Tap COLOR', 'Verify that "Proverbial" is shown'] },
  { key: 'DEMO_02', fields: { description: 'Change the welcome text', expected: 'The welcome text changes', module: 'Home', type: 'Smoke' }, steps: ['Launch the app', 'Tap TEXT', 'Verify that "Proverbial" is shown'] },
  { key: 'DEMO_03', fields: { description: 'Show a toast message', expected: 'A toast message is shown', module: 'Home', type: 'Regression' }, steps: ['Launch the app', 'Tap TOAST', 'Verify that "Proverbial" is shown'] },
  { key: 'DEMO_04', fields: { description: 'Open the speed test and come back', expected: 'The home screen is shown again', module: 'Speed test', type: 'Regression' }, steps: ['Launch the app', 'Tap SPEED TEST', 'Go back', 'Verify that "COLOR" is shown'] },
];

function install(Panel) {
  Object.assign(Panel.prototype.handlers, {
    // ------------------------------------------------------------ Try it now
    /** Run one generated test now, with the last run settings (device, cloud or local). */
    async genTry({ test }) {
      if (!/^[\w.$]+#\w+$/.test(String(test || ''))) throw new Error('Unknown test.');
      const ctx = this.genCtx();
      const st = this.store.readJson(ctx.id, 'run-settings.json') || {};
      return Panel.prototype.handlers.runStart.call(this, { mode: 'tests', tests: [test], props: st.props || {}, target: st.target === 'cloud' ? 'cloud' : 'local', confirmSensitive: false, tryIt: true });
    },

    /** For a test that failed because an element was not found: what is on the failure screen instead. */
    runFixSuggest({ id, test }) {
      const ctx = this.genCtx(); const rs = new RunStore(ctx.dir); const r = rs.get(id); if (!r) throw new Error('Run not found.');
      const t = (r.tests || []).find((x) => `${x.className}#${x.method}` === test && x.status === 'FAIL'); if (!t) throw new Error('That test did not fail in this run.');
      const name = missingElement(t);
      if (!name) return { name: null, why: 'The failure does not name a missing element, so there is nothing to swap. Look at the failure screenshot.' };
      const dumps = path.join(rs.runDir(id), 'dumps');
      let xmlFile = null; try { xmlFile = fs.readdirSync(dumps).filter((n) => n.startsWith(`${t.method}-`) && /\.xml$/i.test(n)).sort().pop(); } catch { /* none */ }
      if (!xmlFile) return { name, why: 'No screen was saved when the test failed (the framework saves it in target/failure-dumps). Capture the screen in the Screen analyzer instead.' };
      const cands = candidatesOn(fs.readFileSync(path.join(dumps, xmlFile), 'utf8'), name);
      const db = ctx.repo.load(); const m = ctx.repo.match(name, { db })[0];
      return { name, element: m ? { key: m.key, name: db.elements[m.key].name, screen: db.elements[m.key].screen } : null, candidates: cands,
        why: cands.length ? null : `Nothing on the failure screen looks like "${name}": the app was probably on another screen (a slow page, an error, a pop-up). Look at the screenshot.` };
    },

    /** Add the chosen element's locators to the repository (old ones stay); the next Preview + Write uses them. */
    runFixApply({ id, test, index }) {
      const ctx = this.genCtx(); const s = Panel.prototype.handlers.runFixSuggest.call(this, { id, test });
      const c = (s.candidates || [])[Number(index)]; if (!c) throw new Error('Choose one of the elements shown.');
      const db = ctx.repo.load(); let added = 0;
      const el = s.element ? db.elements[s.element.key] : null;
      for (const l of c.locators) {
        const x = ctx.repo.add(db, { name: el ? el.name : s.name, screen: el ? el.screen : '', platform: 'android', strategy: l.strategy, value: l.value, source: 'tryit', field: el ? el.field : undefined });
        if (x.added) added++;
      }
      ctx.repo.save(db);
      return { added, name: el ? el.name : s.name };
    },

    /** Open the LambdaTest video of a failed test (only a lambdatest.com address is opened). */
    runVideo({ id, test }) {
      const ctx = this.genCtx(); const r = new RunStore(ctx.dir).get(id); if (!r) throw new Error('Run not found.');
      const t = (r.tests || []).find((x) => `${x.className}#${x.method}` === test);
      let u = null; try { u = t && t.video ? new URL(t.video) : null; } catch { u = null; }
      if (!u || u.protocol !== 'https:' || !/(^|\.)lambdatest\.com$/.test(u.hostname)) throw new Error('No video for this test.');
      vscode.env.openExternal(vscode.Uri.parse(u.toString()));
      return { opened: true };
    },

    // ------------------------------------------------------------ Jira
    async jiraGet() {
      const ctx = this.genCtx(); const cfg = ctx.client.jira || null;
      const has = !!(cfg && this.context.secrets && await this.context.secrets.get(JIRA_SECRET(ctx.id)));
      return { cfg, ready: !!(cfg && cfg.site && cfg.email && cfg.project && has) };
    },
    async jiraSave({ site, email, project, issueType, labels, token }) {
      const ctx = this.genCtx(); const c = this.store.get(ctx.id);
      const cfg = { site: String(site || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''), email: String(email || '').trim(), project: String(project || '').trim().toUpperCase(), issueType: String(issueType || 'Bug').trim() || 'Bug', labels: String(labels || '').trim() };
      if (!/^[\w.-]+\.[a-z]{2,}$/i.test(cfg.site)) throw new Error('Enter the Jira site, e.g. yourcompany.atlassian.net');
      if (!/@/.test(cfg.email)) throw new Error('Enter the e-mail of your Jira account.');
      if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(cfg.project)) throw new Error('Enter the Jira project key, e.g. QA.');
      const tok = String(token || '').trim() || (await this.context.secrets.get(JIRA_SECRET(ctx.id))) || '';
      if (!tok) throw new Error('Enter a Jira API token (id.atlassian.com > Security > API tokens).');
      const ok = await JIRA.check(cfg, tok);
      await this.context.secrets.store(JIRA_SECRET(ctx.id), tok);
      c.jira = cfg; this.store.save(c);
      return { saved: true, project: ok.name };
    },
    /** The bug for a failed test: its text, or (create: true) a new Jira issue with the failure screenshot. */
    async jiraBug({ id, test, create }) {
      const ctx = this.genCtx(); const rs = new RunStore(ctx.dir); const r = rs.get(id); if (!r) throw new Error('Run not found.');
      const t = (r.tests || []).find((x) => `${x.className}#${x.method}` === test); if (!t) throw new Error('Test not found in this run.');
      const tc = t.caseKey ? ctx.cases.load().cases[t.caseKey] : null;
      const dev = r.target && r.target.kind === 'cloud' ? `${(r.target.device || {}).name || ''} ${(r.target.device || {}).version || ''} (cloud)`.trim() : 'local phone / emulator';
      const bug = JIRA.bugFor(r, t, { tc, clientName: ctx.client.name, device: dev });
      if (!create) return { ...bug };
      const cfg = ctx.client.jira; const tok = cfg && await this.context.secrets.get(JIRA_SECRET(ctx.id));
      if (!cfg || !tok) throw new Error('Set up Jira first (Reports page > Jira).');
      const go = await vscode.window.showInformationMessage(`Create this bug in Jira project ${cfg.project}?`, { modal: true, detail: bug.summary }, 'Create the bug');
      if (go !== 'Create the bug') return { cancelled: true };
      const made = await JIRA.create(cfg, tok, bug, JIRA.shotsFor(rs.runDir(id), t));
      t.jira = made.key; rs.save(r);
      vscode.env.openExternal(vscode.Uri.parse(made.url));
      return made;
    },

    // ------------------------------------------------------------ version + diagnostics
    /** Is a newer version on the VS Code Marketplace? Asked at most once a day; only the extension's id is sent. */
    async versionCheck({ force } = {}) {
      const current = this.context.extension ? this.context.extension.packageJSON.version : require('../../package.json').version;
      if (!vscode.workspace.getConfiguration('mobileAgent').get('checkForUpdates', true)) return { current, off: true };
      const gs = this.context.globalState; const last = gs && gs.get('mobileAgent.versionCheck');
      if (!force && last && Date.now() - last.at < 86400000) return { current, latest: last.latest, newer: newer(last.latest, current) };
      try {
        const r = await request('POST', 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery', {
          headers: { Accept: 'application/json;api-version=3.0-preview.1' }, timeoutMs: 8000,
          body: { filters: [{ criteria: [{ filterType: 7, value: EXT_ID }] }], flags: 0x1 } });
        const latest = ((((((r.json || {}).results || [])[0] || {}).extensions || [])[0] || {}).versions || [])[0];
        const v = latest && latest.version;
        if (v && gs) await gs.update('mobileAgent.versionCheck', { at: Date.now(), latest: v });
        return { current, latest: v || null, newer: newer(v, current), url: `https://marketplace.visualstudio.com/items?itemName=${EXT_ID}` };
      } catch { return { current, latest: null, offline: true }; }
    },

    /** One text file with what is needed to understand a problem - no PINs, passwords or keys. */
    async diagnostics() {
      const version = this.context.extension ? this.context.extension.packageJSON.version : require('../../package.json').version;
      let client = null; let runs = []; let logTail = '';
      try {
        const ctx = this.genCtx(); client = ctx.client;
        const rs = new RunStore(ctx.dir); runs = rs.list().slice(0, 8);
        if (runs[0]) { try { logTail = fs.readFileSync(path.join(rs.runDir(runs[0].id), 'maven.log'), 'utf8').split(/\r?\n/).slice(-120).join('\n'); } catch { /* none */ } }
      } catch { /* no client */ }
      const d = this.lastDoctor;
      const doctorSummary = d ? (d.checks || []).map((c) => `${c.label || c.key}: ${c.status} - ${c.found || ''}`).join('\n') : '(Computer setup was not checked in this session - open Computer setup once, then make the file again)';
      const text = diagnosticsText({ version, host: vscode.env.appName || 'VS Code', doctorSummary, client, runs, logTail });
      const dir = path.join(this.store.home, 'diagnostics'); fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `diagnostics-${stamp()}.txt`); fs.writeFileSync(file, text);
      vscode.env.openExternal(vscode.Uri.file(dir));
      return { file };
    },

    // ------------------------------------------------------------ CI pipeline files
    ciPreview() {
      const ctx = this.genCtx(); const st = this.store.readJson(ctx.id, 'run-settings.json') || {};
      const cfg = ctx.client.cloud || {};
      if (!cfg.provider) throw new Error('Set up the cloud devices first: a build server has no phone of its own.');
      // the same settings as a cloud run from the panel; the key is only a placeholder here (CI fills it from its secrets)
      const profile = this.store.readJson(ctx.id, 'framework-profile.json') || {};
      const generated = profile.source === 'generated';
      let props = {}; let hubUrl = '';
      try {
        const setup = CLOUD.runSetup(cfg, 'CI_SECRET', { generated, runName: `${ctx.client.name} - nightly`, platform: (st.props || {}).platform });
        props = setup.props; if (Object.values(props).includes('env:MA_CLOUD_URL')) hubUrl = CLOUD.provider(cfg.provider).hub(cfg.region);
      } catch (e) { throw new Error(`The cloud settings are not complete: ${e.message}`); }
      const tunnel = String((st.props || {})['mobile.lambdaTest.tunnel'] || '') === 'true';
      const tunnelName = tunnel ? `maa-${ctx.id}-ci` : '';
      if (tunnel && generated) Object.assign(props, { 'capability.lt:options.tunnel': 'true', 'capability.lt:options.tunnelName': tunnelName });
      if (tunnel && !generated) props['mobile.lambdaTest.tunnel'] = 'true';
      for (const k of Object.keys(props)) if (String(props[k]).includes('CI_SECRET')) delete props[k];   // never write the key
      return { ...ciFiles({ suiteFile: st.suiteFile || '', provider: cfg.provider, props, hubUrl, tunnelName, clientName: ctx.client.name }), project: (ctx.client.framework || {}).path || '' };
    },
    /** Write the pipeline file into the project, after the person agrees; an existing file is never overwritten. */
    async ciAdd({ kind }) {
      const ctx = this.genCtx(); const root = (ctx.client.framework || {}).path; if (!root) throw new Error('This client has no automation project yet.');
      const f = Panel.prototype.handlers.ciPreview.call(this);
      const rel = kind === 'gha' ? path.join('.github', 'workflows', 'mobile-tests.yml') : 'Jenkinsfile';
      let target = path.join(root, rel);
      const exists = fs.existsSync(target);
      const go = await vscode.window.showInformationMessage(`Add ${rel} to the project?`, { modal: true, detail: exists ? `The project already has ${rel}: it is kept, and the new file is written next to it as ${rel}.agent-new.` : `It is written to ${target}. Nothing else changes.` }, 'Add the file');
      if (go !== 'Add the file') return { cancelled: true };
      if (exists) target += '.agent-new';
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, kind === 'gha' ? f.gha : f.jenkins);
      return { file: target };
    },

    // ------------------------------------------------------------ demo client
    /** A client with LambdaTest's sample app and four sample test cases, using this client's LambdaTest login. */
    async demoCreate() {
      const from = this.activeId() ? this.store.get(this.activeId()) : null;
      const cfg = from && from.cloud && from.cloud.provider === 'lambdatest' ? from.cloud : null;
      if (!cfg) throw new Error('Choose a client that is connected to LambdaTest first: the demo uses that LambdaTest login (and none of its data).');
      const key = await this.cloudKey(from.id, 'lambdatest');
      let name = 'Demo - LambdaTest sample app'; let n = 2; while (this.store.list().some((c) => c.name === name)) name = `Demo - LambdaTest sample app ${n++}`;
      const c = this.store.create(name, {});
      c.projects = [{ name: 'Sample app', apps: [{ name: 'Proverbial (LambdaTest sample)', androidPackage: 'com.lambdatest.proverbial', androidActivity: '.MainActivity', iosBundleId: '' }] }];
      c.cloud = { provider: 'lambdatest', username: cfg.username, device: cfg.device, apps: { android: { appId: 'lt://proverbial-android', name: 'proverbial-android' } }, build: 'Demo' };
      this.store.save(c);
      if (key) await this.context.secrets.store(CLOUD.secretKey(c.id, 'lambdatest'), key);
      const { CaseStore } = require('../import/caseStore');
      const cs = new CaseStore(this.store.dir(c.id)); const db = cs.load(); const now = new Date().toISOString();
      for (const d of DEMO_CASES) db.cases[d.key] = { ...d, id: d.key, fields: { id: d.key, ...d.fields, steps: d.steps.join('\n') }, source: { originalName: 'Demo', sheet: 'Demo' }, status: 'not-automated', importedAt: now, updatedAt: now, history: [] };
      cs.save(db);
      await this.context.globalState.update('mobileAgent.activeClient', c.id);
      return { id: c.id, name: c.name, cases: DEMO_CASES.length };
    },

    // ------------------------------------------------------------ several devices
    /** Run the same tests on several cloud devices, one after another (one project folder cannot run two at once). */
    async runMatrix({ devices, mode, suiteFile, modules, caseKeys, tests, props, confirmSensitive }) {
      const list = (devices || []).filter((d) => d && d.name).slice(0, 6);
      if (list.length < 2) throw new Error('Choose at least two devices.');
      const ctx = this.genCtx(); const rs = new RunStore(ctx.dir);
      const matrix = { id: `matrix-${stamp()}`, devices: list, runs: [] };
      const first = await Panel.prototype.handlers.runStart.call(this, { mode, suiteFile, modules, caseKeys, tests, props, confirmSensitive, target: 'cloud', device: list[0] });
      matrix.runs.push({ device: list[0], id: first.id });
      (async () => {
        let current = first.id;
        for (const d of list.slice(1)) {
          while ((rs.get(current) || {}).status === 'running') await new Promise((r) => setTimeout(r, 5000));
          if (this.matrixStop) break;
          try {
            const next = await Panel.prototype.handlers.runStart.call(this, { mode, suiteFile, modules, caseKeys, tests, props, confirmSensitive, target: 'cloud', device: d });
            matrix.runs.push({ device: d, id: next.id }); current = next.id;
            this.post({ type: 'notice', text: `Now running on ${d.name} (${matrix.runs.length} of ${list.length})…` });
          } catch (e) { matrix.runs.push({ device: d, error: e.message }); }
        }
        this.matrixStop = false;
        while ((rs.get(current) || {}).status === 'running') await new Promise((r) => setTimeout(r, 5000));
        this.store.writeJson(ctx.id, path.join('runs', `${matrix.id}.json`), matrix);
        this.post({ type: 'notice', text: `Finished on all ${list.length} devices - see Reports & history.` });
      })().catch(() => { /* each run keeps its own result */ });
      return { ...first, matrix: matrix.id };
    },
    /** Results of the last device matrix: device x test. */
    matrixLast() {
      const ctx = this.genCtx(); const dir = path.join(ctx.dir, 'runs'); const rs = new RunStore(ctx.dir);
      let f = null; try { f = fs.readdirSync(dir).filter((n) => /^matrix-.*\.json$/.test(n)).sort().pop(); } catch { /* none */ }
      if (!f) return null;
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const rows = {}; const cols = [];
      for (const x of m.runs) {
        const r = x.id && rs.get(x.id); const col = `${x.device.name}${x.device.version ? ` ${x.device.version}` : ''}`; cols.push(col);
        for (const t of (r && r.tests) || []) { const k = `${t.className.split('.').pop()}.${t.method}`; (rows[k] = rows[k] || {})[col] = t.unstable ? 'UNSTABLE' : t.status; }
        if (x.error || (r && r.problem)) rows['(run problem)'] = { ...(rows['(run problem)'] || {}), [col]: 'ERROR' };
      }
      return { id: m.id, cols, rows };
    },
  });
}

module.exports = { install, newer, missingElement, candidatesOn, diagnosticsText, ciFiles, DEMO_CASES };
