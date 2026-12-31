// Mobile Automation Agent — webview UI. Plain JS, no framework. All text written for people new to mobile automation.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // The page's security policy drops inline style attributes, so templates use data-css and it is applied here.
  const applyCss = (root) => { if (root.dataset && root.dataset.css) root.style.cssText += ';' + root.dataset.css; if (root.querySelectorAll) root.querySelectorAll('[data-css]').forEach((e) => { e.style.cssText += ';' + e.dataset.css; }); };
  new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(applyCss))).observe(document.documentElement, { childList: true, subtree: true });

  // ---------------------------------------------------------------- request/reply with the extension
  let seq = 0; const pending = new Map();
  function call(type, args = {}) {
    const reqId = ++seq;
    vscode.postMessage({ type, reqId, ...args });
    return new Promise((resolve, reject) => pending.set(reqId, { resolve, reject }));
  }
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m && m.type === 'fdStep') { S.fdStep = m.text; if (S.section === 'fdoctor') render(); return; }
    if (m.type === 'reply') { const p = pending.get(m.reqId); if (!p) return; pending.delete(m.reqId); m.ok ? p.resolve(m.data) : p.reject(new Error(m.error)); return; }
    if (m.type === 'navigate') go(m.section);
    if (m.type === 'cloudScreenClosed') { if (S.cloudScr) S.cloudScr.session = null; if (m.reason === 'idle') toast('The cloud phone was closed after 5 minutes without an action.', true); if (S.section === 'screen') render(); return; }
    if (m.type === 'notice') { S.notice = m.text || ''; S.restarting = false; const o = $('#restartOverlay'); if (o) o.remove(); renderTop(); return; }
    if (m.type === 'restarting') { S.notice = ''; S.restarting = true; renderTop(); return; }
    // a run belongs to one client: another client's live log is not mixed in (MAA-014)
    const mine = !m.clientId || !S.state || S.state.activeClientId === m.clientId;
    if (m.type === 'runLog') {
      if (!mine) return;
      S.runLog = (S.runLog || []).concat(m.lines).slice(-800);
      const el = $('#runLog'); if (el) { const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 30; el.textContent = S.runLog.join('\n'); if (atEnd) el.scrollTop = el.scrollHeight; }
      return;
    }
    if (m.type === 'runDone') {
      const t = m.totals; toast(`${m.clientName ? `${m.clientName}: ` : ''}run finished: ${m.status}${t ? ` — ${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped` : ''}.`, m.status !== 'passed');
      if (!mine) return;   // another client's run: only the note above
      S.runPlan = null; S.runs = null; S.dash = null; S.runDetail = null; S.runLast = m.id; S.runActive = null;
      if (S.section === 'execution') loadRunPlan(); if (S.section === 'reports') loadRuns(m.id); if (S.section === 'dashboard') loadDash();
      return;
    }
    if (m.type === 'copilotChanged') { S.copilot = null; if (S.section === 'ai' || S.section === 'home') loadCopilot(); }
  });

  // ---------------------------------------------------------------- state
  const saved = vscode.getState() || {};
  // Self-healing is hidden until phase 2 (not complete yet): set PHASE2 = true to show its page, links and buttons again
  const PHASE2 = false;
  const S = { section: document.body.dataset.section || saved.section || 'home', state: null, copilot: null, lf: null, busy: false, capSel: new Set(), healShots: {} };

  function toast(text, isError) {
    const t = $('#toast'); t.textContent = text; t.className = 'toast' + (isError ? ' error' : ''); t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, isError ? 12000 : 5000);
  }
  /** One action on the device (Screen analyzer), then the screen is captured again so the next step can be seen. */
  async function devAction(args) {
    // 0.10.17: the screen name and the element's name go along, so a recording knows them
    const capEl = S.cap && args.index !== undefined ? S.cap.elements.find((e) => e.index === args.index) : null;
    args = { ...args, screen: ($('#capScreen') && $('#capScreen').value.trim()) || S.capScreen || '', name: capEl ? (capEl.label || ((S.capAi && S.capAi.names[capEl.index]) || '')) : '' };
    await act(async () => {
      const r = await call('screenAction', args); if (r.cancelled) return;
      S.rec = r.recording || null;
      await new Promise((ok) => setTimeout(ok, args.kind === 'type' ? 300 : 1500));   // let the app react
      const keepName = args.kind === 'type';
      S.cap = await call('screenCapture', { cloud: S.scrSrc === 'cloud' }); S.capAi = null; S.capSel = new Set(S.cap.elements.filter((e) => e.label && e.locators.some((l) => l.unique)).map((e) => e.index));
      if (!keepName && !S.capScreenFixed) S.capScreen = (S.cap.device.currentActivity || '').replace(/^.*\./, '').replace(/Activity$/, '') || '';
    });
  }

  async function act(fn, okMsg) {
    if (S.busy) return; S.busy = true; render();
    try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message, true); } finally { S.busy = false; render(); }
  }

  // ---------------------------------------------------------------- glossary (plain-language)
  const GLOSSARY = [
    ['Mobile test automation', 'Software that uses the app on a phone by itself — tapping, typing, checking what appears — so people don\'t have to repeat the same manual tests.'],
    ['Appium', 'The free tool that lets a program control a real phone or an emulator. Our generated tests use it.'],
    ['Emulator / simulator', 'A pretend phone running on your computer. Android ones are "emulators", iPhone ones are "simulators".'],
    ['Java + TestNG + Maven', 'Java is the programming language of the tests; TestNG runs them and records pass/fail; Maven downloads libraries and runs everything with one command.'],
    ['Automation framework', 'The existing project folder where a team keeps its automated tests and shared helper code. If your team already has one, upload it so new tests match it.'],
    ['Locator', 'The "address" of a button or field on a screen (for example its accessibility id or an XPath), so the test can find it.'],
    ['Accessibility id', 'A label developers give to an element (also used by screen readers). The most reliable kind of locator.'],
    ['XPath', 'A locator that describes the path to an element in the screen\'s structure. Works everywhere but breaks easily when the screen changes.'],
    ['Page object', 'One Java class per app screen that holds that screen\'s locators and simple actions (e.g. "tap Login").'],
    ['Test case', 'A written check: steps to perform and the result you expect. You import your existing ones — you never have to rewrite them.'],
    ['Self-healing', 'When a locator stops working because the app changed, the agent looks for the element again and suggests a fix — automatically only when it\'s very sure, otherwise it asks you.'],
    ['LocatorForge', 'Your team\'s existing service that reads an app build (APK/IPA) and lists all its elements and locators.'],
    ['Cloud devices', 'Real phones you rent over the internet from a service such as LambdaTest, BrowserStack or Sauce Labs. Tests run on them instead of a phone plugged into your computer.'],
    ['Access key', 'A password-like code a cloud device service gives you for programs (like this one). It is stored encrypted for your user (VS Code secure storage, or Windows data protection in the IntelliJ version), never in your project.'],
    ['APK / IPA', 'The installable app file: APK for Android, IPA for iPhone.'],
    ['Reviewer', 'The agent’s checker. Before any change to your project is kept (generated scripts, Copilot’s code, a fix) it lists problems: broken framework rules, invented locators, copied code, secrets. You compare, correct or undo each file, then keep the rest.'],
    ['Token', 'The unit AI services count text in (about ¾ of a word). The agent limits how many tokens it may use per request and per day, so Copilot costs stay under control.'],
    ['Category', 'A group of test cases such as Smoke, Sanity or Regression, taken from the "Test type" column of your file and from your suites. Click one to work only with those cases.'],
    ['GitHub Copilot model', 'The AI "brain" Copilot uses (several are available). Some can look at screenshots, some can only read text.'],
    ['Scenario A / B / C', 'A = your framework is well organised and will be reused as-is. B = partly organised; it will be reused and gaps filled. C = no usable framework; a standard one will be created.'],
  ];

  // ---------------------------------------------------------------- navigation
  const NAV = [
    ['Prerequisites', [['home', 'Getting started'], ['clients', 'Clients & apps'], ['framework', 'Automation framework'], ['setup', 'Computer setup'], ['cloud', 'Cloud devices'], ['ai', 'GitHub Copilot'], ['locatorforge', 'LocatorForge']]],
    ['Automate', [['fdoctor', 'Framework Doctor'], ['import', 'Import test cases'], ['cases', 'Test cases'], ['screen', 'Screen analyzer'], ['generator', 'Generate scripts'], ['review', 'Reviewer'], ['locators', 'Locator repository']]],
    ['App Lab', [['labBug', 'Bug reproducer'], ['labCompare', 'Build compare'], ['labHunt', 'Bug hunter'], ['labNetwork', 'Network lab'], ['labLang', 'Language check']]],
    ['Run', [['execution', 'Run tests'], ['reports', 'Reports & history'], ...(PHASE2 ? [['healing', 'Self-healing']] : []), ['dashboard', 'Dashboard']]],
    ['Help', [['glossary', 'Words explained']]],
  ];
  // every menu group opens and closes; what a person opened or closed is remembered
  const groupOf = (id) => (NAV.find(([, items]) => items.some(([x]) => x === id)) || [])[0];
  S.open = { Prerequisites: false, Automate: true, 'App Lab': true, Run: true, Help: false, ...(saved.open || {}) };
  if (S.section !== 'home' && groupOf(S.section)) S.open[groupOf(S.section)] = true;
  const keepState = () => vscode.setState({ section: S.section, open: S.open });
  const PLANNED = {};

  function renderNav() {
    $('#nav').innerHTML = '<div class="brand">Mobile Automation Agent</div>' + NAV.map(([g, items]) => {
      const links = items.map(([id, label, chunk]) =>
        `<button data-go="${id}" class="${S.section === id ? 'active' : ''}"><span>${esc(label)}</span>${chunk ? '<span class="soon">soon</span>' : ''}</button>`).join('');
      const open = !!S.open[g];
      return `<button class="group-toggle" data-nav-toggle="${esc(g)}" aria-expanded="${open}" aria-controls="navDrop${esc(g)}" title="${open ? 'Hide' : 'Show'} ${esc(g)}"><span>${esc(g)}</span><span class="chev" aria-hidden="true">${open ? '▾' : '▸'}</span></button><div class="drop" id="navDrop${esc(g)}" ${open ? '' : 'hidden'}>${links}</div>`;
    }).join('');
    // narrow panels show the menu as one scrolling row of tabs: keep the current one visible
    const nav = $('#nav'); const act = $('#nav button.active');
    if (act && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = Math.max(0, act.offsetLeft - (nav.clientWidth - act.offsetWidth) / 2);
  }
  function markDirty() { S.dirty = true; ['#dirtyBar', '#dirtyBadge'].forEach((s) => { const e = $(s); if (e) e.hidden = false; }); }
  function go(section) {
    if (section === 'screen' && S.section !== 'screen') S.cloudScr = undefined;   // the cloud app or phone may have changed
    if (S.dirty && S.section === 'clients' && section !== 'clients') {
      if (!S.leaveArmed) { S.leaveArmed = true; toast('You have unsaved changes on this page. Press "Save changes", or click again to leave without saving.', true); return; }
      S.dirty = false; S.leaveArmed = false; loadState();
    }
    S.leaveArmed = false;
    S.section = section || 'home'; if (!PHASE2 && S.section === 'healing') S.section = 'home'; if (groupOf(S.section)) S.open[groupOf(S.section)] = true; keepState(); render(); window.scrollTo(0, 0);
    if (S.section === 'cases') loadCases();
    if (/^lab/.test(S.section)) { S.labLoading = true; loadLab(); }   // 0.10.29: fresh for the active client
    if ((S.section === 'setup' || S.section === 'screen') && !S.doctor) loadDoctor();
    if (S.section === 'healing') loadHeal();
    if (S.section === 'generator' && !S.cases) loadCases();
    if (S.section === 'locators' && !S.locs) loadLocs();
    if (S.section === 'framework' && !S.style) loadStyle();
    if (S.section === 'execution') loadRunPlan();
    if (S.section === 'cloud' && !S.cloud) loadCloud();
    if (S.section === 'reports') loadRuns();
    if (S.section === 'dashboard') loadDash();
    if (S.section === 'fdoctor') loadFd();
    if (S.section === 'review') loadReview();
    if (S.section === 'ai' && !S.copilot) loadCopilot(); }

  // ---------------------------------------------------------------- top bar
  function renderTop() {
    const st = S.state; const sel = $('#clientSelect');
    sel.innerHTML = st && st.clients.length ? st.clients.map((c) => `<option value="${esc(c.id)}" ${c.id === (S.switchingId || st.activeClientId) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')
      : '<option value="">— no client yet —</option>';
    sel.disabled = !st || !st.clients.length || !!S.switching;
    $('#topInfo').textContent = st ? `v${st.version}` : '';
    // a visible "working" sign for every wait (choosing a client, saving, scanning, …): the person is never left guessing
    const busyText = S.switching ? `Switching to ${S.switching}…` : S.notice ? S.notice : S.busy ? 'Working…' : '';
    $('#topBusy').hidden = !busyText; $('#topBusyText').textContent = busyText;
    if (S.restarting && !$('#restartOverlay')) {
      const o = document.createElement('div'); o.id = 'restartOverlay'; o.className = 'overlay'; o.setAttribute('role', 'status');
      o.innerHTML = '<span class="spinner big" aria-hidden="true"></span><h2>Opening the project in VS Code…</h2><p class="muted">VS Code is reloading its extensions once. The agent opens again by itself in a few seconds — nothing is lost.</p>';
      document.body.appendChild(o);
    }
  }

  // ---------------------------------------------------------------- pages
  const pages = {};

  pages.home = () => {
    if (S.ver === undefined) { S.ver = null; call('versionCheck').then((v) => { S.ver = v; if (v && v.newer) render(); }).catch(() => {}); }
    const st = S.state; const c = st.client; const cp = S.copilot;
    const steps = [
      { done: !!c, title: 'Add a client', text: 'A client is the company or app you are testing for. Each client\'s settings are kept completely separate.', btn: c ? null : ['go', 'clients', 'Add a client'] },
      { done: !!(c && c.framework), title: 'Upload your automation project — or create one', text: 'If your team already has automated tests, upload that project so new tests follow the same style and reuse its code (nothing in it is changed). No project yet? The agent can create a standard one for you.' + (c ? '' : ' (Add a client first.)'), btn: c ? ['go', 'framework', c.framework ? 'View results' : 'Upload or create'] : null },
      { done: !!(S.doctor && S.doctor.ready.android), title: 'Check your computer', text: S.doctor ? (S.doctor.ready.android ? 'Everything needed to run Android tests is ready.' : `${S.doctor.checks.filter((x) => ['missing', 'bad'].includes(x.status)).length} thing(s) still needed to run tests on a phone. Most can be fixed with one click.`) : 'Checks that Java, Maven, Appium and a phone or emulator are ready, and fixes what it can for you.', btn: ['go', 'setup', 'Check computer'] },
      { done: !!(cp && cp.status.state === 'available'), title: 'Connect GitHub Copilot', text: 'The agent uses your existing GitHub Copilot to understand test cases and screens. No extra subscription or key is needed.', btn: ['go', 'ai', 'Check Copilot'] },
      { done: !!((S.lf && S.lf.ok) || (c && c.locatorForge && c.locatorForge.lastCheck && c.locatorForge.lastCheck.ok)), optional: true, title: 'Check LocatorForge (optional)', text: 'LocatorForge reads your app build and lists every button and field. This checks the agent can reach it. Teams that do not use LocatorForge (or work outside the office network) can skip it.', btn: ['go', 'locatorforge', 'Check connection'] },
      { done: !!st.caseCount, title: 'Import your test cases', text: st.caseCount ? `${st.caseCount} test cases imported.` : 'Upload the Excel, ODS or CSV file your team already uses. You never need to rewrite test cases.', btn: c ? ['go', st.caseCount ? 'cases' : 'import', st.caseCount ? 'View test cases' : 'Import test cases'] : null },
    ];
    const next = steps.find((s) => !s.done && !s.soon && !s.optional) || steps.find((s) => !s.done && !s.soon);   // optional steps last (MAA-024)
    return `<h1>Getting started</h1>
      <p class="lead">This tool turns the test cases you already have into automated mobile tests. It reads your existing automation project, looks at your app\'s screens, writes Java + Appium test code, runs it, and shows why a test failed.</p>
      ${S.ver && S.ver.newer ? `<div class="help warn"><b>A newer version is available: ${esc(S.ver.latest)}</b> (you have ${esc(S.ver.current)}). Update it from the Extensions view (VS Code) or Settings → Plugins (IntelliJ): many problems people report are already fixed there.</div>` : ''}
      ${next ? `<div class="help"><b>Your next step:</b> ${esc(next.title)}.</div>` : ''}
      <div class="card"><ol class="steps">${steps.map((s, i) => `<li>
        <span class="dot ${s.done ? 'ok' : s === next ? 'todo' : ''}">${s.done ? '✓' : i + 1}</span>
        <div><b>${esc(s.title)}</b> ${s.soon ? '<span class="badge">coming soon</span>' : ''}<p class="muted small">${esc(s.text)}</p></div>
        <div>${s.btn ? `<button class="btn ${s === next ? '' : 'secondary'}" data-go="${s.btn[1]}">${esc(s.btn[2])}</button>` : ''}</div></li>`).join('')}</ol></div>
      <div class="card"><h3>Try it without your app</h3><p class="small">A demo client with LambdaTest's public sample app and four test cases: the whole flow (screens, scripts, runs, reports) in about 10 minutes, without VPN or test accounts. It uses the LambdaTest login of the client chosen now.</p><button class="btn secondary" data-act="demoCreate" ${S.busy ? 'disabled' : ''}>Create the demo client</button></div>
      <div class="card"><h3>Something does not work?</h3><p class="small">Make a diagnostics file: versions, tools, the last runs and log lines - <b>no PINs, passwords or keys</b>. Send it to whoever helps you.</p><button class="btn secondary" data-act="diagnostics">Create the diagnostics file</button></div>
      <p class="muted small">New to these words? See <button class="btn link" data-go="glossary">Words explained</button>. Your settings are stored in <code>${esc(st.home)}</code> <button class="btn link" data-act="openHome">open folder</button></p>`;
  };

  pages.clients = () => {
    const st = S.state; const c = st.client;
    const add = `<div class="card"><h3>Add a client</h3>
      <label class="field"><span>Client name</span><input type="text" id="newClientName" placeholder="e.g. Acme Bank" maxlength="60" /><small>The company or product you are testing. You can add as many clients as you like.</small></label>
      <button class="btn" data-act="createClient" ${S.busy ? 'disabled' : ''}>Add client</button></div>`;
    if (!c) return `<h1>Clients & apps</h1><p class="lead">Start by adding the client you are testing for.</p>${add}`;
    const projects = c.projects || []; const envs = c.environments || [];
    return `<h1>Clients & apps</h1>
      <p class="lead">Settings for <b>${esc(c.name)}</b>. Switch client with the menu at the top. Nothing here is shared with other clients.</p>
      <details ${st.clients.length ? '' : 'open'}><summary>+ Add another client</summary>${add}</details>
      <div id="dirtyBar" class="toast" ${S.dirty ? '' : 'hidden'}>You have unsaved changes. Press <b>Save changes</b> at the bottom.</div>
      <div class="card">
        <label class="field"><span>Client name</span><input type="text" id="cName" value="${esc(c.name)}" maxlength="60" /></label>
      </div>
      <h2>Projects and apps</h2>
      <p class="muted small">A project groups the apps you test for this client (for example "Consumer app" and "Merchant app").</p>
      <div id="projects">${projects.map((p, pi) => projectCard(p, pi)).join('') || '<div class="empty">No projects yet.</div>'}</div>
      <button class="btn secondary" data-act="addProject">+ Add project</button>
      <h2>Environments</h2>
      <p class="muted small">Where the app runs, e.g. QA, UAT. Passwords are never typed here: write <code>env:NAME</code> and keep the real value in an environment variable called NAME on your computer.</p>
      <div id="envs">${envs.map((e, ei) => envCard(e, ei)).join('') || '<div class="empty">No environments yet.</div>'}</div>
      <button class="btn secondary" data-act="addEnv">+ Add environment</button>
      <div class="row" data-css="margin-top:20px"><button class="btn" data-act="saveClient" ${S.busy ? 'disabled' : ''}>Save changes</button><span id="dirtyBadge" class="badge warn" ${S.dirty ? '' : 'hidden'}>not saved yet</span>
        <button class="btn link" data-act="archiveClient" ${S.busy ? 'disabled' : ''} title="Moves this client's settings to the archive folder (can be restored); the automation project is not touched">remove this client…</button></div>`;
  };
  function projectCard(p, pi) {
    const apps = p.apps || [];
    return `<div class="card" data-project="${pi}">
      <div class="row" data-css="justify-content:space-between"><label class="field" data-css="flex:1"><span>Project name</span><input type="text" data-f="name" value="${esc(p.name)}" placeholder="e.g. Consumer app" /></label>
        <button class="btn link" data-act="removeProject" data-i="${pi}">remove</button></div>
      ${apps.map((a, ai) => `<div class="card" data-app="${ai}">
        <div class="row" data-css="justify-content:space-between"><b>App ${ai + 1}</b><button class="btn link" data-act="removeApp" data-i="${pi}" data-j="${ai}">remove</button></div>
        <div class="grid2">
          <label class="field"><span>App name</span><input type="text" data-f="name" value="${esc(a.name)}" placeholder="e.g. Acme Pay" /></label>
          <label class="field"><span>Android app package</span><input type="text" data-f="androidPackage" value="${esc(a.androidPackage)}" placeholder="e.g. com.company.app" /><small>Android's internal app name. Ask your developers, or it appears in LocatorForge results.</small></label>
          <label class="field"><span>Android start screen (activity)</span><input type="text" data-f="androidActivity" value="${esc(a.androidActivity)}" placeholder="optional" /><small>Leave empty if unsure — the app's normal start screen is used.</small></label>
          <label class="field"><span>iOS bundle id</span><input type="text" data-f="iosBundleId" value="${esc(a.iosBundleId)}" placeholder="e.g. com.company.app" /><small>The iPhone app's internal name. Leave empty if you only test Android.</small></label>
        </div></div>`).join('')}
      <button class="btn secondary" data-act="addApp" data-i="${pi}">+ Add app</button></div>`;
  }
  function envCard(e, ei) {
    const secrets = Object.entries(e.secrets || {});
    return `<div class="card" data-env="${ei}">
      <div class="row" data-css="justify-content:space-between"><label class="field" data-css="flex:1"><span>Environment name</span><input type="text" data-f="name" value="${esc(e.name)}" placeholder="e.g. QA" /></label>
        <button class="btn link" data-act="removeEnv" data-i="${ei}">remove</button></div>
      <label class="field"><span>Notes</span><input type="text" data-f="notes" value="${esc(e.notes)}" placeholder="optional, e.g. server address or build used" /></label>
      <b class="small">Secrets (references only)</b>
      ${secrets.map(([k, v], si) => `<div class="row" data-secret="${si}" data-css="margin:4px 0"><input type="text" data-f="key" value="${esc(k)}" placeholder="e.g. LOGIN_PIN" data-css="max-width:220px" /> <span>=</span> <input type="text" data-f="val" value="${esc(v)}" placeholder="env:ACME_QA_PIN" data-css="max-width:260px" /><button class="btn link" data-act="removeSecret" data-i="${ei}" data-j="${si}">remove</button></div>`).join('')}
      <button class="btn link" data-act="addSecret" data-i="${ei}">+ add secret reference</button></div>`;
  }

  pages.framework = () => {
    const st = S.state; const c = st.client; const r = st.scan;
    if (!c) return `<h1>Automation framework</h1><div class="help">Add a client first.</div><button class="btn" data-go="clients">Add a client</button>`;
    const upload = `<div class="row"><button class="btn" data-act="uploadFolder" ${S.busy ? 'disabled' : ''}>Choose project folder</button>
      <button class="btn secondary" data-act="uploadZip" ${S.busy ? 'disabled' : ''}>Upload a ZIP file</button>
      ${r ? `<button class="btn secondary" data-act="rescan" ${S.busy ? 'disabled' : ''}>Read again</button>` : ''}
      ${PHASE2 && r && c.framework && !['generated', 'cloned'].includes(c.framework.sourceType) ? `<button class="btn link" data-act="frameworkAddHealing" ${S.busy ? 'disabled' : ''} title="Changes the tap/type helpers of this project (asks first, keeps backups)">add self-healing to this framework…</button>` : ''}</div>`;
    const intro = `<h1>Automation framework</h1>
      <p class="lead">Upload the automation project your team already uses for <b>${esc(c.name)}</b> (the folder that contains <code>pom.xml</code> and <code>src</code>). The agent reads it to learn your style and reuse your code. <b>Nothing in it is changed.</b></p>`;
    if (!r) return `${intro}<div class="card">${upload}<p class="muted small">Folder = read where it is (best if you have the project on this computer). ZIP = a copy is kept inside this client's settings.</p></div>
      <h2>No existing project?</h2>
      <div class="card"><p>The agent can create a ready-to-use Java + Appium + TestNG + Allure project for <b>${esc(c.name)}</b>, using the app and environments from <button class="btn link" data-go="clients">Clients & apps</button>. It checks that the new project compiles.</p>
        <button class="btn" data-act="createFramework" ${S.busy ? 'disabled' : ''}>Create a standard framework</button></div>
      ${stdInsideCard()}
      ${copyCard()}
      ${S.created ? createdCard() : ''}${S.copied ? copiedCard() : ''}`;
    const a = r.assessment; const L = r.locators; const conv = r.conventions; const libs = r.build.libraries || {};
    const badge = { A: 'ok', B: 'warn', C: 'bad' }[a.scenario];
    return `${intro}${S.created ? createdCard() : ''}${S.copied ? copiedCard() : ''}${replicateCard()}${copyCard() ? `<details><summary>Start ${esc(c.name)}'s project again from another client's framework</summary>${copyCard()}</details>` : ''}<div class="card">${upload}<p class="muted small">Read <code>${esc(r.root)}</code> — ${r.fileCount} files, ${r.javaFiles} Java classes, ${(r.durationMs / 1000).toFixed(1)} s, ${esc(new Date(r.scannedAt).toLocaleString())}${r.truncated ? ' — <b>stopped at 20,000 files</b>' : ''}${r.parseErrors ? `, ${r.parseErrors} file(s) could not be read` : ''}.
      <button class="btn link" data-act="openScan">full report</button> <button class="btn link" data-act="openProfile">framework profile</button></p></div>

      <div class="card"><div class="row" data-css="gap:20px"><div class="scenario">${esc(a.scenario)}</div>
        <div><span class="badge ${badge}">Scenario ${esc(a.scenario)} · ${a.score}/${a.outOf} building blocks found</span><p>${esc(a.scenarioText)}</p></div></div></div>
      <div class="help"><b>What happens next:</b> nothing for you to do on this page. The agent will use what it learned here when it writes new tests. Next, make sure <button class="btn link" data-go="ai">GitHub Copilot</button> is connected. If you change the project later, press <b>Read again</b>.</div>

      <div class="grid2">
        <div class="card"><h3>✓ Found</h3><ul class="clean">${a.present.map((x) => `<li><span class="term" title="${esc(x.explain)}">${esc(x.label)}</span></li>`).join('')}</ul></div>
        <div class="card"><h3>Missing</h3>${a.missing.length ? `<ul class="clean">${a.missing.map((x) => `<li><b>${esc(x.label)}</b><br><span class="muted small">${esc(x.explain)}</span></li>`).join('')}</ul>` : '<p class="muted">Nothing important is missing.</p>'}</div>
      </div>

      ${a.recommendations.length ? `<h2>Recommendations</h2><div class="card"><ul class="clean">${a.recommendations.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}

      <h2>What is in the project</h2>
      <div class="card table-wrap"><table><tr><th>Part</th><th>What it means</th><th>Classes</th></tr>
        ${Object.values(r.roles).sort((x, y) => y.count - x.count).map((x) => `<tr><td><b>${esc(x.label)}</b></td><td class="small muted">${esc(x.explain)}</td><td><details><summary>${x.count}</summary><span class="small">${x.sample.map(esc).join(', ')}${x.count > x.sample.length ? ' …' : ''}</span></details></td></tr>`).join('')}
      </table></div>
      <div class="card table-wrap"><table><tr><th>Ability</th><th>What it means</th><th>Files</th></tr>
        ${Object.values(r.capabilities).map((x) => `<tr><td><b>${esc(x.label)}</b></td><td class="small muted">${esc(x.explain)}</td><td>${x.count}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">None detected.</td></tr>'}
      </table></div>

      <h2>Build and libraries</h2>
      <div class="card"><p>${r.build.tool ? `<b>${esc(r.build.tool)}</b> (<code>${esc(r.build.file)}</code>), Java <b>${esc(r.build.javaVersion || 'not stated')}</b>, ${r.build.dependencyCount} libraries.` : 'No Maven or Gradle build file found.'}</p>
        <div class="row">${Object.values(libs).map((l) => `<span class="badge">${esc(l.label)} ${esc(l.version)}</span>`).join('')}</div></div>

      ${styleCard()}${rulesCard()}
      <details><summary class="small">Project conventions found (technical)</summary>
      <div class="card table-wrap"><table>
        <tr><td>Test package</td><td><code>${esc(conv.testPackage || '—')}</code></td></tr>
        <tr><td>Page-object package</td><td><code>${esc(conv.pageObjectPackage || '—')}</code></td></tr>
        <tr><td>Business-flow package</td><td><code>${esc(conv.featurePackage || '—')}</code></td></tr>
        <tr><td>Tests extend</td><td><code>${esc(conv.testBaseClass || '—')}</code></td></tr>
        <tr><td>Page objects extend</td><td><code>${esc(conv.pageBaseClass || '—')}</code></td></tr>
        <tr><td>Class names</td><td>${esc([conv.naming.classPrefix && `prefix "${conv.naming.classPrefix}"`, conv.naming.pageObjectSuffix && `page objects end in "${conv.naming.pageObjectSuffix}"`, conv.naming.featureSuffix && `flows end in "${conv.naming.featureSuffix}"`, conv.naming.testSuffix && `tests end in "${conv.naming.testSuffix}"`].filter(Boolean).join(', ') || '—')}</td></tr>
        <tr><td>Checks (assertions)</td><td>${conv.assertionCalls.map((x) => `<code>${esc(x.name)}</code>`).join(' ') || '—'}</td></tr>
        <tr><td>Report calls</td><td>${conv.reportingCalls.map((x) => `<code>${esc(x.name)}</code>`).join(' ') || '—'}</td></tr>
        <tr><td>Tests</td><td>${conv.testMethodCount} test methods; longest is ${conv.longestTestMethodLines} lines</td></tr>
      </table></div></details>

      <h2>Locators already in the project</h2>
      <p class="muted small">A locator is the "address" the test uses to find a button or field. The agent will reuse these instead of creating new ones. Duplicates below are just for information — nothing breaks because of them.</p>
      <div class="card"><p><b>${L.elements}</b> elements with <b>${L.total}</b> locators. ${Object.entries(L.byStrategy).sort((x, y) => y[1] - x[1]).map(([k, v]) => `<span class="badge">${esc(k)} ${v}</span>`).join(' ')}</p>
        <p class="muted small">Platforms: ${Object.entries(L.byPlatform).map(([k, v]) => `${esc(k === 'any' ? 'both/generic' : k)} ${v}`).join(', ') || '—'}</p>
        ${L.caseDuplicateCount ? `<details><summary>${L.caseDuplicateCount} name(s) declared twice with different capital letters</summary><ul class="clean small">${L.caseDuplicates.map((d) => `<li><code>${esc(d.class)}</code>: ${d.fields.map(esc).join(' / ')}</li>`).join('')}</ul></details>` : ''}
        ${L.valueDuplicateCount ? `<details><summary>${L.valueDuplicateCount} locator(s) declared in more than one place</summary><div class="table-wrap"><table class="small"><tr><th>Locator</th><th>Declared in</th></tr>${L.valueDuplicates.map((d) => `<tr><td><code>${esc(d.strategy)}: ${esc(d.value)}</code></td><td>${d.where.map(esc).join('<br>')}</td></tr>`).join('')}</table></div></details>` : ''}
      </div>

      <h2>Other files</h2>
      <div class="card small"><p>Suite files: ${r.suites.map((s) => `<code>${esc(s.file)}</code> (${s.classes} classes)`).join(', ') || 'none'}</p>
        <p>Existing AI agent instructions: ${r.agentFiles.map((f) => `<code>${esc(f)}</code>`).join(', ') || 'none'} ${r.agentFiles.length ? '— kept unchanged and respected.' : ''}</p>
        <p>CI pipelines: ${r.ci.map((f) => `<code>${esc(f)}</code>`).join(', ') || 'none'}</p>
        <p>${r.propertiesCount} .properties files, ${r.dataFileCount} test-data files, ${r.featureFileCount} Cucumber feature files.</p></div>`;
  };

  async function loadStyle() { try { S.style = await call('styleGet'); } catch (e) { S.style = { error: e.message }; } try { S.rules = await call('frameworkRulesInfo'); } catch { S.rules = null; } render(); }
  /** The framework's written rules (spec + Copilot agent instructions) that Copilot gets when it reviews generated code. */
  function rulesCard() {
    const R = S.rules; if (!R) return '';
    return `<div class="card"><h3>Framework rules for Copilot</h3>
      <p class="small">When you ask Copilot to review a generated test class, it also gets these rules files (framework spec, Copilot agent instructions). The code itself follows the style learned from your project's code.</p>
      ${R.files.length ? `<ul class="clean small">${R.files.map((f) => `<li><code>${esc(f.file)}</code>${f.chosen ? ' <span class="badge ok">chosen by you</span>' : ''}</li>`).join('')}</ul>` : '<p class="small"><span class="badge warn">none found</span> No spec or instructions file in the project (.github/agents, .github/copilot-instructions.md, Docs).</p>'}
      <div class="row"><button class="btn link" data-act="rulesChoose" ${S.busy ? 'disabled' : ''}>choose rules files…</button>${R.files.some((f) => f.chosen) ? `<button class="btn link" data-act="rulesReset" ${S.busy ? 'disabled' : ''}>use the project's own files again</button>` : ''}</div></div>`;
  }
  /** House style learned from the team's own code (existing frameworks only). */
  function styleCard() {
    const st = S.style;
    if (!st) return '<h2>Style the generated tests will follow</h2><div class="empty">Loading…</div>';
    if (st.error || !st.effective) return '';
    const e = st.effective; const ev = e.evidence || {};
    const H = e.helpers || {};
    const helper = (r, label) => (H[r] ? `<code>${esc(H[r].name)}(${esc(H[r].params.join(', '))})</code> <span class="muted">used ${H[r].uses}×</span>` : `<span class="badge warn">not found</span> <span class="muted small">${esc(label)}</span>`);
    return `<h2>Style the generated tests will follow</h2>
      <p class="muted small">Learned from your team's own code, so new tests look like they wrote them. Each line says what it was learned from. You normally don't change anything here.</p>
      ${e.gaps && e.gaps.length ? `<div class="help">Could not learn: ${e.gaps.map(esc).join('; ')}. Tests that need these become DRAFT.</div>` : ''}
      <div class="card table-wrap"><table class="small">
        <tr><td data-css="width:190px">Where new files go</td><td>tests <code>${esc(e.packages.tests)}</code> · pages <code>${esc(e.packages.pageObjects)}</code> · features <code>${esc(e.packages.features || '—')}</code><br><span class="muted">${esc(ev.packages || '')}</span></td></tr>
        <tr><td>Class names</td><td><code>${esc(e.naming.prefix)}&lt;Module&gt;${esc(e.naming.pageSuffix)}</code>, <code>${esc(e.naming.prefix)}&lt;Module&gt;${esc(e.naming.featureSuffix)}</code>, <code>${esc(e.naming.prefix)}&lt;Module&gt;${esc(e.naming.testSuffix)}</code>. Existing classes are never changed; if a name is taken, "Agent" is added.</td></tr>
        <tr><td>Page objects</td><td class="muted">${esc(ev.page || '')}</td></tr>
        <tr><td>Tap / type / read / visible</td><td>${helper('tap', 'tap')} · ${helper('type', 'type')} · ${helper('read', 'read text')} · ${helper('visible', 'is visible')}</td></tr>
        <tr><td>Test shape</td><td class="muted">${esc(ev.testShape || '')}</td></tr>
        <tr><td>Checks</td><td class="muted">${esc(ev.assertions || '')}</td></tr>
        <tr><td>Ids, expected texts, data</td><td class="muted">${esc(ev.properties || '—')} — new entries are only <b>added</b>; existing keys are never changed.</td></tr>
      </table></div>
      <div class="card"><h3>What you may change</h3>
        <label class="small">Login call used when a test case says the user is logged in <span class="muted">(${e.login && !e.login.edited ? `learned: used ${e.login.uses}× in your tests` : e.login ? 'set by you' : 'none learned — login steps stay DRAFT'})</span></label>
        <input type="text" id="styLogin" value="${esc(e.login ? e.login.statement : '')}" placeholder="e.g. login(DataDriven.getUserByStatus(&quot;SY1&quot;), DataDriven.getUserPinByStatus(&quot;SY1&quot;));">
        <div class="row" data-css="margin-top:6px">
          <label class="small">New test classes go to package <input type="text" id="styPkg" value="${esc(e.packages.tests)}" data-css="max-width:260px"></label>
          <label class="small">Default TestNG group <select id="styGroup">${(e.test.groups || []).map((g) => `<option ${g === e.test.defaultGroup ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
        </div>
        <p class="muted small">The login call must use your framework's own data lookup (never a real number or PIN). A test case whose priority matches a group name (for example P0) gets that group.</p>
        <button class="btn" data-act="styleSave" ${S.busy ? 'disabled' : ''}>Save</button></div>`;
  }

  /** Copy another client's framework for this client (C44): same structure, this client's login, secrets out, healing in. */
  function copyCard() {
    const c = S.state.client; const others = (S.state.clients || []).filter((x) => x.id !== c.id && x.copySource);
    if (!others.length) return '';
    return `<div class="card"><h3>Use another client's framework</h3>
      <p>Creates <b>${esc(c.name)}</b>'s project as a copy of another client's framework: the same base classes, utilities, reports and folder layout, with the packages renamed for ${esc(c.name)}. That client's own screens and tests are left out. ${esc(c.name)}'s login is added (the one-time code is used only when the OTP screen is shown), and every password or key in the copied settings becomes an <code>env:</code> reference. Generated tests then follow that framework's style. A framework with another folder layout is copied as it is, without its tests. The other project is only read, never changed.</p>
      <div class="row"><select id="copyFrom">${others.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select>
      <button class="btn" data-act="createFrameworkFrom" ${S.busy ? 'disabled' : ''}>Create ${esc(c.name)}'s project from it</button></div></div>`;
  }
  /** Feedback 9 Dec: replicate THIS client's framework for another client, starting from the client that has it. */
  function replicateCard() {
    const c = S.state.client; const me = (S.state.clients || []).find((x) => x.id === c.id);
    if (!me || !me.copySource) return '';
    const others = (S.state.clients || []).filter((x) => x.id !== c.id);
    const how = `<p class="small">The new project gets ${esc(c.name)}'s base classes, utilities, reports and folder layout with the packages renamed for the other client. ${esc(c.name)}'s own screens, tests, servers, users and secrets are <b>not</b> copied (secrets become <code>env:</code> references). The other client's login is added from its own locators and settings, the copy is compiled, and every change is listed in <code>AGENT_CHANGES.md</code>. ${esc(c.name)}'s project is only read. <b>Other layouts</b> (no <code>src/test/java/framework/&lt;Name&gt;Framework</code> folder) are copied as they are: same packages and classes, nothing renamed, the other client's test classes (<code>@Test</code>), TestNG suites, apps and Excel data left out, secrets and servers taken out of the settings the same way.</p>`;
    return `<details class="card"><summary><b>Use ${esc(c.name)}'s framework for another client</b> (replicate this project)</summary>${how}
      ${others.length ? `<div class="row"><label class="small">For client <select id="replTo">${others.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}${o.framework ? ' (already has a project — it will be replaced only if you confirm)' : ''}</option>`).join('')}</select></label>
      <button class="btn" data-act="replicateTo" ${S.busy ? 'disabled' : ''}>Create that client's project from ${esc(c.name)}'s</button></div>
      <p class="muted small">The agent switches to that client, asks where to create the folder, and creates it.</p>`
      : `<p class="small">Add the new client first (<button class="btn link" data-go="clients">Clients & apps</button>: its name, app and login), then come back here.</p>`}</details>`;
  }
  function copiedCard() {
    const r = S.copied; const R = r.report || {};
    return `<div class="card"><h3>${r.compile.ran ? (r.compile.ok ? '<span class="badge ok">compiles</span>' : '<span class="badge bad">does not compile</span>') : ''} Project created from ${esc(r.from)}</h3>
      <p><code>${esc(r.target)}</code> — ${r.files} files. Every change is listed in <code>AGENT_CHANGES.md</code> in the project.</p>
      <ul class="small">${r.asIs ? `<li>Copied as it is (this framework has no framework/&lt;Name&gt;Framework folder): ${(R.leftOutTests || []).length} test class(es) of ${esc(r.from)} left out</li>` : `<li>${(R.patched || []).length} additions (PIN/OTP never logged, env: settings)</li>`}
      <li>${(R.secrets || []).length} secret(s) taken out — set these environment variables: ${[...new Set((R.secrets || []).map((x) => x.now.replace(/^env:|environment variable /, '')))].map((x) => `<code>${esc(x)}</code>`).join(', ') || 'none'}</li>
      <li>${(R.blanked || []).length} value(s) of the other client emptied (servers, users, ids)</li>
      ${(R.todo || []).map((x) => `<li><b>To do:</b> ${esc(x)}</li>`).join('')}</ul>
      ${r.compile.ran && !r.compile.ok ? `<pre class="small" data-css="white-space:pre-wrap;max-height:240px;overflow:auto">${esc(r.compile.output || '')}</pre>` : ''}
      <button class="btn link" data-act="openFramework">open it in VS Code</button> · next: <button class="btn link" data-go="generator">Generate scripts</button></div>`;
  }
  /** Feedback 9 Dec: what the standard framework is made of, and how it was checked. */
  function stdInsideCard() {
    const r = (a, b) => `<tr><td><code>${a}</code></td><td>${b}</td></tr>`;
    return `<details class="card"><summary><b>What's inside the standard framework</b></summary><div class="small">
      <p>Java + Appium (UiAutomator2 / XCUITest) + TestNG + Allure, built with Maven. One project for Android and iPhone; the platform is a setting.</p>
      <table class="small"><tr><th>Folder (under <code>src/test/java/&lt;package&gt;</code>)</th><th>What it does</th></tr>
      ${r('config/Config, TestData', 'reads <code>config/&lt;environment&gt;.properties</code> and test data; any value can be <code>env:NAME</code>, so PINs and keys stay out of the project')}
      ${r('core/DriverManager, BaseTest, BasePage, Platform', 'starts and stops the Appium session for each test (local phone, emulator or cloud), common page actions')}
      ${r('locators/Locator', 'one element with several ways to find it, tried best first; records which way worked (fed back to the Locator repository after a run)')}
      ${r('utilities/Wait, Gesture, Screenshot', 'waits for elements (no fixed sleeps), swipes and scrolls, screenshots')}
      ${r('reporting/Evidence', 'screenshot and page source on every failure, attached to the Allure report')}
      ${r('tests/', 'AppLaunchTest (the app starts) — generated tests are added here, one class per module')}
      ${r('src/test/resources', 'environment settings, test data and the TestNG suite <code>ALL.&lt;Client&gt;.xml</code>; the agent adds the generated tests to it')}
      <p><b>How it was checked:</b> the created project must compile (the agent compiles it right away), and the Framework Doctor gives a freshly created project 100 of 100. Self-healing code is included but switched off until phase 2 (<code>healing.enabled=false</code>).</p></div></details>`;
  }
  function createdCard() {
    const k = S.created;
    const comp = !k.compile.ran ? '<span class="badge warn">not compiled yet</span> Maven is not available — see <button class="btn link" data-go="setup">Computer setup</button>.'
      : k.compile.ok ? '<span class="badge ok">compiles</span>' : `<span class="badge bad">does not compile</span><pre class="small" data-css="white-space:pre-wrap">${esc(k.compile.output)}</pre>`;
    return `<div class="card"><b>New project created</b> at <code>${esc(k.target)}</code> — ${k.files} files, Java ${k.javaVersion}, package <code>${esc(k.basePackage)}</code>. ${comp}
      ${k.missingApp ? '<div class="help">No app id was set for this client, so the settings file has an empty app package. Add the app in <b>Clients & apps</b>, or edit <code>src/test/resources/config/*.properties</code>.</div>' : ''}
      <div class="row" data-css="margin-top:8px"><button class="btn secondary" data-act="openFramework">Open the project in a new VS Code window</button></div></div>`;
  }

  /** D71: the LambdaTest tunnel — what it is, which one, where its program is, and a test button. */
  function tunnelBlock(T, prop) {
    T = T || { kind: 'none' };
    const on = T.kind === 'team' ? prop !== 'false' : prop === 'true';
    const what = '<p class="muted small">A <b>tunnel</b> is a secure connection from this computer to LambdaTest. The cloud phone then reaches servers that only your company network can reach (UAT/test servers behind a VPN or firewall). Not needed when the app only talks to public servers.</p>';
    if (T.kind === 'none') return `${what}<p class="small">This project never asks LambdaTest for a tunnel, so none is started. If its app needs your company network, its own code has to request one (<code>tunnel</code> / <code>tunnelName</code> in the LambdaTest options).</p>`;
    const st = { ready: ['ok', 'tunnel program found'], missing: ['bad', 'tunnel program missing'], broken: ['bad', 'tunnel program damaged (blocked download)'] }[T.state] || ['', T.state];
    const who = T.kind === 'team' ? `Your framework's code starts a tunnel named <code>${esc(T.name)}</code>. The agent starts the project's LT.exe with that same name just before the run, so the framework finds it running, and stops it after the run.`
      : `This project was created by the agent. With the tunnel on, the agent starts LT.exe as <code>${esc(T.name)}</code> before the run, adds <code>tunnel=true</code> and <code>tunnelName=${esc(T.name)}</code> to the LambdaTest options, and stops it after the run.`;
    return `<label class="row small"><input type="checkbox" data-rtunnel ${on ? 'checked' : ''}> Use the LambdaTest tunnel</label>${what}
      <details ${T.state !== 'ready' && on ? 'open' : ''}><summary class="small">Tunnel details <span class="badge ${st[0]}">${esc(st[1])}</span></summary><div class="small">
        <p>${who}</p>
        <table class="small"><tr><td>Tunnel name</td><td><code>${esc(T.name)}</code></td></tr><tr><td>Program</td><td><code>${esc(T.exe)}</code></td></tr>
        <tr><td>Login</td><td>your LambdaTest user name and access key from the Cloud devices page (the key is never written in a log)</td></tr>
        <tr><td>Log of a run</td><td><code>tunnel.log</code> in that run's folder (Reports & history)</td></tr></table>
        ${T.state !== 'ready' ? `<div class="help"><b>How to get the tunnel program:</b> download <code>${esc(T.download)}</code> (use another network, e.g. a phone hotspot, if this one blocks it), unzip it and put <code>LT.exe</code> at <code>${esc(T.exe)}</code>. Then press "Test the tunnel".</div>` : ''}
        <p class="muted">The tunnel is open only while a run is going. LambdaTest shows it under <b>Automation → Tunnels</b> while it runs.</p>
        <button class="btn secondary" data-act="tunnelTest" ${S.busy || T.state !== 'ready' ? 'disabled' : ''}>Test the tunnel</button> <span class="muted">starts it once, waits until LambdaTest confirms, then stops it (up to 2 minutes)</span>
      </div></details>`;
  }

  // ---------------------------------------------------------------- computer setup (C17)
  const ACTION_LABEL = { startEmulator: 'Start emulator', downloadMaven: 'Download Maven', downloadPlatformTools: 'Download Android tools', installAppium: 'Install Appium', installUia2: 'Install Android driver', startAppium: 'Start Appium' };
  const ST = { ok: ['ok', '✓ Ready'], warn: ['warn', 'Works, but see note'], missing: ['bad', 'Missing'], bad: ['bad', 'Problem'], skipped: ['', 'Waiting on the step above'], unavailable: ['', 'Not possible here'] };
  pages.setup = () => {
    const d = S.doctor;
    const intro = `<h1>Computer setup</h1><p class="lead">To run tests on a phone, this computer needs a few free tools. The agent checks each one, explains what it is, and fixes what it safely can with one click. Downloads come from the official sites and are checked against their published fingerprints.</p>`;
    if (!d) return `${intro}<div class="empty">Checking your computer…</div>`;
    const need = d.checks.filter((x) => ['missing', 'bad'].includes(x.status));
    return `${intro}
      <div class="card">${d.ready.android ? '<span class="badge ok">Ready</span> Everything needed to run Android tests is in place.'
        : `<span class="badge warn">${need.length} thing(s) needed</span> Work from top to bottom — later steps depend on earlier ones.`}
        ${d.ready.build ? '' : '' } <button class="btn link" data-act="doctor" ${S.busy ? 'disabled' : ''}>check again</button></div>
      <div class="card table-wrap"><table><tr><th>What</th><th>Status</th><th>Found</th><th></th></tr>
      ${d.checks.map((x) => `<tr><td><b>${esc(x.label)}</b><br><span class="muted small">${esc(x.what)}</span></td>
        <td><span class="badge ${ST[x.status][0]}">${ST[x.status][1]}</span></td>
        <td class="small">${esc(x.found)}${x.fix ? `<div class="help small">${esc(x.fix)}</div>` : ''}</td>
        <td>${x.action ? `<button class="btn" data-act="tool" data-tool="${x.action}" ${S.busy ? 'disabled' : ''}>${esc(ACTION_LABEL[x.action])}</button>` : ''}</td></tr>`).join('')}
      </table></div>
      <p class="muted small">Buttons that install or start something open a VS Code terminal so you can see exactly what runs. When it finishes, press "check again".</p>`;
  };
  async function loadDoctor() { try { S.doctor = await call('doctor'); } catch (e) { toast(e.message, true); } render(); }

  pages.ai = () => {
    const cp = S.copilot;
    const intro = `<h1>GitHub Copilot</h1><p class="lead">The agent uses <b>your own GitHub Copilot</b> inside VS Code to understand test cases and screens. No extra subscription or key. VS Code will ask you once to <b>Allow</b> access.</p>`;
    if (!cp) return `${intro}<div class="empty">Checking Copilot…</div>`;
    const st = cp.status; const good = st.state === 'available';
    const fix = { notInstalled: 'Open the Extensions view and install or enable "GitHub Copilot Chat", then come back.', notSignedIn: 'Click the account icon at the bottom-left of VS Code and sign in with the GitHub account that has your Copilot licence.', noApi: 'Update VS Code (Help → Check for Updates).' }[st.state];
    return `${intro}<div class="card"><span class="badge ${good ? 'ok' : 'bad'}">${good ? 'Connected' : 'Not connected'}</span> ${esc(st.message)}
      ${fix ? `<div class="help"><b>How to fix:</b> ${esc(fix)}</div>` : ''}<div class="row" data-css="margin-top:8px"><button class="btn secondary" data-act="refreshCopilot">Check again</button></div></div>
      ${cp.models.length ? `<h2>Available models</h2>
      <p class="muted small">A <b>model</b> is the AI "brain" Copilot uses. The agent prefers models that <b>paid</b> Copilot plans usually include. It cannot see which plan you have: on <b>Copilot Free</b> every request counts towards a small monthly limit, whichever model you pick. You don't have to choose — if you pick nothing, the agent picks one for you.</p>
      <p class="muted small"><b>Can it see screenshots?</b> Not every model can look at pictures. Press the button once per model to find out (it sends one tiny test picture). Until a model passes, the agent only sends it text (the list of elements on the screen), never pictures of your app.</p>
      ${cp.inUse ? `<div class="help"><b>In use now:</b> text → <b>${esc(cp.inUse.text || '—')}</b>; screenshots → <b>${esc(cp.inUse.pictures || 'found automatically the first time a screenshot is sent')}</b>${cp.preferred && cp.preferred !== '__auto__' ? '' : ' (chosen automatically)'}.</div>` : ''}
      <div class="card table-wrap"><table><tr><th>Preferred</th><th>Model</th><th>Cost</th><th>Can it see screenshots?</th><th></th></tr>
      <tr><td><input type="radio" name="model" value="__auto__" ${!cp.preferred || cp.preferred === '__auto__' ? 'checked' : ''} aria-label="Choose automatically"></td>
        <td><b>Automatic (recommended)</b><br><span class="muted small">The agent picks for each request: a paid-plan model for text, and for screenshots a model that can see pictures (it checks with one tiny test picture the first time).</span></td><td></td><td></td><td></td></tr>
      ${cp.models.map((m) => `<tr><td><input type="radio" name="model" value="${esc(m.id)}" ${cp.preferred === m.id ? 'checked' : ''} aria-label="Prefer ${esc(m.name)}"></td>
        <td><b>${esc(m.name)}</b><br><span class="muted small">reads up to ~${Math.round((m.maxInputTokens || 0) * 0.75 / 1000)}k words at once</span></td>
        <td>${m.included ? '<span class="badge">usually included in paid plans</span>' : '<span class="badge warn">may use extra quota</span>'}</td>
        <td>${m.vision === true ? '<span class="badge ok">yes</span>' : m.vision === false ? '<span class="badge">no — text only</span>' : `<button class="btn link" data-act="probe" data-id="${esc(m.id)}" ${S.busy ? 'disabled' : ''}>Find out</button>`}</td>
        <td><button class="btn link" data-act="testModel" data-id="${esc(m.id)}" ${S.busy ? 'disabled' : ''}>Send a test message</button></td></tr>`).join('')}
      </table></div>` : ''}
      ${good ? `<details class="card"><summary><b>Why don't I see more models? What if a model stops working?</b></summary><div class="small">
        <p>The list comes from VS Code: it shows exactly the Copilot models <b>your account and your company's Copilot policy</b> give to extensions. The agent cannot add models. To get more, open Copilot Chat, open its model picker → <b>Manage models</b> and enable them, or ask your GitHub organisation admin to allow them (Copilot settings → Policies → Models). Then press <b>Check again</b> above.</p>
        <p>Copilot's own helper models (dictation clean-up, "utility") are not listed: they are for Copilot itself.</p>
        <p>If the model in use refuses a request (no longer offered, its premium quota is used up, the request is rejected), the agent tries the next model in its order — at most two more — and only then reports the error. It never does this for a model you test with "Send a test message", or for screenshots.</p>
        <p>Limits: see "Copilot use today" below. On Copilot Free every request counts towards a small monthly limit, whichever model is used.</p></div></details>` : ''}
      ${cp.usage ? usageCard(cp.usage) : ''}
      ${S.lastAi ? `<div class="card small"><b>Last answer</b> (${esc(S.lastAi.model)}): ${esc(S.lastAi.text)}</div>` : ''}`;
  };

  /** Locator Finder (C57): the agent's own reader of app builds — on this computer, nothing uploaded. */
  function finderCard() {
    const R = S.finder;
    const head = `<h2>Read an app build on this computer</h2>
      <div class="card"><p>The agent opens the app build (APK) itself and lists every screen, button and field with the ways to find it — like LocatorForge, but <b>the build never leaves this computer</b> and no network is needed.</p>
        <div class="row"><label class="field" data-css="flex:1"><span>What to read</span><select id="finderMode">
          <option value="auto">Everything in the build (recommended)</option><option value="sdui">Only server-driven screens (SDUI)</option><option value="native">Only native Android layouts</option></select></label>
        <button class="btn" data-act="finderAnalyse" ${S.busy ? 'disabled' : ''}>Choose an app build and read it</button></div>
        <p class="muted small">Server-driven apps (like Sah): the screens bundled in the build, their accessibility names and texts in every language, and which screen each button opens. Native apps: every view's id, text, hint and accessibility name. Things the app only gets from the server at run time are not in the build — capture those with the Screen analyzer.</p></div>`;
    if (!R) return head;
    const st = R.stats || {};
    // ids as the team writes them: without "<app package>:id/" (the package is shown once above)
    const sid = (v) => (R.package && String(v || '').startsWith(`${R.package}:id/`) ? String(v).slice(R.package.length + 4) : String(v || ''));
    const list = (R.screens || []).filter((x) => !S.finderFilter || `${x.title} ${x.id}`.toLowerCase().includes(S.finderFilter.toLowerCase()));
    const SC = S.finderScreen;
    return `${head}<div class="card"><h3>${esc(R.file)} <span class="muted small">(${R.sizeMb} MB · read in ${(R.ms / 1000).toFixed(1)} s)</span></h3>
      <p><span class="badge ok">${esc(R.appType)}</span> ${R.package ? `package <code>${esc(R.package)}</code> · ` : ''}<b>${st.screens}</b> screens · <b>${st.elements}</b> elements · <b>${R.locators}</b> ways to find them${R.links ? ` · <b>${R.links}</b> screen-to-screen links` : ''}${R.languages.length ? ` · languages: ${R.languages.map(esc).join(', ')}` : ''}</p>
      <div class="row"><button class="btn" data-act="finderImport" ${S.busy ? 'disabled' : ''}>Add them to the locator repository</button>
        <button class="btn secondary" data-act="finderExport" data-format="csv">Download (CSV for Excel)</button><button class="btn secondary" data-act="finderExport" data-format="json">Download (JSON)</button></div>
      <div class="row"><label class="field" data-css="flex:1"><span>Find an element (like LocatorForge's search)</span><input type="text" id="finderQuery" placeholder="e.g. send money, login button, PIN" value="${esc(S.finderQ || '')}" /></label>
        <button class="btn secondary" data-act="finderSearch">Search</button></div>
      ${S.finderHits ? `<table class="small"><thead><tr><th>Screen</th><th>Element</th><th>Ways to find it</th></tr></thead><tbody>${S.finderHits.length ? S.finderHits.map((h) => `<tr><td>${esc(h.screen)}</td><td>${esc(h.type)} ${h.text ? `"${esc(h.text)}"` : ''}${h.contentDesc ? `<br><span class="muted">name: ${esc(h.contentDesc)}</span>` : ''}</td><td>${h.locators.map((l) => `<code>${esc(l.strategy)}</code> ${esc(l.strategy === 'id' ? sid(l.value) : l.value)}`).join('<br>') || '<span class="muted">—</span>'}</td></tr>`).join('') : '<tr><td colspan="3">Nothing found.</td></tr>'}</tbody></table>` : ''}
      <details ${S.finderOpen ? 'open' : ''}><summary>Screens in the build (${(R.screens || []).length})</summary>
        <input type="text" id="finderFilter" placeholder="filter screens" value="${esc(S.finderFilter || '')}" />
        <ul class="clean small" data-css="max-height:260px;overflow:auto">${list.slice(0, 400).map((x) => `<li><a href="#" data-act="finderScreen" data-id="${esc(x.id)}">${esc(x.title)}</a> <span class="muted">${x.elements} elements${x.opens ? ` · opens ${x.opens} screen(s)` : ''}${x.native ? ' · native' : ''}</span></li>`).join('')}</ul></details>
      ${SC ? `<div class="card"><h3>${esc(SC.title)}</h3><p class="muted small"><code>${esc(SC.file)}</code>${SC.opens.length ? ` · opens: ${SC.opens.map(esc).join(', ')}` : ''}</p>
        <table class="small"><thead><tr><th>Element</th><th>Text</th><th>Accessibility name / id</th><th>Opens</th></tr></thead><tbody>${SC.elements.map((e) => `<tr><td>${esc(e.type)}${e.inPopup ? ' <span class="muted">(pop-up)</span>' : ''}</td><td>${esc(e.text || e.hint)}${Object.keys(e.texts).length ? `<br><span class="muted">${Object.entries(e.texts).map(([l, t]) => `${esc(l)}: ${esc(t)}`).join('; ')}</span>` : ''}</td><td>${esc(e.contentDesc)}${e.resourceId ? `<br><code title="${esc(e.resourceId)}">${esc(sid(e.resourceId))}</code>` : ''}</td><td>${esc(e.opens.join(', '))}</td></tr>`).join('')}</tbody></table></div>` : ''}
      </div>`;
  }
  pages.locatorforge = () => {
    const c = S.state.client;
    if (!c) return `<h1>LocatorForge</h1><div class="help">Add a client first.</div><button class="btn" data-go="clients">Add a client</button>`;
    const url = (c.locatorForge && c.locatorForge.url) || S.state.defaults.locatorForgeUrl; const r = S.lf;
    return `<h1>LocatorForge</h1>
      <p class="lead">LocatorForge is your team's existing service that reads an app build (APK for Android, IPA for iPhone) and lists every screen element with its locator. The agent will use it as a starting list, then confirm each element on a real screen.</p>
      <div class="card"><label class="field"><span>LocatorForge address for ${esc(c.name)}</span><input type="text" id="lfUrl" value="${esc(url)}" /><small>Ask your team for the address (for example <code>http://&lt;server&gt;:8000</code>). It is usually only reachable on the office network or VPN.</small></label>
        <div class="row"><button class="btn" data-act="checkLf" ${S.busy ? 'disabled' : ''}>Check and save</button></div></div>
      ${r ? `<div class="card"><span class="badge ${r.ok ? 'ok' : 'bad'}">${r.ok ? 'Connected' : 'Problem'}</span> ${esc(r.message)}
        ${r.endpoints ? `<details><summary>Functions found (${r.endpoints.length})</summary><ul class="clean small">${r.endpoints.map((e) => `<li><code>${esc(e)}</code></li>`).join('')}</ul></details>` : ''}</div>` : ''}
      ${finderCard()}
      <h2>Or send the build to LocatorForge</h2>
      <div class="card">
        <label class="field"><span>What kind of app is it?</span><select id="lfMode">
          <option value="native" ${S.lfMode !== 'sdui' ? 'selected' : ''}>Normal app (screens built in Android/iOS) — "Native"</option>
          <option value="sdui" ${S.lfMode === 'sdui' ? 'selected' : ''}>Screens sent by the server as JSON — "SDUI"</option></select>
          <small>Not sure? Choose Native. SDUI apps get their screens from a server configuration bundled in the build.</small></label>
        <div class="help small">The build file is sent to LocatorForge at the address above. LocatorForge has no login, so anyone on the network could see uploaded builds — only send builds you are allowed to share there.</div>
        <button class="btn" data-act="lfUpload" ${S.busy ? 'disabled' : ''}>Choose an app build and send it</button>
        <button class="btn secondary" data-act="lfImportCsv" ${S.busy ? 'disabled' : ''} title="A CSV you already exported from LocatorForge (e.g. all_locators_….csv)">or import a LocatorForge CSV…</button></div>
      ${S.lfRes ? `<div class="card"><b>${esc(S.lfRes.file)}</b>: ${S.lfRes.element_count} elements on ${S.lfRes.screen_count} screens (${esc(S.lfRes.app_type)}).
        ${S.lfRes.adjusted ? `<p class="small"><span class="badge warn">${S.lfRes.adjusted} XPath(s) adjusted</span> LocatorForge wrote short class names (e.g. <code>//TextView[...]</code>) that never match on Android with Appium; they were changed to <code>//*[...]</code>.</p>` : ''}
        <p class="muted small">LocatorForge reads screen layouts inside the build. Items that the app builds at run time (lists, server data, many settings pages) are not in the build — capture those with the Screen analyzer.</p>
        <details><summary>Screens found (top ${S.lfRes.screens.length})</summary><ul class="clean small">${S.lfRes.screens.map((x) => `<li>${esc(x.name)} — ${x.n}</li>`).join('')}</ul></details>
        <details><summary>Examples</summary><table class="small">${S.lfRes.sample.map((x) => `<tr><td>${esc(x.screen)}</td><td><b>${esc(x.name)}</b></td><td>${esc(x.strategy)}: <code>${esc(x.value)}</code>${x.note ? ` <span class="badge warn">${esc(x.note)}</span>` : ''}</td></tr>`).join('')}</table></details>
        <div class="row" data-css="margin-top:8px"><button class="btn" data-act="lfImport" ${S.busy ? 'disabled' : ''}>Add ${S.lfRes.count} locators to the locator repository</button><span class="muted small">Existing locators are kept; these are marked "From LocatorForge".</span></div></div>` : ''}`;
  };

  // ---------------------------------------------------------------- import (C10–C12)
  const LEVEL = { error: ['bad', 'Fix in your file (later)'], warning: ['warn', 'Check'], info: ['', 'Note'] };
  pages.import = () => {
    const c = S.state.client;
    if (!c) return `<h1>Import test cases</h1><div class="help">Add a client first.</div><button class="btn" data-go="clients">Add a client</button>`;
    const p = S.imp;
    const intro = `<h1>Import test cases</h1><p class="lead">Upload the test-case file your team already uses for <b>${esc(c.name)}</b>. Excel (.xlsx), OpenDocument (.ods) and CSV work. Your file is never changed and your wording is kept exactly — you never need to rewrite test cases.</p>`;
    if (!p) {
      const r = S.impResult;
      return `${intro}<div class="card"><button class="btn" data-act="impPick" ${S.busy ? 'disabled' : ''}>Choose file…</button>
        <p class="muted small">Tip: one row per test case works best, but cases spread over several rows (steps one per row, ID only on the first row) are understood too. Importing the same file again later only updates what changed.</p></div>
        ${r ? `<div class="card"><span class="badge ok">Imported</span> <b>${r.diff.added}</b> new, <b>${r.diff.changed}</b> changed, <b>${r.diff.unchanged}</b> unchanged${r.diff.missing ? `, <b>${r.diff.missing}</b> no longer in the file (kept, marked)` : ''}.
          ${r.frameworkChecked ? `<br>${r.alreadyAutomated} of them already appear in your existing automation project.` : ''}
          <div class="row" data-css="margin-top:8px"><button class="btn" data-go="cases">View test cases</button></div></div>` : ''}`;
    }
    const opts = (sel) => `<option value="">— not used —</option>` + p.fields.map((f) => `<option value="${f.key}" ${sel === f.key ? 'selected' : ''}>${esc(f.label)}</option>`).join('');
    const unmapped = p.mapping.filter((m) => !m.field && String(m.header).trim()).length;
    const blocking = !p.mapping.some((m) => m.field === 'steps') || !p.stats.cases;
    const issuesBy = (lvl) => p.issues.filter((i) => i.level === lvl);
    return `${intro}
      <div class="card"><h3>1. File</h3>
        <p><b>${esc(p.fileName)}</b> <span class="muted small">(${esc(p.format.toUpperCase())}, ${p.totalRows} rows in this sheet)</span></p>
        <div class="grid2">
          ${p.sheets.length > 1 ? `<label class="field"><span>Sheet</span><select id="impSheet">${p.sheets.map((s) => `<option value="${s.index}" ${s.index === p.sheetIndex ? 'selected' : ''}>${esc(s.name)} (${s.rows} rows)</option>`).join('')}</select><small>Your file has several sheets. The one that looks like test cases was picked.</small></label>` : ''}
          <label class="field"><span>Column titles are in row</span><input type="text" id="impHeader" value="${p.headerRow}" data-css="max-width:90px" /><small>Found automatically. Change it only if the column names below look wrong.</small></label>
        </div></div>

      <div class="card"><h3>2. What does each column contain?</h3>
        <p class="muted small">The agent guessed this from your column names. Check the list — if a guess is wrong, pick the right meaning. Columns marked "not used" are still kept with each test case.</p>
        <div class="table-wrap"><table><tr><th>Column in your file</th><th>Example value</th><th>Means</th><th></th></tr>
        ${p.mapping.map((m) => `<tr><td><b>${esc(m.header || `(column ${m.col + 1}, no title)`)}</b></td><td class="small muted">${esc(String(m.sample).slice(0, 70))}${String(m.sample).length > 70 ? '…' : ''}</td>
          <td><select data-map="${m.col}">${opts(m.field)}</select></td>
          <td>${m.field ? (m.byUser ? '<span class="badge">your choice</span>' : m.byAi ? '<span class="badge warn">Copilot guess — check</span>' : m.confidence >= 0.95 ? '<span class="badge ok">sure</span>' : '<span class="badge warn">likely — check</span>') : ''}</td></tr>`).join('')}
        </table></div>
        ${unmapped ? `<button class="btn secondary" data-act="impSuggest" ${S.busy ? 'disabled' : ''}>Ask Copilot to guess the ${unmapped} unused column(s)</button> <span class="muted small">Only the column titles are sent, not your test cases.</span>` : ''}
      </div>

      <div class="card"><h3>3. Check the result</h3>
        <p><b>${p.stats.cases}</b> test cases found — ${p.stats.withSteps} with steps, ${p.stats.withExpected} with an expected result${p.stats.multiRow ? `, ${p.stats.multiRow} spread over several rows (joined)` : ''}.</p>
        <p>This import will add <b>${p.willAdd}</b> new, update <b>${p.willChange}</b> changed and leave <b>${p.willStay}</b> unchanged.</p>
        ${['error', 'warning', 'info'].map((lvl) => issuesBy(lvl).length ? `<details ${lvl !== 'info' ? 'open' : ''}><summary><span class="badge ${LEVEL[lvl][0]}">${LEVEL[lvl][1]}</span> ${issuesBy(lvl).length} item(s)</summary><ul class="clean small">${issuesBy(lvl).map((i) => `<li>${i.row ? `Row ${i.row}: ` : ''}${esc(i.text)}</li>`).join('')}</ul></details>` : '').join('')}
        <h3>First test cases, as the agent understood them</h3>
        ${p.sample.map((s) => `<div class="card"><b>${esc(s.key)}</b>${s.idGenerated ? ' <span class="badge warn">ID made up from row</span>' : ''} <span class="muted small">rows ${s.rows[0]}${s.rows[1] > s.rows[0] ? `–${s.rows[1]}` : ''}</span><div>${esc(s.title)}</div>
          <ol class="small">${s.steps.map((st) => `<li>${esc(st)}</li>`).join('')}</ol>
          <div class="small"><b>Expected:</b> ${s.expected ? esc(s.expected).replace(/\n/g, '<br>') : '<span class="badge warn">missing</span>'}</div></div>`).join('') || '<div class="empty">No test cases found with these column choices.</div>'}
        ${S.impClash ? `<div class="help"><b>${S.impClash.total} test case ID(s) already exist from another file or sheet</b> — teams often start at TC_01 on every sheet. Nothing has been imported yet.
          <ul class="clean small">${S.impClash.clashes.slice(0, 8).map((x) => `<li><code>${esc(x.id)}</code>: now "${esc(x.existingTitle.slice(0, 60))}" from ${esc(x.existingFrom)} — in this file "${esc(x.newTitle.slice(0, 60))}"</li>`).join('')}${S.impClash.total > 8 ? `<li>… and ${S.impClash.total - 8} more</li>` : ''}</ul>
          <div class="row"><button class="btn" data-act="impKeepBoth" ${S.busy ? 'disabled' : ''}>Keep both (recommended)</button><button class="btn secondary" data-act="impReplace" ${S.busy ? 'disabled' : ''}>Replace the existing ones</button></div>
          <p class="muted small">Keep both: the new cases are stored as "${esc(S.impClash.sheet)}::ID"; the ID shown stays as in the file.</p></div>` : ''}
        <div class="row" data-css="margin-top:12px"><button class="btn" data-act="impCommit" ${blocking || S.busy || S.impClash ? 'disabled' : ''}>Import ${p.stats.cases} test cases</button><button class="btn secondary" data-act="impCancel">Cancel</button>
          ${blocking ? '<span class="badge bad">Choose the "Test steps" column first</span>' : ''}</div></div>`;
  };

  // ---------------------------------------------------------------- test cases list
  const STATUS_BADGE = { 'not-automated': '', draft: 'warn', automated: 'ok', 'needs-review': 'bad', 'cannot-automate': '' };
  const SCRIPT_STATE = { ready: ['ok', 'Script ready'], draft: ['warn', 'Draft script'], missing: ['bad', 'Script removed'], existing: ['ok', 'Team test'], none: ['', 'Not generated'] };
  function scriptState(c) { const s = (c.script && c.script.state) || 'none'; return s === 'none' && c.existingAt ? 'existing' : s; }
  // C61/C62: one "Automation" state per test case, always taken from the code (with the person's "can't automate")
  const AUTO = {
    ready: ['ok', 'Ready', 'A test script exists and will run.'],
    draft: ['warn', 'Draft', 'A test script exists but is switched off until its open questions are answered.'],
    team: ['ok', 'Team test', 'Your team already automated this one in the existing project.'],
    none: ['', 'Not generated', 'No script yet. Generate it on Generate scripts.'],
    removed: ['bad', 'Removed', 'A script was generated, but it is no longer in the project.'],
    cannot: ['', "Can't automate", 'Marked as not automatable.'],
  };
  function autoState(c) {
    if (c.status === 'cannot-automate') return 'cannot';
    const s = scriptState(c);
    return s === 'existing' ? 'team' : s === 'missing' ? 'removed' : s;
  }
  function autoCell(c) {
    const st = autoState(c); const [cls, label, tip] = AUTO[st];
    const badge = `<span class="badge ${cls}" title="${esc(tip)}">${label}</span>`;
    if (st === 'ready' || st === 'draft') {
      return `${badge} <button class="btn link script-link" data-act="openScript" data-key="${esc(c.key)}" title="Open ${esc(c.script.rel)} at line ${c.script.line}">${esc(c.script.cls)}.${esc(c.script.method)} ↗</button>`;
    }
    if (st === 'team') return `${badge} <button class="btn link" data-act="openScript" data-which="existing" data-key="${esc(c.key)}" title="Open ${esc(c.existingAt.file)} at line ${c.existingAt.line}">open ↗</button>`;
    return badge;
  }
  function filteredCases() {
    const d = S.cases; const f = S.cf || {};
    const q = (f.q || '').toLowerCase();
    const tab = f.auto || '';
    return d.cases.filter((c) => (!q || `${c.id} ${c.title} ${c.module} ${c.subModule}`.toLowerCase().includes(q))
      && (!f.cat || (c.categories || []).includes(f.cat))
      && (!f.module || c.module === f.module) && (!f.suite || c.suites.includes(f.suite)) && (!f.priority || c.priority === f.priority)
      && (!tab || (tab === 'none' ? ['none', 'removed'].includes(autoState(c)) : autoState(c) === tab)));
  }
  /** 0.10.5: test data for every test case of this client (a case's own test data wins). */
  function testDataCard() {
    if (S.td === undefined) { S.td = null; call('testDataGet').then((r) => { S.td = r; S.tdRows = Object.entries(r.values).map(([key, value]) => ({ key, value })); render(); }).catch(() => { S.td = { values: {} }; S.tdRows = []; }); }
    const rows = S.tdRows || []; const open = S.tdOpen || !rows.length;
    const row = (r, i) => `<tr><td><input type="text" data-td="key" data-i="${i}" value="${esc(r.key)}" placeholder="e.g. amount" aria-label="Name"></td><td><input type="text" data-td="value" data-i="${i}" value="${esc(r.value)}" placeholder="e.g. 100  or  env:ACME_QA_PIN" aria-label="Value"></td><td><button class="btn link" data-act="tdDel" data-i="${i}" title="Remove this row">remove</button></td></tr>`;
    return `<details class="card" ${open ? 'open' : ''}><summary><b>Test data for all test cases</b> <span class="muted small">— ${rows.length} value(s)</span></summary>
      <p class="muted small">Values the generated scripts use when a step types something (amount, mobile number of the receiver, account number…). A test case's own test data column wins; an empty or "TBD" value there uses this table. The name is matched to the field (for example <code>amount</code> for "Enter the amount"). PINs, passwords and one-time codes are never stored: give <code>env:NAME</code> (the value is read from that environment variable on the computer that runs the tests). After a change, generate the scripts again.</p>
      <table class="small"><tr><th>Name</th><th>Value</th><th></th></tr>${rows.map(row).join('')}</table>
      <div class="row"><button class="btn secondary" data-act="tdAdd">Add a value</button><button class="btn" data-act="tdSave" ${S.busy ? 'disabled' : ''}>Save test data</button>${S.td && S.td.updatedAt ? `<span class="muted small">saved ${esc(new Date(S.td.updatedAt).toLocaleString())}</span>` : ''}</div></details>`;
  }

  /** 0.10.26: every value in the project's test data file(s), edited in one place. */
  function dataFileCard() {
    if (S.df === undefined) { S.df = null; call('dataFilesGet', {}).then((r) => { S.df = { ...r, edits: {}, del: new Set(), add: [] }; render(); }).catch(() => { S.df = { files: [], entries: [], edits: {}, del: new Set(), add: [] }; render(); }); }
    const D = S.df; if (!D) return '';
    if (D.noProject || !D.files.length) return `<details class="card"><summary><b>Test data file</b> <span class="muted small">— ${D.noProject ? 'no automation project yet' : 'no testdata.properties in the project yet'}</span></summary><p class="muted small">It is created when scripts are generated.</p></details>`;
    const q = (S.dfQ || '').toLowerCase();
    const list = D.entries.filter((e) => !q || e.key.toLowerCase().includes(q) || (!e.secret && String(e.value).toLowerCase().includes(q)));
    const empty = D.entries.filter((e) => !String(D.edits[e.key] !== undefined ? D.edits[e.key] : e.value).trim()).length;
    const pending = Object.keys(D.edits).filter((k) => { const e = D.entries.find((x) => x.key === k); return e && e.value !== D.edits[k]; }).length + D.del.size + D.add.filter((r) => r.key.trim()).length;
    const row = (e) => { const v = D.edits[e.key] !== undefined ? D.edits[e.key] : e.value; const gone = D.del.has(e.key);
      return `<tr ${gone ? 'data-css="opacity:.45"' : ''}><td class="small"><code>${esc(e.key)}</code></td>
        <td><input type="${e.secret && !D.show ? 'password' : 'text'}" data-dfk="${esc(e.key)}" value="${esc(v)}" ${gone ? 'disabled' : ''} placeholder="${e.secret ? 'value or env:NAME' : 'empty: fill in'}" aria-label="${esc(e.key)}" data-css="width:100%${String(v).trim() ? '' : ';border-color:var(--vscode-inputValidation-warningBorder)'}"></td>
        <td><button class="btn link" data-act="dfDel" data-key="${esc(e.key)}">${gone ? 'keep' : 'remove'}</button></td></tr>`; };
    const addRow = (r, i) => `<tr><td><input type="text" data-dfa="key" data-i="${i}" value="${esc(r.key)}" placeholder="e.g. TC_05.amount" aria-label="New name"></td><td><input type="text" data-dfa="value" data-i="${i}" value="${esc(r.value)}" aria-label="New value" data-css="width:100%"></td><td><button class="btn link" data-act="dfAddDel" data-i="${i}">remove</button></td></tr>`;
    return `<details class="card" ${S.dfOpen !== false ? 'open' : ''} id="dfCard"><summary><b>Test data file</b> <span class="muted small">— ${esc(D.file)} · ${D.entries.length} value(s)${empty ? ` · <span class="warn-text">${empty} empty</span>` : ''}</span></summary>
      <p class="muted small">Every value the tests read, in one place. Changes are written straight into <code>${esc(D.file)}</code> in ${esc(D.project || 'the project')} (comments and order are kept; the first time, a copy of the original is kept next to it as <code>.agent-backup</code>). No need to generate the scripts again.</p>
      <div class="row">${D.files.length > 1 ? `<select id="dfFile" aria-label="File">${D.files.map((f) => `<option ${f === D.file ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select>` : ''}
        <input type="text" id="dfQ" placeholder="Search, e.g. TC_01 or pin" value="${esc(S.dfQ || '')}" aria-label="Search test data">
        <label class="small"><input type="checkbox" data-act="dfShow" ${D.show ? 'checked' : ''}> show PINs and passwords</label>
        <span class="spacer"></span><button class="btn link" data-act="dfReload" title="Read the file again">reload</button></div>
      <div class="table-wrap" data-css="max-height:360px;overflow:auto"><table class="small"><tr><th data-css="width:38%">Name</th><th>Value</th><th></th></tr>${list.map(row).join('')}${D.add.map(addRow).join('')}</table>
      ${!list.length && q ? '<p class="muted small">Nothing matches.</p>' : ''}</div>
      <div class="row"><button class="btn secondary" data-act="dfAdd">Add a value</button><button class="btn" data-act="dfSave" ${S.busy || !pending ? 'disabled' : ''}>Save ${pending ? `${pending} change(s)` : ''}</button>${pending ? '<button class="btn link" data-act="dfUndo">undo changes</button>' : ''}</div></details>`;
  }

  pages.cases = () => {
    const c = S.state.client;
    if (!c) return `<h1>Test cases</h1><div class="help">Add a client first.</div><button class="btn" data-go="clients">Add a client</button>`;
    const d = S.cases; if (!d) return '<h1>Test cases</h1><div class="empty">Loading…</div>';
    if (!d.cases.length) return `<h1>Test cases</h1><div class="empty">No test cases yet for ${esc(c.name)}.<br><br><button class="btn" data-go="import">Import test cases</button></div>`;
    const f = S.cf || {}; const sel = S.sel || new Set(); const list = filteredCases(); const shown = list.slice(0, 300);
    const uniq = (k) => [...new Set(d.cases.map((x) => x[k]).filter(Boolean))].sort();
    const options = (vals, cur, all) => `<option value="">${all}</option>` + vals.map((v) => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
    const n = { ready: 0, draft: 0, team: 0, none: 0, cannot: 0 };
    for (const x of d.cases) { const s = autoState(x); n[s === 'removed' ? 'none' : s] += 1; }
    const tab = f.auto || '';
    const tabBtn = (k, label, count) => `<button class="tab ${tab === k ? 'active' : ''}" data-act="autoTab" data-state="${k}" aria-pressed="${tab === k}">${label} <span class="count">${count}</span></button>`;
    const more = !!(f.priority || f.suite || S.casesMore);
    const det = S.caseDetail;
    return `<h1>Test cases</h1>
      <p class="lead">${d.cases.length} test cases for <b>${esc(c.name)}</b>. Click a script name to open it in your editor.</p>
      ${dataFileCard()}
      ${testDataCard()}
      <div class="tabs" role="group" aria-label="Show">
        ${tabBtn('', 'All', d.cases.length)}${tabBtn('ready', 'Ready', n.ready)}${tabBtn('draft', 'Draft', n.draft)}${tabBtn('none', 'Not generated', n.none)}${n.team ? tabBtn('team', 'Team tests', n.team) : ''}${n.cannot ? tabBtn('cannot', "Can't automate", n.cannot) : ''}
      </div>
      ${d.categories && d.categories.length ? `<div class="small muted">Category — one click shows only those test cases and selects them:</div>${categoryChips(d.categories, f.cat || '', 'catPick')}` : ''}
      <div class="row filters">
        <input type="text" id="cfQ" placeholder="Search ID, name or module" value="${esc(f.q || '')}" aria-label="Search" />
        <select id="cfModule" aria-label="Module">${options(uniq('module'), f.module, 'All modules')}</select>
        ${more ? `<select id="cfPriority" aria-label="Priority">${options(uniq('priority'), f.priority, 'All priorities')}</select>
          <select id="cfSuite" aria-label="Suite">${options(d.suites.map((s) => s.name), f.suite, 'All suites')}</select>` : '<button class="btn link" data-act="casesMore">More filters</button>'}
        ${f.q || f.module || f.priority || f.suite || f.cat || tab ? '<button class="btn link" data-act="cfClear">Clear</button>' : ''}
        <span class="spacer"></span>
        <button class="btn secondary" data-act="statusReport" ${S.busy ? 'disabled' : ''} title="Writes a summary file of all test cases and their automation state into the project">Status report</button>
      </div>
      ${sel.size ? `<div class="card bulk"><div class="row"><b>${sel.size} selected</b>
        <select id="bulkStatus" aria-label="Mark selected as"><option value="">Mark as…</option>${Object.entries(d.statuses).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
        <input type="text" id="suiteName" placeholder="Suite name, e.g. Smoke" list="suiteList" aria-label="Suite name" /><datalist id="suiteList">${d.suites.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist>
        <button class="btn secondary" data-act="suiteAdd">Add to suite</button>
        ${f.suite ? `<button class="btn secondary" data-act="suiteRemove">Remove from "${esc(f.suite)}"</button><button class="btn link" data-act="suiteDelete">Delete suite "${esc(f.suite)}"</button>` : ''}
        <button class="btn secondary" data-act="bulkDataOpen" title="Give the selected test cases the same mobile number, PIN or amount">Set mobile / PIN / amount</button>
        <button class="btn link" data-act="selNone">Clear selection</button>
        <span class="spacer"></span><button class="btn secondary" data-act="catGenerate" title="Opens Generate scripts with these test cases chosen">Generate scripts (${sel.size})</button>
        ${(() => { const nr = d.cases.filter((x) => sel.has(x.key) && x.script && x.script.state === 'ready').length;
          return `<button class="btn secondary" data-act="catRun" ${nr ? '' : 'disabled'} title="${nr ? 'Opens Run tests with the ready scripts of these test cases chosen' : 'None of the selected test cases has a ready script yet: generate them first'}">Run ready ones (${nr})</button>`; })()}
        <button class="btn" data-act="copilotPrompt" title="Copies a request for GitHub Copilot Chat (Agent mode) that writes these scripts with AI">Generate with AI (Copilot)</button></div>
        ${S.bulkData ? `<div data-css="margin-top:8px"><p class="muted small">Fill in what should change for the ${sel.size} selected test case(s). An empty box leaves that value as it is; tick "remove" to clear it.</p>${dataInputs({}, 'bd')}
          <div class="row"><label class="small"><input type="checkbox" id="bdClear"> remove the values left empty</label><button class="btn" data-act="bulkDataSave" ${S.busy ? 'disabled' : ''}>Save for ${sel.size} test case(s)</button><button class="btn link" data-act="bulkDataClose">cancel</button></div></div>` : ''}</div>` : ''}
      ${S.copilotPrompt ? copilotCard() : ''}
      ${det ? caseDetailCard(det) : ''}
      <div class="card table-wrap"><table class="cases">
        <tr><th><input type="checkbox" data-act="selAll" aria-label="Select all shown" ${shown.length && shown.every((x) => sel.has(x.key)) ? 'checked' : ''}></th><th>ID</th><th>Test case</th><th>Priority</th><th>Automation</th></tr>
        ${shown.map((x) => `<tr><td><input type="checkbox" data-sel="${esc(x.key)}" ${sel.has(x.key) ? 'checked' : ''} aria-label="Select ${esc(x.key)}"></td>
          <td><button class="btn link" data-act="caseOpen" data-key="${esc(x.key)}" title="Show the test case">${esc(x.key)}</button></td>
          <td><div>${esc(x.title.slice(0, 110))}</div><div class="muted small">${esc(x.module)}${x.subModule ? ` › ${esc(x.subModule)}` : ''}${x.suites.length ? ` · ${x.suites.map((s) => esc(s)).join(', ')}` : ''}${!x.hasExpected ? ' · <span class="warn-text">no expected result</span>' : ''}${x.data ? ` · <span title="This test case has its own test data">${[x.data.mobile && 'mobile', x.data.pin && 'PIN', x.data.amount && 'amount'].filter(Boolean).join(', ')}</span>` : ''}${x.edited ? ' · <span title="Changed in the agent; your file is not changed">edited</span>' : ''}${x.missingInSource ? ' · <span class="warn-text" title="It was in an earlier import of this file but not in the latest one. Kept, never deleted.">not in latest file</span>' : ''}</div></td>
          <td class="small">${esc(x.priority)}</td>
          <td class="small">${autoCell(x)}</td></tr>`).join('')}
      </table>${!shown.length ? '<p class="muted">No test cases match. <button class="btn link" data-act="cfClear">Clear filters</button></p>' : ''}${list.length > shown.length ? `<p class="muted small">Showing 300 of ${list.length}. Use search or filters to narrow down.</p>` : ''}</div>
      ${d.imports.length ? `<details><summary>Import history</summary><ul class="clean small">${d.imports.map((i) => `<li>${esc(new Date(i.at).toLocaleString())} — ${esc(i.originalName)} › ${esc(i.sheet)}: ${i.counts.added} new, ${i.counts.changed} changed, ${i.counts.unchanged} unchanged${i.counts.missing ? `, ${i.counts.missing} missing` : ''}</li>`).join('')}</ul></details>` : ''}`;
  };
  // ---------------------------------------------------------------- D65 Reviewer page
  const ORIGIN = { rules: 'Generate scripts', ai: 'GitHub Copilot', doctor: 'Framework Doctor', healing: 'Self-healing added', manual: 'Your corrections' };
  const VERDICT = { pass: ['ok', 'Passed'], warn: ['warn', 'Look at the warnings'], block: ['bad', 'Must be corrected'], unknown: ['', 'Not checked'] };
  const RV_LEVEL = { block: ['bad', 'must fix'], warn: ['warn', 'check'], info: ['', 'note'] };
  function findingRow(f, act) {
    return `<div class="finding ${esc(f.level)} small"><span class="badge ${RV_LEVEL[f.level][0]}">${RV_LEVEL[f.level][1]}</span> <b>${esc(f.rule)}</b>${f.line ? ` <span class="muted">line ${f.line}</span>` : ''}: ${esc(f.text)}${f.fix ? `<br><span class="muted">→ ${esc(f.fix)}</span>` : ''}${act || ''}</div>`;
  }
  async function loadReview() { try { S.rv = Object.assign(S.rv || {}, await call('reviewList')); if (S.rv.openId) S.rv.cur = await call('reviewGet', { id: S.rv.openId }); } catch (e) { toast(e.message, true); } render(); }
  pages.review = () => {
    const c = S.state.client;
    const intro = `<h1>Reviewer</h1><p class="lead">Every change made to <b>${esc(c ? c.name : 'the client')}</b>'s project — by Generate scripts, by GitHub Copilot, by Framework Doctor or by you — is checked here <b>before it is kept</b>. The project is copied first, so each file can be compared, corrected or put back.</p>
      <details class="small"><summary>What the Reviewer checks</summary><ul class="clean">
        <li><b>Framework rules</b>: no fixed sleeps, no test data or secrets in code, one check per assertion, drafts switched off, the test-case marker first.</li>
        <li><b>Invented locators</b>: a locator that was never recorded on a screen and is not in the team's code.</li>
        <li><b>Reuse</b>: a locator another class already declares, a method that copies an existing one, a second class with an existing name.</li>
        <li><b>Negative login tests</b> (wrong PIN / wrong number) that log in with the right PIN when the app is already logged in — they can never show the error they check. "Correct it for me" shows the exact change first.</li>
        <li><b>Team code removed</b> outside the agent's marked block, and tests that do not name their test case.</li></ul></details>`;
    if (!c) return `${intro}<div class="help">Add a client first.</div>`;
    if (!c.framework) return `${intro}<div class="help">This client has no automation project yet. <button class="btn link" data-go="framework">Set it up</button></div>`;
    const R = S.rv; if (!R) return `${intro}<div class="empty">Loading…</div>`;
    const cur = R.cur;
    const list = (R.sessions || []).map((s) => `<tr><td><button class="btn link" data-act="rvOpen" data-id="${esc(s.id)}">${esc(s.label || ORIGIN[s.origin] || s.origin)}</button><div class="muted small">${esc(ORIGIN[s.origin] || s.origin)} · ${esc(new Date(s.createdAt).toLocaleString())}</div></td>
      <td>${s.status === 'open' ? '<span class="badge warn">waiting for review</span>' : `<span class="badge ${s.status === 'merged' ? 'ok' : ''}">${s.status === 'merged' ? 'kept' : 'undone'}</span>`}</td>
      <td class="small">${s.summary ? `${s.summary.files} file(s) · <span class="badge ${VERDICT[s.summary.verdict][0]}">${VERDICT[s.summary.verdict][1]}</span>` : ''}</td></tr>`).join('');
    const sessions = `<div class="card"><h3>Pieces of work</h3>${list ? `<div class="table-wrap"><table>${list}</table></div>` : '<p class="muted small">Nothing yet. A review appears here as soon as scripts are generated, Copilot writes code, or a fix is applied.</p>'}
      <div class="row"><button class="btn link" data-act="rvReload">refresh</button><button class="btn link" data-act="rvAgent" title="Adds MobileAgentReviewer.agent.md to .github/agents so you can pick 'MobileAgentReviewer' in Copilot Chat">Add the Reviewer to GitHub Copilot Chat</button></div></div>`;
    const auditCard = `<div class="card"><h3>Review the existing framework</h3><p class="small">Checks <b>all</b> of the project's current code with the same rules — including code written before the agent. Nothing changes: press <b>Correct</b> next to a finding to open the file; your corrections are collected in a review ("Your corrections") so every one can be compared and undone. Repeated locators can be moved for you, safely, by <button class="btn link" data-go="fdoctor">Framework Doctor</button>.</p>
      <button class="btn secondary" data-act="rvAudit" ${S.busy ? 'disabled' : ''}>Review the whole project</button>
      ${R.audit ? `<p class="small"><span class="badge ${VERDICT[R.audit.verdict][0]}">${VERDICT[R.audit.verdict][1]}</span> ${R.audit.total} finding(s) in ${R.audit.stats.files} files${R.audit.total > R.audit.findings.length ? ` (first ${R.audit.findings.length} shown)` : ''}.</p>
        ${R.audit.byRule ? `<details open><summary class="small">By kind</summary><table class="small">${Object.entries(R.audit.byRule).map(([k, v]) => `<tr><td><span class="badge ${RV_LEVEL[v.level][0]}">${RV_LEVEL[v.level][1]}</span></td><td>${esc(k)}</td><td><b>${v.count}</b></td></tr>`).join('')}</table></details>
        <p class="muted small">Start with "must fix". You don't have to fix everything at once: each correction is a small change you can undo.</p>` : ''}
        <div data-css="max-height:420px;overflow:auto">${R.audit.findings.map((f) => `<div><code class="small">${esc(f.file)}${f.line ? `:${f.line}` : ''}</code>${findingRow(f, ` <button class="btn link" data-act="rvFix" data-file="${esc(f.file)}" data-line="${f.line || 1}">Correct</button>${f.autofix ? ` <button class="btn link" data-act="rvAutoFix" data-file="${esc(f.file)}" data-line="${f.line || 1}" title="Shows the exact change first; it is collected in Your corrections and can be undone">Correct it for me</button>` : ''}`)}</div>`).join('')}</div>` : ''}</div>`;
    if (!cur) return `${intro}${sessions}${auditCard}`;
    const s = cur.session; const open = s.status === 'open';
    const files = cur.files.map((f) => `<div class="card"><div class="row" data-css="justify-content:space-between"><span><code>${esc(f.path)}</code> <span class="badge">${esc(f.status === 'added' ? 'new file' : f.status === 'deleted' ? 'deleted' : 'changed')}</span> <span class="muted small">+${f.plus} −${f.minus}</span>
        ${f.findings.some((x) => x.level === 'block') ? '<span class="badge bad">must fix</span>' : f.findings.some((x) => x.level === 'warn') ? '<span class="badge warn">check</span>' : '<span class="badge ok">ok</span>'} ${f.decision ? `<span class="badge ${f.decision === 'accepted' ? 'ok' : ''}">${esc(f.decision)}</span>` : ''}</span>
        <span>${f.status !== 'deleted' ? `<button class="btn link" data-act="rvDiff" data-path="${esc(f.path)}">Compare / edit</button>` : ''}
        ${open && /\.java$/.test(f.path) && f.status !== 'deleted' ? `<button class="btn link" data-act="rvAsk" data-path="${esc(f.path)}">Ask Copilot</button>` : ''}
        ${open ? `<button class="btn link" data-act="rvAccept" data-path="${esc(f.path)}">Accept</button><button class="btn link" data-act="rvUndo" data-path="${esc(f.path)}">Undo this file</button>` : ''}</span></div>
        ${f.findings.map((x) => findingRow(x, open && x.autofix ? ` <button class="btn link" data-act="rvAutoFix" data-file="${esc(x.file)}" data-line="${x.line || 1}">Correct it for me</button>` : '')).join('')}
        ${(R.ai || {})[f.path] ? `<div class="small"><b>Copilot (${esc(R.ai[f.path].model)}):</b> ${R.ai[f.path].findings.length ? R.ai[f.path].findings.map((x) => `<div class="finding warn">${x.line ? `line ${x.line}: ` : ''}${esc(x.problem)}${x.suggestion ? `<br><span class="muted">→ ${esc(x.suggestion)}</span>` : ''}</div>`).join('') : 'no problems found.'}</div>` : ''}</div>`).join('');
    const sum = cur.summary;
    return `${intro}<div class="card"><div class="row" data-css="justify-content:space-between"><h2 data-css="margin:0">${esc(s.label || ORIGIN[s.origin])}</h2><button class="btn link" data-act="rvClose">back to the list</button></div>
      <p class="small muted">${esc(ORIGIN[s.origin] || s.origin)} · started ${esc(new Date(s.createdAt).toLocaleString())} · ${open ? 'waiting for review' : s.status === 'merged' ? 'kept' : 'undone'}</p>
      <p><span class="badge ${VERDICT[sum.verdict][0]}">${VERDICT[sum.verdict][1]}</span> ${sum.files} changed file(s) · ${sum.block} must-fix · ${sum.warn} to check</p>
      ${!sum.files ? `<div class="help">No file has changed yet.${s.origin === 'ai' ? ' When Copilot Chat has finished writing, press <b>Check again</b>.' : ''}</div>` : ''}
      ${open ? `<div class="row"><button class="btn secondary" data-act="rvRecheck">Check again</button><button class="btn secondary" data-act="rvCompile" ${S.busy ? 'disabled' : ''}>Compile</button><span class="spacer"></span>
        <button class="btn" data-act="rvMerge" ${sum.block || !sum.files ? 'disabled' : ''} title="${sum.block ? 'Correct or undo the files with must-fix problems first' : 'Keep these changes in the project'}">Keep the changes (merge)</button><button class="btn secondary" data-act="rvUndoAll">Undo all</button></div>
        <p class="muted small">Correct a file with <b>Compare / edit</b> (the right side is the real file — save it), then press <b>Check again</b>.</p>` : ''}
      ${R.compile ? `<div class="help">${R.compile.ok ? '✔ The project compiles.' : `✖ The project does not compile:<pre class="small">${esc(R.compile.output)}</pre>`}</div>` : ''}</div>${files}`;
  };
  function reviewLink(id, text) { return id ? `<button class="btn" data-act="rvGo" data-id="${esc(id)}">${esc(text || 'Review the changes before keeping them')}</button>` : ''; }

  // ---------------------------------------------------------------- D63 categories (one click)
  function categoryChips(cats, cur, act) {
    if (!cats || !cats.length) return '';
    return `<div class="chips" role="group" aria-label="Category"><button class="chip ${!cur ? 'active' : ''}" data-act="${act}" data-cat="" aria-pressed="${!cur}">All</button>${cats.map((k) => `<button class="chip ${cur === k.name ? 'active' : ''}" data-act="${act}" data-cat="${esc(k.name)}" aria-pressed="${cur === k.name}" aria-label="${esc(k.name)}: ${k.count} test case(s), ${k.ready} ready" title="${k.ready} of ${k.count} have a ready script">${esc(k.name)}<span class="count">${k.count}</span></button>`).join('')}</div>`;
  }

  // ---------------------------------------------------------------- D67 language check (Screen analyzer)
  function langCard() {
    const L = S.lang || {};
    const rd = L.ready;
    const pr = L.pair;
    return `<div class="card"><h3>Other languages</h3>
      <p class="small">A script written on the English app runs in another language only if its locators do not depend on the words on the screen. <b>Ids</b> stay the same in every language; <b>text</b> locators change with the language.</p>
      <div class="row"><button class="btn secondary" data-act="langReady">Check the known elements</button></div>
      ${rd ? `<p class="small"><span class="badge ok">${rd.totals.safe} work in any language</span> <span class="badge">${rd.totals.likely} probably (accessibility id)</span> <span class="badge warn">${rd.totals.text} depend on the text</span> <span class="badge">${rd.totals.position + rd.totals.none} by position / none</span></p>
        ${rd.totals.text ? `<details><summary class="small">Elements that depend on the text (${rd.totals.text})</summary><table class="small">${rd.rows.filter((r) => r.state === 'text').slice(0, 200).map((r) => `<tr><td><b>${esc(r.name)}</b><br><span class="muted">${esc(r.screen)}</span></td><td><code>${esc(r.locator.strategy)}: ${esc(String(r.locator.value).slice(0, 80))}</code></td></tr>`).join('')}</table></details>` : ''}` : ''}
      <h4>Compare one screen in two languages</h4>
      <ol class="small"><li>Capture the screen in the language the scripts were written in, then press <b>This is language A</b>.</li><li>Switch the app (or phone) to the other language, open the same screen, capture again, then press <b>This is language B</b>.</li></ol>
      <div class="row"><input type="text" id="langA" placeholder="Language A, e.g. English" value="${esc(L.a || 'English')}" data-css="max-width:160px"><button class="btn secondary" data-act="langMark" data-slot="a" ${S.cap ? '' : 'disabled'}>This is language A</button>
        <input type="text" id="langB" placeholder="Language B, e.g. Arabic" value="${esc(L.b || '')}" data-css="max-width:160px"><button class="btn secondary" data-act="langMark" data-slot="b" ${S.cap ? '' : 'disabled'}>This is language B</button></div>
      ${L.waiting ? `<p class="muted small">Saved as language ${L.waiting === 'b' ? 'A' : 'B'}. Now capture the same screen in the other language.</p>` : ''}
      ${pr ? `<p class="small">${pr.totals.paired} of ${pr.totals.elements} elements found in both · <b>${pr.totals.bothLanguages}</b> have a locator that works in both · ${pr.totals.translated} texts translated · ${pr.totals.unpaired} not found</p>
        <div class="table-wrap" data-css="max-height:320px;overflow:auto"><table class="small"><tr><th>Element (${esc(L.a)})</th><th>${esc(L.b)}</th><th>Advice</th></tr>${pr.pairs.map((p) => `<tr><td>${esc(p.a.label || p.a.kind)}</td><td>${p.b ? esc(p.b.label || '') : '<span class="muted">—</span>'}</td><td>${p.sameLocator ? '<span class="badge ok">both</span> ' : ''}${esc(p.advice)}</td></tr>`).join('')}</table></div>
        ${pr.totals.translated ? `<button class="btn secondary" data-act="langSave">Save the translation table to the project</button>` : ''}` : ''}</div>`;
  }

  // D64: the token limiter, shown on the GitHub Copilot page
  function usageCard(u) {
    const pct = u.tokenLimit ? Math.min(100, Math.round(u.tokens * 100 / u.tokenLimit)) : 0;
    const feats = Object.entries(u.byFeature || {}).sort((a, b) => b[1].tokens - a[1].tokens);
    return `<div class="card small"><b>Copilot use today — token limiter</b>
      <div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${u.tokenLimit}" aria-valuenow="${u.tokens}" aria-label="Tokens used today"><span data-css="width:${pct}%" class="${pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : ''}"></span></div>
      <p>${u.tokens.toLocaleString()} of ${u.tokenLimit.toLocaleString()} tokens used (${u.tokensIn.toLocaleString()} sent, ${u.tokensOut.toLocaleString()} received) · ${u.requests} of ${u.limit} requests${u.cachedAnswers ? ` · ${u.cachedAnswers} answer(s) reused for free` : ''}.</p>
      <p class="muted">A <b>token</b> is about ¾ of a word. Every request is measured <b>before</b> it is sent: one request may send at most ${u.requestTokenLimit.toLocaleString()} tokens, and when today's budget would be passed the request is not sent at all (nothing is lost; it works again tomorrow). Identical text questions are answered from memory for 14 days; screenshots are never kept.</p>
      ${feats.length ? `<table><tr><th>Used for</th><th>Requests</th><th>Tokens</th></tr>${feats.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.requests}</td><td>${v.tokens.toLocaleString()}</td></tr>`).join('')}</table>` : ''}
      <div class="row" data-css="margin-top:6px"><button class="btn link" data-act="aiLimits">Change the limits</button><button class="btn link" data-act="clearAiCache">Forget remembered answers</button></div></div>`;
  }
  // C63: AI-first generation — GitHub Copilot Chat (Agent mode) writes the scripts using the agent's MCP tools
  function copilotRequest(ids) {
    const c = S.state.client;
    return `Using the mobile-automation-agent tools, write the automated test scripts for client "${c.id}", test cases ${ids.join(', ')}.
`
      + 'First call generation_context with these ids. Follow its rules and the team style exactly, and edit the Java files it names '
      + '(existing team classes first; never invent values; keep a test as DRAFT with @Test(enabled = false) when something is missing). '
      + 'Reuse the methods listed in reusableMethods instead of copying steps. '
      + 'Then run mvn -q test-compile in the project folder and fix any compile errors. '
      + `Then call review_changes for "${c.id}" and correct every "block" finding (ask me about the "warn" ones). `
      + 'Finally list, per test case, the class and method you wrote and anything still open.';
  }
  function copilotCard() {
    const p = S.copilotPrompt;
    return `<div class="card copilot"><div class="row" data-css="justify-content:space-between"><b>Generate with AI — paste this into GitHub Copilot Chat</b><button class="btn link" data-act="copilotClose">close</button></div>
      <ol class="small" data-css="margin:6px 0 8px 18px;padding:0"><li>Open <b>GitHub Copilot Chat</b> in your editor and switch it to <b>Agent</b> mode.</li>
      <li>Paste (Ctrl+V) and send. ${p.copied ? 'The request is already copied.' : 'Copy the text below first.'}</li>
      <li>Copilot reads the test cases, locators and your team's style from the agent and writes the scripts in your project.</li>
      <li>When Copilot has finished, check its work in the <b>Reviewer</b> before keeping it: ${p.reviewId ? reviewLink(p.reviewId, 'Review what Copilot changed') : '<button class="btn link" data-go="review">open the Reviewer</button>'}</li></ol>
      <textarea class="prompt" readonly rows="5" aria-label="Request for Copilot">${esc(p.text)}</textarea>
      <div class="row"><button class="btn secondary" data-act="copilotCopy">Copy again</button></div></div>`;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* not allowed here */ }
    try { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; } catch (e) { return false; }
  }
  function caseScriptLine(c) {
    const s = c.script || { state: 'none' };
    if (s.state === 'ready' || s.state === 'draft') {
      return `<div class="row" data-css="margin:6px 0 10px"><span class="badge ${SCRIPT_STATE[s.state][0]}">${SCRIPT_STATE[s.state][1]}</span>
        <code>${esc(s.rel)}:${s.line}</code><button class="btn" data-act="openScript" data-key="${esc(c.key)}">Open script</button>
        ${s.state === 'draft' ? `<button class="btn secondary" data-act="copilotPrompt" data-key="${esc(c.id)}" title="Ask Copilot to resolve the open points of this draft">Fix with AI (Copilot)</button>` : ''}</div>`;
    }
    if (s.state === 'missing') return `<p class="small"><span class="badge bad">Script removed</span> It was generated as <code>${esc(String(s.testClass || '').split('.').pop())}.${esc(s.method || '')}</code>, but that method is no longer in the project. <button class="btn link" data-go="generator">Generate it again</button></p>`;
    return `<p class="small"><span class="badge">Not generated</span> <button class="btn" data-act="copilotPrompt" data-key="${esc(c.id)}">Generate with AI (Copilot)</button> <button class="btn link" data-go="generator">or generate with rules</button></p>`;
  }
  function caseDetailCard(c) {
    const fields = Object.entries(c.fields).map(([k, v]) => `<tr><td data-css="width:24%"><b>${esc(c.labels[k] || k)}</b></td><td data-css="white-space:pre-wrap">${esc(v)}</td></tr>`).join('');
    const extra = Object.entries(c.extra || {}).map(([k, v]) => `<tr><td><b>${esc(k)}</b> <span class="muted small">(not used)</span></td><td data-css="white-space:pre-wrap">${esc(v)}</td></tr>`).join('');
    return `<div class="card"><div class="row" data-css="justify-content:space-between"><h3 data-css="margin:0">${esc(c.key)}</h3><button class="btn link" data-act="caseClose">close</button></div>
      <p class="muted small">${(c.source.rows || [])[0] ? `Exactly as in your file: ${esc(c.source.originalName)} › ${esc(c.source.sheet)} › row ${c.source.rows[0]}${c.source.rows[1] > c.source.rows[0] ? `–${c.source.rows[1]}` : ''}` : `Made in the agent (${esc(c.source.originalName || '')})`}${c.history && c.history.length ? ` · changed ${c.history.length} time(s) since first import` : ''}</p>
      ${caseScriptLine(c)}
      ${c.edited ? `<div class="help small"><b>Edited in the agent</b> on ${esc(new Date(c.edited.at).toLocaleString())}. Re-importing the file keeps your version.${c.edited.fileChanged ? ' <span class="warn-text">The file has a newer version of this test case too</span> — your version is still used.' : ''} <button class="btn link" data-act="caseRevert" data-key="${esc(c.key)}">use the file's version again</button></div>` : ''}
      ${caseDataForm(c)}
      ${S.caseEditing === c.key ? caseEditForm(c) : `<div class="row"><h4 data-css="margin:8px 0">The test case</h4><span class="spacer"></span><button class="btn secondary" data-act="caseEditOpen" data-key="${esc(c.key)}" title="Change the steps, expected result or other fields of this test case">Edit</button></div>
      <table>${fields}${extra}</table>`}
      ${c.existingAutomation ? `<p class="small"><b>Found in your existing automation:</b> ${c.existingAutomation.map((h) => `<code>${esc(h.file)}:${h.line}</code>`).join(' ')} <button class="btn link" data-act="openScript" data-which="existing" data-key="${esc(c.key)}">open ↗</button></p>` : ''}</div>`;
  }
  /** 0.10.26: the test case's own Mobile number / PIN / Amount. */
  function dataInputs(d, prefix) {
    return `<div class="row" data-css="gap:8px;flex-wrap:wrap">
      <label class="small">Mobile number<br><input type="text" id="${prefix}Mobile" inputmode="tel" value="${esc(d.mobile_number || '')}" placeholder="e.g. 222123456" data-css="max-width:170px"></label>
      <label class="small">PIN<br><input type="password" id="${prefix}Pin" value="${esc(d.pin || '')}" placeholder="e.g. 2468" autocomplete="off" data-css="max-width:120px"></label>
      <label class="small">Amount <span class="muted">(only if the test needs one)</span><br><input type="text" id="${prefix}Amount" inputmode="decimal" value="${esc(d.amount || '')}" placeholder="e.g. 100" data-css="max-width:120px"></label>
      <label class="small"><br><input type="checkbox" data-act="pinShow" data-for="${prefix}Pin"> show PIN</label></div>`;
  }
  function caseDataForm(c) {
    const d = c.data || {};
    return `<div class="card"><h4 data-css="margin:0 0 4px">Test data for this test case</h4>
      <p class="muted small">Typed into the fields when the steps say "Enter mobile number", "Enter PIN" or "Enter amount". These win over the sheet's test data column and the test data for all test cases. The values go into the project's test data file, never into the code. After a change, generate the script again.</p>
      ${dataInputs(d, 'cd')}
      <div class="row"><button class="btn" data-act="caseDataSave" data-key="${esc(c.key)}" ${S.busy ? 'disabled' : ''}>Save test data</button>${c.dataUpdatedAt ? `<span class="muted small">saved ${esc(new Date(c.dataUpdatedAt).toLocaleString())}</span>` : ''}</div></div>`;
  }
  function caseEditForm(c) {
    const big = { steps: 8, expected: 4, preconditions: 3, testData: 3, description: 3 };
    const rows = (c.editable || []).map((k) => {
      const dr = S.ceDraft || {}; const v = dr[k] !== undefined ? dr[k] : c.fields[k] || '';
      const input = big[k] ? `<textarea id="ce-${k}" rows="${big[k]}" data-css="width:100%">${esc(v)}</textarea>` : `<input type="text" id="ce-${k}" value="${esc(v)}" data-css="width:100%">`;
      return `<tr><td data-css="width:24%"><b>${esc(c.labels[k] || k)}</b>${k === 'steps' ? '<br><span class="muted small">one step per line</span>' : ''}</td><td>${input}</td></tr>`;
    }).join('');
    return `<div class="card"><h4 data-css="margin:0 0 4px">Edit the test case</h4>
      <p class="muted small">Your file is not changed. The file's version is kept in the history${c.status === 'automated' || c.status === 'draft' ? ', and the script is marked "needs review" so you generate it again' : ''}.</p>
      <table>${rows}</table>
      <div class="row"><button class="btn" data-act="caseEditSave" data-key="${esc(c.key)}" ${S.busy ? 'disabled' : ''}>Save changes</button><button class="btn link" data-act="caseEditCancel">cancel</button></div></div>`;
  }
  const readData = (prefix) => ({ mobile_number: $(`#${prefix}Mobile`).value, pin: $(`#${prefix}Pin`).value, amount: $(`#${prefix}Amount`).value });

  async function loadCases() { if (S.df && !Object.keys(S.df.edits).length && !S.df.del.size && !S.df.add.length) S.df = undefined; try { S.cases = await call('casesList'); } catch (e) { toast(e.message, true); } render(); }

  // ---------------------------------------------------------------- generate scripts (C22–C28)
  const CAT = { explicit: ['ok', 'Clear in the test case'], interpreted: ['warn', 'Interpreted — please check'], 'needs-confirmation': ['bad', 'Needs your answer'] };
  const ACTION_TEXT = { launch: 'Start the app', login: 'Log in', tap: 'Tap', type: 'Type into', clear: 'Clear', scrollTo: 'Scroll to', swipe: 'Swipe', waitFor: 'Wait for', check: 'Set', back: 'Press Back',
    verifyVisible: 'Check shown', verifyScreen: 'Check screen', verifyText: 'Check text', verifyEnabled: 'Check enabled', verifyGone: 'Check gone', verifyOutcome: 'Check (unclear)', note: 'Note', unknown: 'Unclear' };
  pages.generator = () => {
    const c = S.state.client;
    if (!c) return `<h1>Generate scripts</h1><div class="help">Add a client first.</div><button class="btn" data-go="clients">Add a client</button>`;
    const G = S.gen || (S.gen = { sel: new Set() });
    const intro = `<h1>Generate scripts</h1><p class="lead">Pick test cases. The agent reads each one completely, shows how it understood every step and expected result, asks you only what it cannot know (it never invents data, PINs or expected results), then writes Java + Appium tests into <b>${esc(c.name)}</b>'s project and checks they compile.</p>`;
    if (!S.cases) return `${intro}<div class="empty">Loading test cases…</div>`;
    if (!S.cases.cases.length) return `${intro}<div class="empty">No test cases yet. <button class="btn" data-go="import">Import test cases</button></div>`;
    if (S.allEls === undefined) { S.allEls = null; call('genElements').then((r) => { S.allEls = r; render(); }).catch(() => { S.allEls = []; }); }
    const fwNote = !c.framework ? `<div class="help">This client has no automation project yet. <button class="btn link" data-go="framework">Create a standard framework</button> first — the scripts are written into it.</div>` : '';
    const pick = `<div class="card"><h3>1. Choose test cases</h3>
      ${categoryChips(S.cases.categories, G.cat || '', 'genCat')}
      <div class="row"><span class="muted small">${G.cat ? `Showing the ${esc(G.cat)} test cases (all selected).` : 'Showing all test cases.'}</span>
      <button class="btn link" data-act="genSelAll">select all shown</button><button class="btn link" data-act="genSelNone">clear</button></div>
      <div class="table-wrap" data-css="max-height:260px;overflow:auto"><table>${S.cases.cases.filter((x) => !G.cat || (x.categories || []).includes(G.cat)).map((x) => `<tr><td><input type="checkbox" data-gsel="${esc(x.key)}" ${G.sel.has(x.key) ? 'checked' : ''}></td><td><b>${esc(x.key)}</b></td><td class="small">${esc(x.title.slice(0, 80))}</td><td><span class="badge ${STATUS_BADGE[x.status] || ''}">${esc(S.cases.statuses[x.status])}</span></td></tr>`).join('')}</table></div>
      <button class="btn" data-act="genAnalyze" ${G.sel.size && !S.busy ? '' : 'disabled'}>Understand ${G.sel.size} test case(s)</button></div>`;
    if (!G.analyses) return `${intro}${fwNote}${pick}`;
    const open = G.analyses.reduce((n, a) => n + a.questions.length, 0);
    const unmatched = G.analyses.reduce((n, a) => n + Object.values(a.matches).filter((m) => !m.linked && !(m.candidates[0] && m.candidates[0].score >= 0.8)).length, 0);
    const review = `<h2>2. Check how each test case was understood</h2>
      <p class="muted small"><span class="badge ok">Clear in the test case</span> <span class="badge warn">Interpreted — please check</span> <span class="badge bad">Needs your answer</span>. Every screen element a step uses must be linked to a known element (a "locator"); unknown ones can be added by hand now, or captured from a phone later.</p>
      ${open || unmatched ? `<div class="help">${open} question(s) and ${unmatched} unknown element(s) left. You can still generate: those test cases become <b>DRAFT</b> — written and compiled, but switched off until resolved. An answer to a step is reused for the same step in this client's other test cases.</div>` : '<div class="help">Everything is understood. You can generate the scripts.</div>'}
      <details class="small"><summary>How to write steps the agent automates without questions</summary><div class="help small">
        <b>One action per step, with the label the app shows:</b> "Tap Send money", "Enter amount as 500", "Tap Confirm" — not "Send money and confirm".<br>
        <b>Paths are fine:</b> "Settings &gt; Change PIN" becomes two taps.<br>
        <b>Name the element, not "it" / "the button" / "the required option".</b><br>
        <b>Expected results name exact text or elements:</b> <code>"Transaction successful" message is displayed</code>, <code>Home screen is displayed</code> — not "proper message is shown" or "works fine".<br>
        <b>Values:</b> put them in the step ("Enter amount as 500") or in the test case's Mobile number / PIN / Amount fields; PINs as <code>env:NAME</code>.<br>
        <b>Another person or phone</b> ("Admin approves", "Receiver accepts") cannot run inside the same test: make it its own test case.<br>
        Also understood: "Search for X", "Select X from the Y dropdown", "Swipe banners", "Pull to refresh", "Accept T&amp;C", "Logout", "User taps X".</div></details>
      ${clientQuestions(G.analyses)}
      ${G.analyses.map(caseCard).join('')}`;
    const preview = G.preview ? previewCard(G.preview) : '';
    return `${intro}${fwNote}<details ${G.analyses ? '' : 'open'}><summary>Selected: ${G.sel.size} test case(s) — change</summary>${pick}</details>${review}
      ${teamCard()}<div class="card"><h3>3. Generate</h3><div class="row"><button class="btn link" data-act="genReset" ${S.busy ? 'disabled' : ''} title="Removes the scripts the agent generated in the project (not the team's files) so you can generate again from the beginning">start over…</button><button class="btn" data-act="genPreview" ${S.busy ? 'disabled' : ''}>Preview the code</button><button class="btn link" data-act="statusReport" ${S.busy ? 'disabled' : ''}>write the status report</button>
      ${G.preview ? `<button class="btn" data-act="genWrite" ${S.busy || G.preview.lint.some((i) => i.level === 'error') ? 'disabled' : ''}>Write to the project and compile</button>` : ''}</div></div>
      ${preview}${G.result ? resultCard(G.result) : ''}`;
  };
  /** Questions whose answer is shared by every test case of the client (login, secrets): asked once, at the top. */
  function clientQuestions(analyses) {
    const seen = new Map();
    analyses.forEach((a) => a.questions.filter((qq) => qq.scope === 'client').forEach((qq) => { if (!seen.has(qq.qid)) seen.set(qq.qid, { qq, key: a.key, n: 0 }); seen.get(qq.qid).n++; }));
    if (!seen.size) return '';
    return `<div class="card"><h3>Questions for all test cases</h3><p class="muted small">Answer these once — they are reused for every test case of this client.</p>
      ${[...seen.values()].map(({ qq, key, n }) => (qq.kind === 'login'
        ? `<div class="card"><b>${esc(qq.text)}</b> <span class="muted small">(${n} test case(s) need this)</span><div class="row" data-css="margin-top:6px">
          <input type="text" id="lu-${esc(key)}" placeholder="user, e.g. 0612345678" data-css="max-width:220px" value="${esc((S.gen.login || {}).user || '')}">
          <input type="text" id="ls-${esc(key)}" placeholder="env:ACME_QA_PIN" data-css="max-width:220px" value="${esc((S.gen.login || {}).secret || '')}">
          <button class="btn" data-act="genLogin" data-key="${esc(key)}">Save for all test cases</button></div>
          <small class="muted">The PIN/password itself is never stored: set an environment variable (e.g. ACME_QA_PIN) on this computer and type its name here.</small></div>`
        : `<div class="card"><b>${esc(qq.text)}</b> <span class="muted small">(${n} test case(s) need this)</span><div class="row" data-css="margin-top:6px">
          <input type="text" id="ans-${esc(key)}-${esc(qq.qid)}" placeholder="env:VARIABLE_NAME" data-css="max-width:320px">
          <button class="btn secondary" data-act="genAns" data-key="${esc(key)}" data-qid="${esc(qq.qid)}" data-kind="${esc(qq.kind)}">Save for all test cases</button></div></div>`)).join('')}</div>`;
  }
  function caseCard(a) {
    const items = [...a.preconditions.map((x) => ({ ...x, part: 'Before' })), ...a.steps.map((x) => ({ ...x, part: `Step ${x.id}` })), ...a.checks.map((x, i) => ({ ...x, part: `Expected ${i + 1}` }))];
    const sugg = (S.gen.sugg || {})[a.key];
    const q = (qq) => {
      if (qq.kind === 'login') return `<div class="card"><b>Question:</b> ${esc(qq.text)}<div class="row" data-css="margin-top:6px">
        <input type="text" id="lu-${esc(a.key)}" placeholder="user, e.g. 0612345678" data-css="max-width:220px" value="${esc((S.gen.login || {}).user || '')}">
        <input type="text" id="ls-${esc(a.key)}" placeholder="env:ACME_QA_PIN" data-css="max-width:220px" value="${esc((S.gen.login || {}).secret || '')}">
        <button class="btn" data-act="genLogin" data-key="${esc(a.key)}">Save for all test cases</button></div>
        <small class="muted">The PIN/password itself is never stored: set an environment variable (e.g. ACME_QA_PIN) on this computer and type its name here.</small></div>`;
      const s = sugg && sugg.suggestions.find((x) => x.qid === qq.qid);
      return `<div class="card"><b>Question:</b> ${esc(qq.text)}${qq.scope === 'client' ? ' <span class="badge">answer reused for all test cases</span>' : ''}
        <div class="row" data-css="margin-top:6px"><input type="text" id="ans-${esc(a.key)}-${esc(qq.qid)}" placeholder="${qq.kind === 'secret' ? 'env:VARIABLE_NAME' : 'your answer'}" data-css="max-width:420px">
        <button class="btn secondary" data-act="genAns" data-key="${esc(a.key)}" data-qid="${esc(qq.qid)}" data-kind="${esc(qq.kind)}">Save answer</button>
        ${qq.kind === 'value' ? `<button class="btn link" data-act="genAns" data-scope="client" data-key="${esc(a.key)}" data-qid="${esc(qq.qid)}" data-kind="value" title="For values that stay the same everywhere, like a test bank account (BBAN). Every test case of this client that asks for the same field gets it.">Save for all test cases</button>` : ''}</div>
        ${s ? `<div class="help small">Copilot suggests: <b>${esc(s.sentence)}</b> <button class="btn link" data-act="genUseSugg" data-key="${esc(a.key)}" data-qid="${esc(qq.qid)}" data-sentence="${esc(s.sentence)}">Use this</button></div>` : ''}</div>`;
    };
    const unknownSteps = a.steps.some((x) => x.action === 'unknown' || x.action === 'verifyOutcome') || a.checks.some((x) => x.action === 'verifyOutcome');
    return `<div class="card"><div class="row" data-css="justify-content:space-between"><h3 data-css="margin:0">${esc(a.id)} — ${esc(a.title.slice(0, 90))}</h3>
      <span>${a.ready ? '<span class="badge ok">ready</span>' : `<span class="badge bad">${a.questions.length} question(s)</span>`}</span></div>
      <div class="table-wrap"><table class="small">${items.map((x) => `<tr><td data-css="width:90px" class="muted">${esc(x.part)}</td><td>${esc(x.text)}</td>
        <td><b>${esc(ACTION_TEXT[x.action] || x.action)}</b>${x.target ? ` "${esc(x.target)}"` : ''}${x.value !== undefined && x.value !== null && x.action !== 'verifyEnabled' ? ` = <code>${esc(x.value)}</code>` : ''}${x.valueFrom && x.valueFrom !== 'confirm' ? ` <span class="muted">(${esc(x.valueFrom)})</span>` : ''}${x.note ? `<br><span class="muted">${esc(x.note)}</span>` : ''}</td>
        <td><span class="badge ${CAT[x.category][0]}">${CAT[x.category][1]}</span></td></tr>`).join('')}</table></div>
      ${Object.keys(a.matches).length ? `<h3>Screen elements used</h3><div class="table-wrap"><table class="small">${Object.entries(a.matches).map(([t, m]) => elementRow(a, t, m)).join('')}</table></div>` : ''}
      ${a.questions.filter((qq) => qq.scope !== 'client').map(q).join('')}
      ${a.questions.some((qq) => qq.scope === 'client') ? '<p class="muted small">Also waiting for the answers in "Questions for all test cases" above.</p>' : ''}
      ${unknownSteps ? `<button class="btn secondary" data-act="genCopilot" data-key="${esc(a.key)}" ${S.busy ? 'disabled' : ''}>Ask Copilot to suggest answers</button> <span class="muted small">Only this test case's text is sent. Suggestions that add values not in the test case are rejected automatically.</span>` : ''}
      ${sugg && sugg.rejected.length ? `<p class="muted small">Copilot suggestions rejected: ${sugg.rejected.map((r) => `${esc(r.sentence)} (${esc(r.reason)})`).join('; ')}</p>` : ''}</div>`;
  }
  /** D56: type part of a name, the matching known elements (any screen) are listed under the box; click one to use it. */
  function elementSearch(key, t) {
    const q = ((S.gsq || {})[`${key}|${t}`] || '');
    const ql = q.trim().toLowerCase();
    const hits = ql.length < 2 ? [] : (S.allEls || []).filter((e) => `${e.name} ${e.screen}`.toLowerCase().includes(ql))
      .sort((x, y) => (y.name.toLowerCase().startsWith(ql) - x.name.toLowerCase().startsWith(ql)) || x.name.localeCompare(y.name)).slice(0, 8);
    const list = ql.length < 2 ? '' : hits.length
      ? `<div class="small">${hits.map((e) => `<div><button class="btn link" data-act="genPickEl" data-key="${esc(key)}" data-target="${esc(t)}" data-el="${esc(e.key)}">${esc(e.name)}</button> <span class="muted">— ${esc(e.screen)}</span></div>`).join('')}</div>`
      : `<div class="muted small">No known element matches "${esc(q)}". Add it by hand below, or capture the screen in the Screen analyzer.</div>`;
    return `<div data-css="margin-top:4px"><input type="search" id="gs-${esc(key)}-${esc(t)}" data-gsearch="${esc(key)}" data-target="${esc(t)}" value="${esc(q)}" placeholder="Not in the list? Type to search all ${(S.allEls || []).length || ''} known elements" aria-label="Search all known elements for &quot;${esc(t)}&quot;" autocomplete="off" data-css="width:100%;max-width:380px">${list}</div>`;
  }
  function elementRow(a, t, m) {
    const best = m.candidates[0];
    const auto = !m.linked && best && best.score >= 0.8;
    const other = (c) => (c.otherScreen ? `<br><span class="badge warn">found on another screen ("${esc(c.screen)}")</span> <span class="muted small">make sure it is really the same element here, or add the right one by hand</span>` : '');
    const status = m.linked ? `<span class="badge ok">confirmed</span> ${esc(m.linked.name)} <span class="muted">(${esc(m.linked.screen)})</span>`
      : auto ? `<span class="badge warn">matched ${Math.round(best.score * 100)}%</span> ${esc(best.name)} <span class="muted">(${esc(best.screen)})</span>${other(best)}`
        : '<span class="badge bad">unknown element</span>';
    const opts = m.candidates.map((c) => `<option value="${esc(c.key)}" ${m.linked && m.linked.key === c.key ? 'selected' : ''}>${esc(c.name)} — ${esc(c.screen)} (${Math.round(c.score * 100)}%)</option>`).join('');
    return `<tr><td data-css="width:160px"><b>"${esc(t)}"</b></td><td>${status}</td>
      <td>${m.candidates.length ? `<select data-glink="${esc(a.key)}" data-target="${esc(t)}"><option value="">— choose element —</option>${opts}</select>` : ''}
      ${auto ? `<button class="btn link" data-act="genConfirm" data-key="${esc(a.key)}" data-target="${esc(t)}" data-el="${esc(best.key)}">confirm</button>` : ''}
      ${elementSearch(a.key, t)}
      <details><summary class="small">add a locator by hand</summary><div class="row">
        <select id="ls-${esc(a.key)}-${esc(t)}"><option value="accessibilityId">accessibility id</option><option value="id">resource id</option><option value="xpath">XPath</option><option value="androidUiAutomator">Android UiAutomator</option><option value="iosPredicate">iOS predicate</option></select>
        <input type="text" id="lv-${esc(a.key)}-${esc(t)}" placeholder="value, e.g. Confirm" data-css="max-width:220px">
        <input type="text" id="lc-${esc(a.key)}-${esc(t)}" placeholder="screen" value="${esc(a.module || 'App')}" data-css="max-width:140px">
        <button class="btn secondary" data-act="genAddLoc" data-key="${esc(a.key)}" data-target="${esc(t)}">Add</button></div></details></td></tr>`;
  }
  /** 0.10.5: which elements still have no locator, per screen, and the ways to get them. */
  function missingLocCard(p) {
    const by = {};
    for (const u of p.unresolved || []) { const k = u.screen || 'App'; (by[k] = by[k] || new Set()).add(u.target); }
    const screens = Object.entries(by);
    if (!screens.length) return '';
    const total = screens.reduce((n, [, v]) => n + v.size, 0);
    return `<div class="card"><h3><span class="badge warn">${total} element(s) without a locator</span></h3>
      <p class="small">The scripts are written, but tests that use these elements stay <b>DRAFT</b> (switched off) until each element has a locator. Get them in one of these ways, then press <b>Preview</b> again — the drafts become ready:</p>
      <ol class="small"><li><b>Capture the screen</b> (best): press <b>Capture this screen</b> below, open the app at that screen and capture — the agent shows which captured element each test needs; <b>Save and link</b> brings you back here with the scripts previewed again.</li>
        <li><b>Record the steps</b>: in the Screen analyzer, choose the test case, press <b>Record</b> and do the test from there — each tap, typed value and Back becomes a step with its locator, and the script is generated. <button class="btn link" data-go="screen">Open the Screen analyzer</button></li>
        <li><b>Import from LocatorForge</b>: upload the app build; every element of every screen is added at once.</li>
        <li><b>Record the app on LambdaTest</b> (Cloud devices → Explore the app): the agent opens the screens itself.</li>
        <li><b>By hand</b>: in "Understand" above, open "add a locator by hand" next to the element.</li></ol>
      <table class="small"><tr><th>Screen</th><th>Elements</th><th></th></tr>${screens.map(([sc, els]) => `<tr><td><b>${esc(sc)}</b></td><td>${[...els].map((e) => `"${esc(e)}"`).join(', ')}</td>
        <td><button class="btn secondary" data-act="capFor" data-sc="${esc(sc)}">Capture this screen</button></td></tr>`).join('')}</table>
      <div class="row"><button class="btn link" data-go="locatorforge">Import from LocatorForge</button><button class="btn link" data-go="cloud">Explore the app on LambdaTest</button><button class="btn link" data-go="locators">Locator repository</button></div></div>`;
  }
  function previewCard(p) {
    const drafts = p.cases.filter((c) => c.draft);
    return `${missingLocCard(p)}<div class="card"><h3>Preview</h3>
      <p>${p.cases.length - drafts.length} test(s) ready to run, ${drafts.length} DRAFT (written but switched off until resolved). ${p.files.length} file(s).</p>
      ${drafts.length ? `<details><summary>Why some are DRAFT</summary><ul class="clean small">${drafts.map((d) => `<li><b>${esc(d.id)}</b>: ${d.reasons.map(esc).join('; ')}</li>`).join('')}</ul></details>` : ''}
      ${p.lint.length ? `<div class="help">${p.lint.map((i) => `<span class="badge ${i.level === 'error' ? 'bad' : 'warn'}">${i.level}</span> ${esc(i.file)}: ${esc(i.text)}`).join('<br>')}</div>` : '<p class="small"><span class="badge ok">rules check passed</span> no Thread.sleep, no test data or secrets in code, one assertion per line, drafts switched off.</p>'}
      ${p.review ? `<div class="small"><b>Reviewer:</b> <span class="badge ${VERDICT[p.review.verdict] ? VERDICT[p.review.verdict][0] : ''}">${esc(VERDICT[p.review.verdict] ? VERDICT[p.review.verdict][1] : p.review.verdict)}</span>${p.review.findings.length ? ` ${p.review.findings.length} point(s) — after writing, everything is listed in the <b>Reviewer</b>, where each file can be compared, corrected or undone before you keep it.` : ' nothing to correct.'}
        ${p.review.findings.length ? `<details><summary class="small">Show the points</summary>${p.review.findings.map((f) => `<div><code class="small">${esc(f.file.split('/').pop())}</code>${findingRow(f)}</div>`).join('')}</details>` : ''}</div>` : ''}
      ${p.styled ? (p.files.some((f) => f.team)
        ? `<p class="small"><span class="badge ok">your framework's style</span> ${p.files.filter((f) => f.team).length} of the team's files get a marked generated block (shown below as they will be); the team's code outside the block is not changed. Every other file is new.</p>`
        : '<p class="small"><span class="badge ok">your framework\'s style</span> New classes only — none of your existing classes are changed.</p>') : ''}
      ${(p.notes || []).length ? `<div class="help small">${p.notes.map(esc).join('<br>')}</div>` : ''}
      ${(p.appends || []).map((a) => `<details><summary class="small">Lines to add to <code>${esc(a.file)}</code> — ${esc(a.label)} (${a.entries.length})</summary><pre class="small" data-css="white-space:pre-wrap">${a.entries.map((x) => esc(x.missing ? `# ${x.key}=   <- needed` : `${x.key}=${x.value}`)).join('\n')}</pre></details>`).join('')}
      ${p.files.map((f) => { const rv = (S.review || {})[f.path]; return `<details><summary class="small"><code>${esc(f.path)}</code>${f.team ? ' <span class="badge ok">team file · generated block inside</span>' : ''}${rv ? ` <span class="badge ${rv.findings.length ? 'warn' : 'ok'}">Copilot: ${rv.findings.length} finding(s)</span>` : ''}</summary>
        ${/Test\.java$/.test(f.path) ? `<div class="row"><button class="btn link" data-act="genCopilotReview" data-path="${esc(f.path)}" ${S.busy ? 'disabled' : ''}>Ask Copilot to review this test class</button><span class="muted small">compares it with its test cases and your framework's rules — suggestions only, nothing is changed</span></div>` : ''}
        ${rv ? reviewList(rv) : ''}
        <pre class="small" data-css="white-space:pre;overflow:auto;max-height:420px">${esc(f.content)}</pre></details>`; }).join('')}</div>`;
  }
  function reviewList(rv) {
    if (rv.invalid) return '<p class="small"><span class="badge warn">Copilot</span> The answer could not be read. Try again.</p>';
    if (!rv.findings.length) return `<p class="small"><span class="badge ok">Copilot (${esc(rv.model || '')})</span> found nothing to change in ${rv.cases} test case(s)${rv.rulesUsed ? ', with your framework rules' : ''}.</p>`;
    return `<div class="help small"><b>Copilot suggests</b> (${esc(rv.model || '')}; check each one — nothing was changed):<ul class="clean">${rv.findings.map((x) => `<li>${x.line ? `<b>line ${x.line}</b> ` : ''}${x.case ? `<code>${esc(x.case)}</code> ` : ''}${esc(x.problem)}${x.suggestion ? `<br><span class="muted">→ ${esc(x.suggestion)}</span>` : ''}</li>`).join('')}</ul>
      <span class="muted">To apply one: answer the case's question on this page or link the right element, then preview again — or change the test case.</span></div>`;
  }
  /** Team integration (D40): generated tests inside the team's classes; registered in a team suite. */
  function teamCard() {
    if (S.team === undefined) { S.team = null; call('teamIntegrationInfo').then((t) => { S.team = t; render(); }).catch(() => {}); return ''; }
    const T = S.team; if (!T || T.generatedProject) return '';
    return `<div class="card"><h3>Team classes and suite</h3>
      <label class="small"><input type="checkbox" id="teamMerge" ${T.merge ? 'checked' : ''}> Put generated tests for modules the team already has <b>into the team's own test class</b> (in a marked block the agent rewrites each time; the team's code outside it is not changed)</label>
      <div class="row"><label class="field" data-css="flex:1"><span>Register the generated tests in this suite</span><select id="teamSuite"><option value="">— do not change the team's suites —</option>${T.suites.map((x) => `<option ${x === T.suiteFile ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <button class="btn secondary" data-act="teamSave" ${S.busy ? 'disabled' : ''}>Save</button></div>
      <p class="muted small">Applied when you press "Write to the project". Backups are kept (<code>.agent-merge-backup</code>); "start over" removes the block and the suite lines again.</p></div>`;
  }
  function resultCard(r) {
    const w = r.written;
    return `<div class="card"><h3>Result</h3>
      ${r.reviewId ? `<div class="help">The project was copied before writing. ${reviewLink(r.reviewId)} <span class="muted small">compare, correct or undo each file, then keep them</span></div>` : ''}
      <p>${w.created.length} created, ${w.updated.length} updated, ${w.unchanged.length} unchanged.${w.keptYours.length ? ` <b>${w.keptYours.length} file(s) you had edited were not overwritten</b> — the new version is next to them as <code>.agent-new</code>.` : ''}</p>
      <p>${r.compile.ran ? (r.compile.ok ? '<span class="badge ok">compiles</span>' : '<span class="badge bad">does not compile</span>') : '<span class="badge warn">not compiled — Maven missing (see Computer setup)</span>'}
      ${r.styled ? (r.appended || []).map((a) => `<br>${esc(a.label)}: ${a.added.length} line(s) added to <code>${esc(a.file)}</code>${a.conflicts.length ? `; <b>${a.conflicts.length} existing value(s) kept</b>` : ''}`).join('') : `Test data: ${r.testData.added.length} value(s) added to <code>testdata.properties</code>${r.testData.conflicts.length ? `; <b>${r.testData.conflicts.length} existing value(s) were kept</b> although the test case now says something else` : ''}.`}</p>
      ${r.styled ? '<p class="muted small">A copy of each properties file as it was before the first change is kept next to it as <code>.agent-backup</code>. New tests are listed in <code>AGENT.Generated.xml</code> next to your suites.</p>' : ''}
      ${w.team ? `<p class="small">${(w.team.merged || []).length ? `<b>Merged into the team's classes:</b> ${w.team.merged.map(esc).join('; ')}<br>` : ''}${w.team.suite ? `<b>Registered in</b> <code>${esc(w.team.suite.file)}</code>: ${w.team.suite.added.map(esc).join('; ') || 'already there'}` : ''}</p>` : ''}
      ${r.compile.ran && !r.compile.ok ? `<pre class="small" data-css="white-space:pre-wrap">${esc(r.compile.output)}</pre>` : ''}
      <ul class="clean small">${r.cases.map((c) => `<li>${esc(c.id)} → <code>${esc(c.testClass.split('.').pop())}.${esc(c.method)}()</code> ${c.draft ? '<span class="badge warn">draft</span>' : `<span class="badge ok">ready</span> ${r.compile.ok !== false ? `<button class="btn link" data-act="genTry" data-test="${esc(c.testClass)}#${esc(c.method)}" ${S.busy ? 'disabled' : ''}>Try it now</button>` : ''}`}</li>`).join('')}</ul>
      ${r.cases.some((c) => !c.draft) && r.compile.ok !== false ? '<p class="muted small"><b>Try it now</b> runs that one test straight away on the device of your last run. If an element is not found, the run page shows what was on the screen instead, to pick as its new locator.</p>' : ''}</div>`;
  }

  // ---------------------------------------------------------------- self-healing review (C33)
  const DECISION = {
    AUTO_RETRY: ['ok', 'Healed automatically', 'The agent was very sure, used the new locator and the test continued. Please confirm.'],
    NEEDS_APPROVAL: ['warn', 'Suggestion — needs you', 'The agent found a likely match but was not sure enough (or it is a sensitive action), so the test failed. Pick the right element to fix it.'],
    STOP: ['bad', 'Not healed', 'Nothing on the screen looked enough like the element. The test failed.'],
    NOT_A_LOCATOR_PROBLEM: ['', 'Not a locator problem', 'The element\'s locator was not the cause, so nothing was healed.'],
    NO_FINGERPRINT: ['', 'Cannot be recognised', 'This element was never captured from a screen, so it cannot be recognised. Capture its screen in the Screen analyzer.'],
  };
  function calibCard(r) {
    const A = r.A_unchanged; const B = r.B_renamed; const C = r.C_removed;
    const safe = !C.autoHealedToAnotherElement.length && !B.autoToAnotherElement.length;
    return `<p class="small"><span class="badge ${safe ? 'ok' : 'bad'}">${safe ? 'safe' : 'NOT safe'}</span> ${r.measured} element(s) measured (${r.skipped} skipped: text used only in checks, or no name and no recorded screen).</p>
      <table class="small"><tr><th>Situation</th><th>Healed automatically</th><th>Asks you</th><th>Stops</th></tr>
      <tr><td>Unchanged</td><td>${esc(A.auto)}</td><td>${A.approvalBecauseSensitive} sensitive (by design)${A.approvalOther.length ? `, ${A.approvalOther.length} other` : ''}</td><td>${A.stop.length}</td></tr>
      <tr><td>Renamed by an update</td><td>${esc(B.auto)}</td><td>${B.approval}</td><td>${B.stop}</td></tr>
      <tr><td>Removed</td><td>${C.autoHealedToAnotherElement.length ? `<b>${C.autoHealedToAnotherElement.length} wrong: ${C.autoHealedToAnotherElement.map(esc).join(', ')}</b>` : '0 (never another element)'}</td><td>${C.approval}</td><td>${C.stop}</td></tr></table>
      <p class="small">${esc(r.advice)}${A.stop.length ? ` Not recognised on an unchanged screen: ${A.stop.map(esc).join(', ')}.` : ''}</p>`;
  }
  pages.healing = () => {
    const c = S.state.client;
    if (!c) return '<h1>Self-healing</h1><div class="help">Add a client first.</div>';
    const intro = `<h1>Self-healing</h1><p class="lead">When a test cannot find an element, the agent first checks <b>why</b> (still loading? a pop-up? the app crashed?). Only when the element's locator really changed does it look for the element again. Every attempt is listed here. Nothing in your locator repository changes until you approve.</p>`;
    const calib = `<div class="card"><h3>Check healing on the recorded screens</h3><p class="small">No phone needed. For every element the tests tap or type into, the agent takes the screen it was recorded on and checks three situations: unchanged (it should heal), renamed by an app update (it may heal or ask you) and removed (it must never pick another element).</p>
      <button class="btn secondary" data-act="healCalibrate" ${S.busy ? 'disabled' : ''}>Check now</button>${S.calib ? calibCard(S.calib) : ''}</div>`;
    const H = S.heal; if (!H) return `${intro}${calib}<div class="empty">Loading…</div>`;
    if (!H.records.length) return `${intro}${calib}<div class="empty">No self-healing events yet. They appear here after tests run (from <code>target/healing</code> in the project).</div>`;
    const pending = H.records.filter((r) => r.status === 'pending' && ['AUTO_RETRY', 'NEEDS_APPROVAL'].includes(r.decision)).length;
    return `${intro}${calib}<div class="card row"><span class="badge ${pending ? 'warn' : 'ok'}">${pending} waiting for you</span> ${H.records.length} event(s) <button class="btn link" data-act="healReload">refresh</button></div>
      ${H.records.map((r) => { const d = DECISION[r.decision] || ['', r.decision, ''];
        const decided = r.status !== 'pending';
        return `<div class="card"><div class="row" data-css="justify-content:space-between"><h3 data-css="margin:0">"${esc(r.element)}"${r.test ? ` <span class="muted small">in ${esc(r.test)}</span>` : ''}</h3>
          <span><span class="badge ${d[0]}">${esc(d[1])}</span> ${decided ? `<span class="badge ${r.status === 'approved' ? 'ok' : ''}">${esc(r.status)}</span>` : ''}</span></div>
          <p class="small muted">${esc(new Date(r.time).toLocaleString())} · ${esc(d[2])}</p>
          <p class="small"><b>Why it failed:</b> ${esc(r.causeExplanation || r.cause || '')}${r.evidence ? ` — ${esc(r.evidence)}` : ''}<br><b>Agent:</b> ${esc(r.explanation || '')}${r.replacement ? `<br><b>Used instead:</b> <code>${esc(r.replacement.strategy)}: ${esc(r.replacement.value)}</code>` : ''}
          <br><b>Locators that failed:</b> <code>${esc(r.failedLocators || '')}</code></p>
          ${r.thenNow ? `<div class="small"><b>Then and now</b> (as recorded ↔ the screen at the failure): ${esc(r.thenNow.summary)}${r.thenNow.rows.length ? `<table class="small"><tr><th></th><th>Recorded</th><th>At the failure</th><th></th></tr>${r.thenNow.rows.map((x) => `<tr><td>${esc(x.what)}</td><td><code>${esc(x.recorded)}</code></td><td>${x.now ? `<code>${esc(x.now)}</code>` : '<span class="muted">not on the screen</span>'}</td><td><span class="badge ${x.state === 'same' ? 'ok' : x.state === 'changed' ? 'warn' : 'bad'}">${esc(x.state)}</span></td></tr>`).join('')}</table>` : ''}</div>` : ''}
          ${(r.candidates || []).length ? `<details ${r.decision === 'NEEDS_APPROVAL' && !decided ? 'open' : ''}><summary class="small">Candidates on the screen (${r.candidates.length})</summary><table class="small">${r.candidates.map((cd, i) => `<tr>
            <td><b>${esc(cd.label || '(no text)')}</b><br><span class="muted">${esc(cd.kind)}</span></td><td><span class="badge ${cd.confidence >= 0.85 ? 'ok' : cd.confidence >= 0.6 ? 'warn' : ''}">${Math.round(cd.confidence * 100)}%</span></td>
            <td class="muted">${Object.entries(cd.evidence || {}).map(([k, v]) => `${esc(k)} ${Math.round(v * 100)}%`).join(' · ')}</td>
            <td>${!decided && (cd.locators || []).some((l) => l.unique) ? `<button class="btn link" data-act="healPick" data-file="${esc(r.file)}" data-i="${i}">this is the right one</button>` : ''}</td></tr>`).join('')}</table></details>` : ''}
          ${r.screenshot ? (S.healShots[r.file] ? `<img src="${S.healShots[r.file]}" alt="Screen at the moment of failure" data-css="max-width:260px;border-radius:8px;border:1px solid var(--line)">` : `<button class="btn link" data-act="healShot" data-file="${esc(r.file)}" data-shot="${esc(r.screenshot)}">show the screen at that moment</button>`) : ''}
          ${!decided && r.decision === 'AUTO_RETRY' ? `<div class="row" data-css="margin-top:8px"><button class="btn" data-act="healApprove" data-file="${esc(r.file)}">Approve — save the new locator</button><button class="btn secondary" data-act="healReject" data-file="${esc(r.file)}">Reject</button></div>` : ''}
          ${!decided && r.decision === 'NEEDS_APPROVAL' ? `<div class="row" data-css="margin-top:8px"><button class="btn secondary" data-act="healReject" data-file="${esc(r.file)}">None of these — reject</button></div>` : ''}</div>`; }).join('')}
      <p class="muted small">After approving, generate the scripts again so the tests use the saved locator directly.</p>`;
  };
  async function loadHeal() { try { S.heal = await call('healingList'); } catch (e) { toast(e.message, true); } render(); }

  // ---------------------------------------------------------------- screen analyzer (C18–C20)
  /** 0.10.17: the captured element that best matches a name the tests use ('' = none good enough). */
  function needGuess(target, els) {
    const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !/^(the|a|an|button|field|icon|tab|link|text|option)$/.test(w));
    const tw = words(target); if (!tw.length) return '';
    let best = ''; let score = 0;
    for (const e of els) {
      const ew = words(e.label); if (!ew.length) continue;
      const common = tw.filter((w) => ew.some((x) => x === w || (w.length > 3 && (x.startsWith(w) || w.startsWith(x))))).length;
      const sc = common / Math.max(tw.length, ew.length);
      if (sc > score) { score = sc; best = String(e.index); }
    }
    return score >= 0.5 ? best : '';
  }
  function needEls() { const AIN = S.capAi || { names: {} }; return (S.cap ? S.cap.elements : []).filter((e) => e.label || AIN.names[e.index]).map((e) => (e.label ? e : { ...e, label: AIN.names[e.index] })); }
  /** What the person picked (or the agent guessed) for each needed element: [{caseKey, target, index}]. */
  function needPicks() {
    const els = needEls(); const out = [];
    for (const it of S.capNeed.items) {
      const v = S.capNeed.pick[it.target] !== undefined ? S.capNeed.pick[it.target] : needGuess(it.target, els);
      if (v !== '' && v !== undefined) out.push({ caseKey: it.caseKey, target: it.target, index: Number(v) });
    }
    return out;
  }
  function needCard() {
    const N = S.capNeed; if (!N || !N.items.length) return '';
    const els = needEls(); const targets = [...new Set(N.items.map((x) => x.target))];
    if (!S.cap) return `<div class="card"><h3>Your tests need ${targets.length} element(s) on "${esc(N.screen)}"</h3><p class="small">${targets.map((t) => `"${esc(t)}"`).join(', ')}. Open the app at that screen (use the controls below if you like), then press <b>Capture</b>.</p><button class="btn link" data-act="capNeedCancel">not now</button></div>`;
    return `<div class="card"><h3>What your tests need on "${esc(N.screen)}"</h3>
      <p class="small">The agent picked the captured element that matches each one — check them and change any that are wrong. <b>Save</b> saves and links them to the tests, then goes back to Generate and previews again.</p>
      <table class="small"><tr><th>The tests need</th><th>Captured element</th></tr>${targets.map((t) => {
        const cur = N.pick[t] !== undefined ? N.pick[t] : needGuess(t, els); const n = N.items.filter((x) => x.target === t).length;
        return `<tr><td><b>"${esc(t)}"</b>${n > 1 ? ` <span class="muted">(${n} tests)</span>` : ''}</td><td><select data-needpick="${esc(t)}" aria-label="Captured element for ${esc(t)}"><option value="">— not on this screen —</option>${els.map((e) => `<option value="${e.index}" ${String(e.index) === String(cur) ? 'selected' : ''}>${esc(e.label)} (${esc(e.kind || '')})</option>`).join('')}</select></td></tr>`; }).join('')}</table>
      <div class="row"><button class="btn" data-act="capSave" ${S.busy ? 'disabled' : ''}>Save and link</button><button class="btn link" data-act="capNeedCancel">not now</button></div></div>`;
  }
  /** 0.10.17: record a test case's steps by using the device from here. */
  function recCard() {
    if (S.rec === undefined) { S.rec = null; call('recordState').then((r) => { S.rec = r; render(); }).catch(() => {}); }
    if (S.recCases === undefined || S.recCases === null) { S.recCases = []; call('recordCases').then((r) => { S.recCases = r; render(); }).catch(() => {}); }
    const R = S.rec;
    if (!R) {
      const cs = S.recCases || [];
      const pre = cs.find((x) => x.status === 'draft') || cs[0];
      const done = cs.filter((x) => x.recorded);
      return `<div class="card"><h3>Record the steps of a test case</h3>
        <p class="small">Choose the test case and press <b>Record</b>: the agent starts the emulator, Appium and the app when needed and shows the app's screen here. Then do the test here: tap elements (in the list or on the screenshot), type, Back, Enter, Scroll. Each action becomes a step and its element is saved and linked. <b>Stop and use</b> makes them the test case's steps and generates its script. A typed value is kept for the test; for a PIN, password or OTP type <code>env:NAME</code> (the value itself is never kept).</p>
        <div class="row"><select id="recCase" aria-label="Test case to record" data-css="max-width:420px">${cs.map((x) => `<option value="${esc(x.key)}" ${pre && x.key === pre.key ? 'selected' : ''}>${esc(x.id)} — ${esc(x.title.slice(0, 70))}${x.recorded ? ' (recorded)' : ''}</option>`).join('')}</select>
        <button class="btn" data-act="recStart" ${S.busy || !cs.length ? 'disabled' : ''}>● Record</button></div>
        <p class="small"><b>Or record a brand-new test</b> — for manual testers: no test case or code needed. Name it, press Record, do the test on the phone here, and press <b>✓ check it is shown</b> next to what should appear. The agent writes the test case, its test data and the script.</p>
        <div class="row"><input type="text" id="recNewTitle" placeholder="e.g. Send money to a saved contact" maxlength="120" data-css="max-width:420px" aria-label="Name of the new test" />
        <button class="btn secondary" data-act="recStartNew" ${S.busy ? 'disabled' : ''}>● Record a new test</button></div>
        ${done.length ? `<details><summary class="small">${done.length} test case(s) use recorded steps</summary><ul class="clean small">${done.map((x) => `<li>${esc(x.id)}: ${x.recorded} step(s) <button class="btn link" data-act="recClear" data-key="${esc(x.key)}">use the sheet's steps again</button></li>`).join('')}</ul></details>` : ''}</div>`;
    }
    return `<div class="card" data-css="border-color:var(--bad, #c33)"><h3><span class="badge bad">● Recording</span> ${esc(R.caseId)} — ${esc(R.title.slice(0, 80))}</h3>
      ${R.steps.length ? `<ol class="small">${R.steps.map((s, i) => `<li>${s.skipped ? `<span class="muted">${esc(s.note)}</span>` : `${esc(s.text)} <span class="muted">on ${esc(s.screen)}</span>${s.kind === 'type' ? (s.valueKept ? ' <span class="badge ok">value kept</span>' : ' <span class="badge warn">value asked as env:NAME</span>') : ''}${s.name && !s.hasLocator && s.kind === 'tap' ? ' <span class="badge warn">no unique locator</span>' : ''}`} <button class="btn link" data-act="recDrop" data-i="${i}" aria-label="Remove step ${i + 1}">remove</button></li>`).join('')}</ol>` : '<p class="small muted">No steps yet: use the device from here.</p>'}
      <div class="row"><button class="btn" data-act="recStop" ${S.busy ? 'disabled' : ''}>■ Stop and use these steps</button><button class="btn secondary" data-act="recDiscard" ${S.busy ? 'disabled' : ''}>Discard</button></div></div>`;
  }
  pages.screen = () => {
    const c = S.state.client;
    if (!c) return `<h1>Screen analyzer</h1><div class="help">Add a client first.</div>`;
    const cap = S.cap;
    const intro = `<h1>Screen analyzer</h1><p class="lead">Open your app at the screen you want — on this computer's emulator or phone, or on a LambdaTest phone with the app you uploaded — then press <b>Capture</b>. The agent reads every element on that screen (it does not tap anything or restart the app), shows how it would find each one, and lets you save them to the locator repository so tests can use them.</p>`;
    const ready = S.doctor ? S.doctor.checks.find((x) => x.key === 'appiumServer').status === 'ok' && S.doctor.devices.some((x) => x.state === 'device') : null;
    if (S.apps === undefined) { S.apps = null; call('screenApps').then((r) => { S.apps = r; render(); }).catch(() => { S.apps = { apps: [], dir: '' }; }); }
    const A = S.apps || { apps: [], dir: '' };
    const appCard = `<details class="card" ${A.apps.length && !cap ? 'open' : ''}><summary><b>The app is not on the device yet?</b> Install an app build (.apk)</summary>
      <p class="muted small">Copy the client's .apk into its apps folder${A.dir ? ` (<code>${esc(A.dir)}</code>)` : ''} to see it here, or choose any .apk file. Installing keeps the app's data if it is already on the device, gives it its permissions and opens it.</p>
      ${A.apps.length ? `<table class="small"><tr><th>Build</th><th>Size</th><th>Copied</th><th></th></tr>${A.apps.map((x, i) => `<tr><td>${esc(x.name)}</td><td>${x.sizeMb} MB</td><td>${esc(new Date(x.at).toLocaleString())}</td><td><button class="btn secondary" data-act="appInstall" data-i="${i}" ${S.busy ? 'disabled' : ''}>Install on the device</button></td></tr>`).join('')}</table>` : '<p class="small">No builds in the apps folder yet.</p>'}
      <div class="row"><button class="btn secondary" data-act="appInstall" ${S.busy ? 'disabled' : ''}>Choose an .apk file and install it</button><button class="btn link" data-act="appsFolder">open the apps folder</button><button class="btn link" data-act="appsRefresh">refresh the list</button></div></details>`;
    // 0.10.5: the device can also be a cloud phone (LambdaTest) with the app uploaded on the Cloud devices page
    if (S.cloudScr === undefined) { S.cloudScr = null; call('screenCloudInfo').then((r) => { S.cloudScr = r; if (r.session) S.scrSrc = 'cloud'; render(); }).catch(() => { S.cloudScr = { configured: false }; }); }
    const CI = S.cloudScr || { configured: false };
    const onCloud = S.scrSrc === 'cloud';
    const cloudWhy = !CI.configured ? 'set up a cloud service on the Cloud devices page first' : !CI.device ? `choose a ${esc(CI.provider)} phone on the Cloud devices page first` : !CI.appId ? `upload the app to ${esc(CI.provider)} on the Cloud devices page first` : '';
    const srcCard = `<div class="card"><h3>Which device?</h3>
      <div class="row"><label><input type="radio" name="scrSrc" value="local" ${onCloud ? '' : 'checked'}> This computer's emulator or phone</label>
      <label><input type="radio" name="scrSrc" value="cloud" ${onCloud ? 'checked' : ''} ${cloudWhy && !CI.session ? 'disabled' : ''}> ${CI.provider ? `${esc(CI.provider)} phone` : 'Cloud phone'}${CI.device ? ` (${esc(CI.device.name)}${CI.device.version ? `, ${CI.device.platform === 'ios' ? 'iOS' : 'Android'} ${esc(CI.device.version)}` : ''})` : ''}</label></div>
      ${cloudWhy && !CI.session ? `<p class="muted small">To use a cloud phone: ${cloudWhy}. <button class="btn link" data-go="cloud">Cloud devices</button></p>` : ''}
      ${onCloud ? `<p class="small">The app id <code>${esc(CI.appId)}</code> is opened on the ${esc(CI.provider)} phone. You move through it from here (click the screenshot, type, Back) — the phone itself can't be touched while the agent uses it. ${CI.session ? `<span class="badge ok">phone open</span> since ${esc(new Date(CI.session.startedAt).toLocaleTimeString())}; it closes by itself after ${CI.session.idleMinutes} minutes without an action.` : 'It uses your cloud minutes while it is open.'}</p>
        <div class="row">${CI.session ? `<button class="btn secondary" data-act="cloudScrStop" ${S.busy ? 'disabled' : ''}>Stop the cloud phone</button>` : `<button class="btn" data-act="cloudScrStart" ${S.busy || cloudWhy ? 'disabled' : ''}>Start the cloud phone</button>`}</div>` : ''}</div>`;
    const head = `${srcCard}${onCloud ? '' : appCard}<div class="card row"><button class="btn" data-act="capture" ${S.busy || (onCloud && !CI.session) ? 'disabled' : ''}>Capture the current screen</button>
      ${!onCloud && ready === false ? '<span class="badge warn">Appium or the device is not ready</span> <button class="btn link" data-go="setup">Computer setup</button>' : ''}
      <span class="muted small">${onCloud ? 'Each capture and action goes through the cloud, so it takes a few seconds.' : 'The first capture on a device takes about a minute (Appium installs its helper app).'}</span></div>
      <div class="card"><h3>Use the device from here</h3>
        <p class="muted small">Move through the app without touching the device: click a point on the screenshot or <b>tap</b> next to an element, type, go back or scroll. ${cap ? 'The screen is captured again after each action.' : 'Capture the screen first to tap elements.'} Buttons that confirm, pay or send ask you first. Typed text is not saved (while recording steps, it is kept for that test — not for PIN, password or OTP fields); type <code>env:NAME</code> to type the value of an environment variable (for example a PIN).</p>
        <div class="row"><input type="text" id="devText" placeholder="text to type into the selected field" aria-label="Text to type on the device" autocomplete="off"><button class="btn secondary" data-act="devType" ${S.busy ? 'disabled' : ''}>Type</button>
          <button class="btn secondary" data-act="devKey" data-k="back" ${S.busy ? 'disabled' : ''}>Back</button><button class="btn secondary" data-act="devKey" data-k="enter" ${S.busy ? 'disabled' : ''}>Enter</button>
          <button class="btn secondary" data-act="devKey" data-k="scrollDown" ${S.busy ? 'disabled' : ''}>Scroll down</button><button class="btn secondary" data-act="devKey" data-k="scrollUp" ${S.busy ? 'disabled' : ''}>Scroll up</button></div></div>
      ${recCard()}${needCard()}`;
    if (!cap) return intro + head + langCard();
    const AIN = S.capAi || { names: {} };
    const els = cap.elements.filter((e) => e.label || AIN.names[e.index]).map((e) => (e.label ? e : { ...e, label: AIN.names[e.index], aiNamed: true }));
    const scr = S.capScreen || '';
    const allowed = !!(c.ai && c.ai.allowScreenshots);
    const aiCard = `<div class="card"><h3>Ask Copilot to name the elements</h3>
      <p class="muted small">Icons and images often have no text, so they have no name. Copilot can suggest names (for example "Back button") and a name for the screen. Locators always come from the real screen — Copilot only suggests names. Suggested names are marked <span class="badge">Copilot</span>; check them before saving.</p>
      <div class="row"><button class="btn secondary" data-act="capAi" data-shot="0" ${S.busy ? 'disabled' : ''}>Ask using the element list only</button>
      <button class="btn secondary" data-act="capAi" data-shot="1" ${S.busy || !allowed ? 'disabled' : ''}>Ask using the screenshot too</button></div>
      ${allowed ? `<p class="small"><span class="badge warn">screenshots allowed</span> for ${esc(c.name)} since ${esc(new Date(c.ai.screenshotConsent ? c.ai.screenshotConsent.at : Date.now()).toLocaleString())}. <button class="btn link" data-act="consentOff">withdraw</button></p>`
        : `<details><summary class="small">Allow sending ${esc(c.name)}'s screenshots to GitHub Copilot</summary><div class="help small">Screenshots of a client's app can contain confidential information. Allow this only if ${esc(c.name)} agreed that screenshots may be sent to GitHub Copilot. The decision is recorded with the date and can be withdrawn at any time.<div class="row" data-css="margin-top:6px"><input type="text" id="consentText" placeholder='type "I agree"' data-css="max-width:160px"><button class="btn secondary" data-act="consentOn">Allow for ${esc(c.name)}</button></div></div></details>`}
      ${S.capAi ? `<p class="small">Copilot (${esc(S.capAi.model || '')}) ${S.capAi.sentScreenshot ? 'saw the screenshot' : 'saw the element list only'}: ${Object.keys(S.capAi.names).length} name(s) suggested${S.capAi.screen ? `, screen "${esc(S.capAi.screen)}"` : ''}.${S.capAi.rejected.length ? ` ${S.capAi.rejected.length} suggestion(s) rejected.` : ''}${S.capAi.note ? ` <span class="muted">${esc(S.capAi.note)}</span>` : ''}</p>` : ''}</div>`;
    return `${intro}${head}
      <div class="card"><b>${esc(cap.device.deviceModel || cap.device.deviceName || '')}</b> · Android ${esc(cap.device.platformVersion || '')} · app <code>${esc(cap.device.currentPackage || '')}</code> ${esc(cap.device.currentActivity || '')}
        ${cap.dialog ? ' · <span class="badge warn">a dialog is open</span>' : ''}${cap.loading ? ' · <span class="badge warn">still loading</span>' : ''}</div>
      ${aiCard}
      <div class="grid2" data-css="grid-template-columns:minmax(220px,340px) 1fr">
        <div class="card"><img src="${cap.screenshot}" alt="Screenshot of the device. Click a point to tap it on the device." title="Click to tap this point on the device" data-act="shotTap" data-css="width:100%;border-radius:8px;border:1px solid var(--line);cursor:crosshair"></div>
        <div class="card">
          <label class="field"><span>Screen name</span><input type="text" id="capScreen" value="${esc(scr)}" placeholder="e.g. Login, Home, Account Top-up"><small>Used to group these elements in the locator repository. Use the name your test cases use.</small></label>
          <div class="row"><button class="btn" data-act="capSave" ${S.busy ? 'disabled' : ''}>Save ticked elements</button><button class="btn link" data-act="capAll">tick all</button><button class="btn link" data-act="capNone">untick all</button></div>
          <div class="table-wrap" data-css="max-height:900px;overflow:auto"><table class="small"><tr><th></th><th>Element</th><th>Best way to find it</th></tr>
          ${els.map((e) => { const best = e.locators[0]; const alt = e.locators.slice(1);
            return `<tr><td><input type="checkbox" data-cap="${e.index}" ${S.capSel.has(e.index) ? 'checked' : ''} aria-label="Save ${esc(e.label)}"></td>
              <td><b>${esc(e.label)}</b>${e.aiNamed ? ' <span class="badge">Copilot</span>' : ''} <button class="btn link" data-act="elTap" data-i="${e.index}" ${S.busy || !e.bounds ? 'disabled' : ''} title="Tap this element on the device">tap</button>${S.rec ? ` <button class="btn link" data-act="elCheck" data-i="${e.index}" ${S.busy ? 'disabled' : ''} title="Add a step that checks this element is shown (nothing is tapped)">✓ check it is shown</button>` : ''}<br><span class="muted">${esc(e.kind)}${e.enabled ? '' : ' · disabled'}${e.nearbyLabel ? ` · next to "${esc(e.nearbyLabel)}"` : ''}</span></td>
              <td>${best ? `<code>${esc(best.java)}</code> ${best.unique ? '<span class="badge ok">unique</span>' : `<span class="badge warn">matches ${best.matches}</span>`}${best.stable ? '' : ' <span class="badge warn">text may change</span>'}` : '<span class="badge bad">no locator</span>'}
              ${alt.length ? `<details><summary>${alt.length} more way(s)</summary>${alt.map((l) => `<div><code>${esc(l.java)}</code> ${l.unique ? '' : `(matches ${l.matches})`}</div>`).join('')}</details>` : ''}</td></tr>`; }).join('')}
          </table></div></div></div>${langCard()}`;
  };

  // ---------------------------------------------------------------- locator repository (C14)
  pages.locators = () => {
    const c = S.state.client;
    if (!c) return `<h1>Locator repository</h1><div class="help">Add a client first.</div>`;
    const L = S.locs; if (!L) return '<h1>Locator repository</h1><div class="empty">Loading…</div>';
    const byScreen = {}; L.elements.forEach((e) => { (byScreen[e.screen] = byScreen[e.screen] || []).push(e); });
    // review 9 Dec: 1,900 elements drawn at once made the page slow — screens fold, a search filters
    const q = String(S.locQ || '').trim().toLowerCase(); const opened = S.locOpen || (S.locOpen = new Set());
    const hit = (e) => !q || [e.name, e.field || '', e.screen, ...e.strategies.map((x) => x.shown || x.value)].some((v) => String(v).toLowerCase().includes(q));
    const LS = Object.keys(byScreen).sort().map((sc) => [sc, byScreen[sc].filter(hit)]).filter((x) => x[1].length).map(([sc, list], i, all) => [sc, list, !!q || all.length === 1 || opened.has(sc)]);
    return `<h1>Locator repository</h1><p class="lead">Every screen element the agent knows for <b>${esc(c.name)}</b>, with the ways to find it (best first) and where each came from. After each test run the order is updated: ways that really worked on the device move up, ways that never matched move down. Nothing is overwritten: new ways are added and every change is kept in the history.</p>
      <details class="card"><summary><b>How the locators are stored and used</b> (LocatorForge, Locator Finder, your framework)</summary><div class="small">
        <p><b>Where they come from.</b> Each way to find an element remembers its source: <b>your framework</b> (read from the page objects of the uploaded project), <b>LocatorForge</b> (the build is uploaded to the LocatorForge server; its export is converted), <b>Locator Finder</b> (the build is read on this computer, nothing uploaded), a <b>live screen</b> (Screen analyzer) or a <b>person</b>. Invalid ones (a CSS selector, an XPath whose brackets do not close) are refused when they are saved.</p>
        <p><b>Where they are stored.</b> One file per client: <code>locators.json</code> in this client's folder of the agent (not in your project). Per element: its name, its screen, the page-object field when your framework already has one, and every way to find it with its source, platform and device results. Nothing is overwritten — a new value is added next to the old one and the change is written in the history.</p>
        <p><b>Which one is used first.</b> 1) ways that always worked on a device, 2) ways that sometimes worked, 3) ways not tried yet, ordered by type (accessibility id, id, UiAutomator, … XPath last); values only read from a build come after values your team or a device gave; 4) ways that never matched go last.</p>
        <p><b>How generated tests use them.</b> Each test-case step is matched with an element by name and screen (you confirm the match on the Generate page). When your framework already declares the element, the test uses <b>your field</b> — nothing is copied. Otherwise the best way is written once into the page object (<code>@AndroidFindBy(id = "buttonCancel")</code> — ids without the app package). Every run records which way really found the element, and the order above is updated from that.</p>
        <p><b>What the Download gives you.</b> One row per way: screen, element, field, rank, platform, type, value, source, how often it worked and did not match.</p></div></details>
      <div class="card row"><button class="btn secondary" data-act="locImport" ${S.busy ? 'disabled' : ''}>Add the locators from the uploaded framework</button><button class="btn secondary" data-act="locExport" data-format="csv" ${S.busy || !L.elements.length ? 'disabled' : ''}>Download (CSV for Excel)</button><button class="btn link" data-act="locExport" data-format="json" ${S.busy || !L.elements.length ? 'disabled' : ''}>JSON</button><span class="muted small">${L.elements.length} element(s)${L.appPackage ? ` · ids are shown without the app package <code>${esc(L.appPackage)}</code>, as your tests write them` : ''}</span></div>
      <div class="row"><input type="search" id="locQ" value="${esc(S.locQ || '')}" placeholder="Find an element, field or locator — type and press Enter" data-css="flex:1" aria-label="Find in the locator repository"> <span class="muted small">${LS.reduce((n, x) => n + x[1].length, 0)} element(s) on ${LS.length} screen(s)${S.locQ ? ' match' : ''} — open a screen to see its elements</span></div>
      ${LS.map(([sc, list, open]) => `<h2><button class="btn link" data-act="locScreen" data-sc="${esc(sc)}" aria-expanded="${open}">${open ? '▾' : '▸'} ${esc(sc)}</button> <span class="muted small">${list.length} element(s)</span></h2>${open ? `<div class="card table-wrap"><table class="small"><tr><th>Element</th><th>Ways to find it</th><th>History</th></tr>
        ${list.slice(0, 300).map((e) => `<tr><td><b>${esc(e.name)}</b>${e.field ? `<br><span class="muted">${esc(e.field)}</span>` : ''}</td>
          <td>${e.strategies.map((s, i) => `<div>${i + 1}. <span class="badge">${esc(s.platform)}</span> ${esc(s.strategy)}: <code${s.shown !== s.value ? ` title="${esc(s.value)}"` : ''}>${esc(s.shown || s.value)}</code> <span class="muted">— ${esc(L.sources[s.source] || s.source)}</span>${s.device ? ` <span class="badge ${s.device.worked ? 'ok' : 'bad'}" title="From test runs: how often this way found the element on a device">on device: ${s.device.worked} worked${s.device.didNotMatch ? `, ${s.device.didNotMatch} did not match` : ''}</span>` : ''} <button class="btn link" data-act="locRemove" data-key="${esc(e.key)}" data-i="${i}">remove</button></div>`).join('') || '<span class="badge bad">none yet</span>'}</td>
          <td><details><summary>${e.history.length}</summary>${e.history.map((h) => `<div>${esc(new Date(h.at).toLocaleString())}: ${esc(h.change)} <code>${esc(h.value)}</code> (${esc(h.source)})</div>`).join('')}</details></td></tr>`).join('')}</table>${list.length > 300 ? `<p class="muted small">Showing 300 of ${list.length}. Type in the search box to narrow it down, or use Download for the full list.</p>` : ''}</div>` : ''}`).join('') || '<div class="empty">No elements yet. Upload your existing framework, or add locators while generating scripts.</div>'}`;
  };
  async function loadLocs() { try { S.locs = await call('locatorsList'); } catch (e) { toast(e.message, true); } render(); }

  // ---------------------------------------------------------------- run tests (C29)
  // ---------------------------------------------------------------- cloud devices (C42)
  async function loadCloud() { try { S.cloud = await call('cloudGet'); } catch (e) { S.cloud = { error: e.message }; } render(); }
  function cloudDraft() {
    const v = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
    const d = S.cloudDraft || (S.cloudDraft = {});
    ['clProv', 'clUser', 'clRegion', 'clBuild', 'clPlat', 'clDev', 'clVer', 'clAppPlat', 'clAppId'].forEach((k) => { const x = v(k); if (x !== undefined) d[k] = x; });
    const r = document.getElementById('clReal'); if (r) d.clReal = r.checked;
    return d;
  }
  pages.cloud = () => {
    const c = S.state.client;
    const intro = `<h1>Cloud devices</h1><p class="lead">Run your tests on real phones in the cloud — <b>LambdaTest</b>, <b>BrowserStack</b> or <b>Sauce Labs</b> — instead of a phone or emulator on this computer. You need an account with one of them; nothing else needs installing (no Appium, no emulator).</p>`;
    if (!c) return `${intro}<div class="help">Add a client first.</div><button class="btn" data-go="clients">Add a client</button>`;
    const K = S.cloud;
    if (!K) return `${intro}<div class="empty">Loading…</div>`;
    if (K.error) return `${intro}<div class="help">${esc(K.error)}</div>`;
    const d = S.cloudDraft || {};
    const prov = d.clProv || K.provider || 'lambdatest';
    const P = K.providers.find((p) => p.id === prov) || K.providers[0];
    const same = K.configured && K.provider === prov;
    const step = (n, done, title) => `<h3><span class="dot ${done ? 'ok' : 'todo'}" data-css="display:inline-flex">${done ? '✓' : n}</span> ${esc(title)}</h3>`;
    const login = `<div class="card">${step(1, same && K.hasKey && !(S.cloudCheck && !S.cloudCheck.ok), 'Connect your account')}
      <label class="field"><span>Cloud service</span><select id="clProv">${K.providers.map((p) => `<option value="${p.id}" ${p.id === prov ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <small>The company whose phones you rent. Your team's existing tests may already use one (many team projects use LambdaTest).</small></label>
      <label class="field"><span>Username</span><input type="text" id="clUser" value="${esc(d.clUser !== undefined ? d.clUser : same ? K.username : '')}" autocomplete="off" /><small>Your ${esc(P.name)} username (not your e-mail password).</small></label>
      <label class="field"><span>Access key</span><input type="password" id="clKey" value="" autocomplete="off" placeholder="${same && K.keySource === 'saved' ? 'saved — leave empty to keep the saved key' : same && K.keySource === 'file' ? 'using the key file — or paste a key to save it securely' : same && K.keySource === 'env' ? `using ${K.keyEnv} from this computer — or paste a key to save it` : 'paste your access key'}" />
        ${same && K.keySource === 'file' ? `<small><span class="badge ok">Key found</span> in the agent's key file <code>${esc(K.keyFile || 'secrets.json')}</code> (outside your projects, readable only by your Windows user) — nothing to type.</small><br>` : same && K.keySource === 'env' ? `<small><span class="badge ok">Key found</span> in the environment variable <code>${esc(K.keyEnv)}</code> on this computer — nothing to type. Saving a key here would take priority.</small><br>` : ''}<small>Where to find it: ${esc(P.keyHelp)} ${S.state.standalone ? 'The key is kept encrypted for your Windows user (Windows data protection) in the agent&#39;s own folder' : 'The key is kept in VS Code&#39;s secure storage (Windows Credential Manager / macOS Keychain)'} — never in your project, never shown again.</small></label>
      ${prov === 'saucelabs' ? `<label class="field"><span>Data center</span><select id="clRegion">${K.regions.map((r) => `<option ${r === (d.clRegion || K.region) ? 'selected' : ''}>${r}</option>`).join('')}</select><small>Shown in the Sauce Labs website's address bar or account menu. Most accounts are us-west-1.</small></label>` : ''}
      <label class="field"><span>Build name (optional)</span><input type="text" id="clBuild" value="${esc(d.clBuild !== undefined ? d.clBuild : same ? K.build : '')}" placeholder="Mobile Automation Agent" maxlength="80" /><small>Runs are grouped under this name on the ${esc(P.name)} website.</small></label>
      <div class="row"><button class="btn" data-act="cloudSave" ${S.busy ? 'disabled' : ''}>Save and check login</button>
        ${K.configured ? '<button class="btn secondary" data-act="cloudCheck">Check login again</button><button class="btn link" data-act="cloudDashboard">open the website</button><button class="btn link" data-act="cloudForget">remove the login</button>' : ''}</div>
      ${S.cloudCheck ? `<div class="help small"><span class="badge ${S.cloudCheck.ok ? 'ok' : 'bad'}">${S.cloudCheck.ok ? 'Connected' : 'Problem'}</span> ${esc(S.cloudCheck.message)}</div>` : ''}</div>`;
    if (!same) return `${intro}${login}<p class="muted small">After saving, you will choose a phone and upload your app.</p>`;
    const dev = K.device || {}; const plat = d.clPlat || dev.platform || 'android';
    const list = (S.cloudDevs && S.cloudDevs.devices || []).filter((x) => x.platform === plat);
    const device = `<div class="card">${step(2, !!dev.name, 'Choose a phone')}
      <div class="row"><label class="field" data-css="flex:0 0 160px"><span>Phone type</span><select id="clPlat"><option value="android" ${plat === 'android' ? 'selected' : ''}>Android</option><option value="ios" ${plat === 'ios' ? 'selected' : ''}>iPhone / iPad</option></select></label>
        <label class="field" data-css="flex:1"><span>Device name</span><input type="text" id="clDev" list="clDevList" value="${esc(d.clDev !== undefined ? d.clDev : dev.name || '')}" placeholder="${plat === 'ios' ? 'e.g. iPhone 15' : 'e.g. Galaxy S23'}" /></label>
        <label class="field" data-css="flex:0 0 140px"><span>OS version</span><input type="text" id="clVer" value="${esc(d.clVer !== undefined ? d.clVer : dev.version || '')}" placeholder="${plat === 'ios' ? 'e.g. 17' : 'e.g. 14'}" /></label></div>
      <datalist id="clDevList">${list.map((x) => `<option value="${esc(x.name)}">${esc(x.version ? `${x.platform} ${x.version}` : '')}</option>`).join('')}</datalist>
      ${prov === 'lambdatest' ? `<label class="row small"><input type="checkbox" id="clReal" ${(d.clReal !== undefined ? d.clReal : dev.real !== false) ? 'checked' : ''}> Real phone (untick to use a LambdaTest emulator, which is cheaper but not available for every app)</label>` : ''}
      <p class="muted small">${esc(P.deviceHelp)} The OS version can be left empty — the service then picks one.</p>
      ${S.cloudDevs && S.cloudDevs.live && list.length ? `<label class="field"><span>Or pick from your account's ${list.length} ${plat === 'ios' ? 'iOS' : 'Android'} devices</span><select id="clDevPick"><option value="">— choose —</option>${list.slice(0, 400).map((x, i) => `<option value="${i}">${esc(x.name)}${x.version ? ` — ${esc(x.version)}` : ''}</option>`).join('')}</select></label>` : ''}
      <div class="row"><button class="btn" data-act="cloudSetDevice" ${S.busy ? 'disabled' : ''}>Use this phone</button>${P.liveDevices ? `<button class="btn secondary" data-act="cloudDevices" ${S.busy ? 'disabled' : ''}>Load the device list</button>` : ''}
        ${dev.name ? `<span class="muted small">Saved: <b>${esc(dev.name)}</b>${dev.version ? ` (${esc(dev.platform)} ${esc(dev.version)})` : ''}${dev.real === false ? ' — emulator' : ''}</span>` : ''}</div></div>`;
    const apps = K.apps || {};
    const appRow = (pl, label) => apps[pl] ? `<li><b>${label}:</b> <code>${esc(apps[pl].appId)}</code> <span class="muted">— ${esc(apps[pl].file)}, ${esc(String(apps[pl].at || '').slice(0, 16).replace('T', ' '))}</span></li>` : `<li class="muted">${label}: not uploaded yet</li>`;
    const app = `<div class="card">${step(3, !!(apps[plat] && apps[plat].appId), 'Send your app to the cloud')}
      <p class="muted small">Cloud phones can't see files on your computer, so the app build (APK for Android, IPA for iPhone) is uploaded to your ${esc(P.name)} account once. Upload again whenever there is a new build. You'll be asked to confirm before anything is sent.</p>
      <ul class="clean small">${appRow('android', 'Android')}${appRow('ios', 'iPhone')}</ul>
      <div class="row"><button class="btn" data-act="cloudUpload" ${S.busy ? 'disabled' : ''}>Choose an app build and upload it</button></div>
      <details><summary class="small">Already uploaded on the website? Use its app id instead</summary>
        <div class="row"><select id="clAppPlat" data-css="max-width:140px"><option value="android">Android</option><option value="ios" ${d.clAppPlat === 'ios' ? 'selected' : ''}>iPhone</option></select>
        <input type="text" id="clAppId" value="${esc(d.clAppId || '')}" placeholder="lt://APP… / bs://… / storage:…" data-css="max-width:340px" /><button class="btn secondary" data-act="cloudSetApp">Use this app id</button></div></details></div>`;
    const ready = K.ready && apps[plat];
    const run = `<div class="card">${step(4, false, 'Run tests on it')}
      ${ready ? `<p class="small">All set. Open <button class="btn link" data-go="execution">Run tests</button> and choose <b>"${esc(P.name)} cloud"</b> under "Where to run". You can watch each run live on the ${esc(P.name)} website.</p>` : '<p class="muted small">Finish the steps above first.</p>'}
      <details><summary class="small">How it works (for your existing framework)</summary><p class="muted small">
        Projects created by this agent are pointed at the cloud automatically. For your own existing framework, the run gets these environment variables, which most frameworks read for their cloud login:
        <code>${esc(P.env.user)}</code>, <code>${esc(P.env.key)}</code>, and <code>MA_CLOUD_URL</code> (the full cloud address including the login). Device and app are chosen by your framework's own settings in that case.
        The access key is hidden as **** in run logs.</p></details></div>`;
    const otp = c.otp || {}; const X = S.explore;
    const explore = `<div class="card">${step(5, !!(X && X.saved), 'Record your app\'s screens (optional)')}
      <p class="muted small">The agent logs in to your app on the cloud phone, opens its screens one by one and records the real elements on each, so test steps like "Tap History" get real locators. It <b>only opens screens and goes back</b>: it never taps anything that confirms, pays, sends, shares, deletes or logs out.</p>
      <label class="field"><span>OTP link (only if your app asks for a one-time code at login)</span><input type="text" id="otpUrl" value="${esc(d.otpUrl !== undefined ? d.otpUrl : otp.url || '')}" placeholder="https://uat.example.com/fetch/otp/{mobile}" />
        <small>Test environments often have a link that returns the last code sent to a test number. Put <code>{mobile}</code> where the phone number goes. The agent reads the code from it, types it in and never shows or saves it.</small></label>
      <details><summary class="small">The code is not in a field called "otp"?</summary><label class="field"><span>Field name in the answer</span><input type="text" id="otpField" value="${esc(d.otpField !== undefined ? d.otpField : otp.field || 'otp')}" data-css="max-width:200px" /><small>For an answer like {"data":{"code":"1234"}} enter data.code</small></label></details>
      <div class="row"><button class="btn secondary" data-act="otpSave" ${S.busy ? 'disabled' : ''}>Save the OTP link</button>${otp.url ? `<button class="btn link" data-act="otpTest" ${S.busy ? 'disabled' : ''}>Test it with the login number</button>` : ''}</div>
      <div class="row"><label class="field" data-css="flex:0 0 220px"><span>How deep</span><select id="exDepth"><option value="1">Main screens only</option><option value="2" selected>Main screens + one level in</option><option value="3">Two levels in (slow)</option><option value="4">Three levels in (very slow)</option></select></label>
        <button class="btn" data-act="cloudExplore" ${S.busy || !ready ? 'disabled' : ''}>Explore the app now</button><button class="btn link" data-act="exploreOpen" ${S.busy ? 'disabled' : ''}>or open an earlier recording</button></div>
      <details><summary class="small">Step by step: capturing screens from the cloud phone (read this first)</summary><ol class="small">
        <li><b>Your test servers must be reachable from this computer</b> (connect the VPN for UAT servers). The cloud phone reaches them through the tunnel, which only reaches what this computer reaches. The Run page checks this before a cloud run.</li>
        <li><b>The login the agent uses:</b> the answer to the login question on Generate scripts, or else the mobile number and PIN in the project's <code>testdata.properties</code> (e.g. <code>TC_01.mobile_number</code> + <code>TC_01.pin</code>). Use a test account that works: each failed login counts towards the app's lock limit, so if a login fails, check the account before trying again.</li>
        <li><b>OTP:</b> only if your app asks for one at login. Then give the OTP link above.</li>
        <li><b>Start small:</b> "Main screens only" first (2–5 minutes), then deeper. Slow test servers are fine: the agent waits while the app shows a loading spinner.</li>
        <li><b>Check the names</b> of the recorded screens, then add them to the locator repository. Unknown elements in test cases then get real locators the next time you generate.</li>
        <li><b>If it stops at login:</b> the screen the app showed is saved (login-failed.xml) and its error message is shown. "Something went wrong" after a long spinner usually means the test server or the account has a problem, not the agent.</li>
        <li><b>One screen only?</b> Open it on the LambdaTest website (App Live), then use Screen analyzer with that screen's XML. Or record a path (below).</li>
      </ol></details>
      <details><summary class="small">Record a path instead (screens deep inside a flow)</summary><p class="muted small">A path file lists the taps to follow after login, e.g. History › first transaction › record. Keep them in the client's <code>flows</code> folder; the format is in the user guide (section 4.2). The agent still never presses confirm, pay or send.</p>
        <div class="row"><button class="btn secondary" data-act="flowRecordFile" ${S.busy || !ready ? 'disabled' : ''}>Record a path file…</button></div></details>
      ${ready ? '<p class="muted small">Takes 5–15 minutes. You can watch it live on the ' + esc(P.name) + ' website and stop it from the notification.</p>' : '<p class="muted small">Finish steps 1–3 first.</p>'}
      ${X && X.screens && X.screens.length ? `<h3>${X.screens.length} screen(s) recorded</h3><p class="muted small">Check the names — they become the screen names in the locator repository (use the names your test cases use, e.g. "History", "Profile Details").</p>
        <div class="grid-shots">${X.screens.map((s) => `<div class="card small">${s.screenshot ? `<img src="${s.screenshot}" alt="" data-css="width:100%;border-radius:6px" />` : ''}
          <label class="field"><span>Screen name</span><input type="text" data-exname="${s.i}" value="${esc((S.exNames && S.exNames[s.i]) || s.name)}" /></label>
          <div class="muted">${esc(s.path.concat(s.name).join(' › '))}<br>${s.ready} element(s) to add</div>
          ${(s.items || []).length ? `<details><summary>Element names</summary><p class="muted">Rename to the words your test cases use (e.g. English for an Arabic app). Clear a name to skip that element (decoration, personal data).</p>${s.items.map((it) => `<label class="field"><span>${esc(it.kind)}</span><input type="text" data-exel="${s.i}" data-exlabel="${esc(it.label)}" value="${esc(((S.exEls || {})[s.i] || {})[it.label] !== undefined ? S.exEls[s.i][it.label] : it.label)}" /></label>`).join('')}</details>` : ''}</div>`).join('')}</div>
        <div class="row"><button class="btn secondary" data-act="exploreNamesFile" ${S.busy ? 'disabled' : ''}>Fill in names from a file</button><button class="btn" data-act="exploreSave" ${S.busy ? 'disabled' : ''}>Add to the locator repository</button>${X.saved ? `<span class="badge ok">${X.saved.added} locator(s) added</span>` : ''}</div>` : ''}</div>`;
    return `${intro}${login}${device}${app}${run}${explore}`;
  };

  async function loadRunPlan() { try { S.runPlan = await call('runPlan'); } catch (e) { S.runPlan = { error: e.message }; } render(); }
  pages.execution = () => {
    const c = S.state.client;
    if (!c) return `<h1>Run tests</h1><div class="help">Add a client first.</div><button class="btn" data-go="clients">Add a client</button>`;
    const P = S.runPlan; const intro = `<h1>Run tests</h1><p class="lead">Run <b>${esc(c.name)}</b>'s automated tests on a phone or emulator and watch them live. Results are kept in <button class="btn link" data-go="reports">Reports & history</button>. Running never changes your project.</p>`;
    if (!P) return `${intro}<div class="empty">Checking the project, devices and Appium…</div>`;
    if (P.error) return `${intro}<div class="help">${esc(P.error)}</div>`;
    if (P.noFramework) return `${intro}<div class="help">This client has no automation project yet. <button class="btn link" data-go="framework">Upload or create one</button>.</div>`;
    const unreviewed = P.openReviews ? `<div class="help">⚠ ${P.openReviews} change(s) to the project have not been reviewed yet. <button class="btn link" data-go="review">Open the Reviewer</button> — check them before you trust a run.</div>` : '';
    const R = S.run || (S.run = { mode: (P.settings && P.settings.mode) || (P.suites.length ? 'suite' : P.automated.length ? 'cases' : 'tests'), sel: new Set((P.settings && P.settings.caseKeys) || []), props: { ...((P.settings && P.settings.props) || {}) }, suite: (P.settings && P.settings.suiteFile) || '', target: (P.settings && P.settings.target) || 'local',
      mods: P.settings && P.settings.modules ? new Set(P.settings.modules) : null, tsel: new Set((P.settings && P.settings.tests) || []) });
    if (!R.tsel) R.tsel = new Set();
    if (S.runSelKeys) { R.mode = 'cases'; const want = new Set(S.runSelKeys); R.sel = new Set(P.automated.filter((x) => want.has(x.key)).map((x) => x.key)); S.runSelKeys = null; }
    const CL = P.cloud || {}; if (R.target === 'cloud' && !CL.configured) R.target = 'local';
    const onCloud = R.target === 'cloud';
    const chip = (ok, yes, no) => `<span class="badge ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'} ${esc(ok ? yes : no)}</span>`;
    const devs = P.devices.filter((d) => d.state === 'device');
    const where = `<div class="card"><h3>Where to run</h3>
      <label class="row small"><input type="radio" name="runTarget" value="local" ${!onCloud ? 'checked' : ''}> This computer — a phone plugged in by USB, or the emulator (needs Appium)</label>
      <label class="row small"><input type="radio" name="runTarget" value="cloud" ${onCloud ? 'checked' : ''} ${CL.configured ? '' : 'disabled'}> ${CL.configured ? `${esc(CL.providerName)} cloud${CL.device ? ` — ${esc(CL.device.name)}${CL.device.version ? ` (${esc(CL.device.platform)} ${esc(CL.device.version)})` : ''}` : ''}` : 'A cloud device service (LambdaTest, BrowserStack, Sauce Labs)'}</label>
      <p class="muted small">${CL.configured ? `<button class="btn link" data-go="cloud">Change the cloud login, phone or app</button>` : `Not set up yet — <button class="btn link" data-go="cloud">connect a cloud device service</button>.`}</p>
      ${onCloud && /lambdatest/i.test(CL.providerName || '') ? tunnelBlock(P.tunnel, R.props['mobile.lambdaTest.tunnel']) : ''}</div>`;
    const cloudApp = CL.device && (CL.apps || {})[CL.device.platform];
    const readyCloud = `<div class="card"><h3>Ready to run?</h3><div class="row">
      ${chip(P.maven, 'Maven', 'Maven missing')} ${chip(CL.hasKey, `${CL.providerName} login saved`, 'no access key saved')} ${chip(!!(CL.device && CL.device.name), CL.device ? `phone: ${CL.device.name}` : '', 'no phone chosen')} ${P.generated ? chip(!!cloudApp, 'app uploaded', 'app not uploaded') : ''}
      <button class="btn link" data-act="runRecheck">check again</button></div>
      ${!CL.ready || (P.generated && !cloudApp) ? `<div class="help small">Finish the setup on <button class="btn link" data-go="cloud">Cloud devices</button>.</div>` : ''}
      ${P.generated ? '' : `<p class="muted small">This is your own framework: it receives the login as environment variables (${esc(CL.provider === 'lambdatest' ? 'LT_USERNAME / LT_ACCESS_KEY' : CL.provider === 'browserstack' ? 'BROWSERSTACK_USERNAME / BROWSERSTACK_ACCESS_KEY' : 'SAUCE_USERNAME / SAUCE_ACCESS_KEY')}, MA_CLOUD_URL). Which phone and app it uses is decided by its own settings — use the settings below if it reads them.</p>`}</div>`;
    const ready = onCloud ? readyCloud : `<div class="card"><h3>Ready to run?</h3><div class="row">
      ${chip(P.maven, 'Maven', 'Maven missing')} ${chip(P.appium, 'Appium is running', 'Appium is not running')} ${chip(devs.length > 0, `${devs.length} device(s): ${devs.map((d) => d.model || d.udid).join(', ')}`, 'no phone or emulator connected')}
      <button class="btn link" data-act="runRecheck">check again</button></div>
      ${!P.appium || !devs.length ? '<p class="small"><b>Run now</b> starts Appium and the emulator by itself when they are not running, and brings the emulator window to the front so you can watch the test.</p>' : ''}${!P.maven || !P.appium || !devs.length ? `<div class="help small">${!P.maven ? 'Maven is needed to run tests. ' : ''}${!P.appium ? 'Appium must be running for local devices — ' : ''}${!devs.length ? 'connect a phone (USB debugging on) or start the emulator — ' : ''}<button class="btn link" data-go="setup">Computer setup</button> can fix this with one click. ${P.generated ? '' : 'If your framework runs on a cloud device service (for example LambdaTest), Appium and a local device are not needed.'}</div>` : ''}</div>`;
    const suites = P.suites.map((x) => `<option value="${esc(x.file)}" ${R.suite === x.file ? 'selected' : ''}>${esc(x.file)} — ${x.classes.some((k) => /\(all tests/.test(k)) ? 'all tests in a package' : `${x.classes.length} test class(es)`}</option>`).join('');
    // D83: what to run — a suite file (all of it, or some of its modules) · single test methods · test cases by ID
    const play = (kind, val, title) => `<button class="btn link" data-act="runOne" data-kind="${kind}" data-val="${esc(val)}" title="${esc(title)}" ${running0 ? 'disabled' : ''}>▷</button>`;
    const running0 = P.running || S.runActive;
    const PT = P.projectTests || []; const nTests = PT.reduce((n, c) => n + c.methods.length, 0);
    const tab = (m, label) => `<button class="btn ${R.mode === m ? '' : 'secondary'}" data-act="runTab" data-mode="${m}">${label}</button>`;
    const curSuite = P.suites.find((x) => x.file === R.suite);
    const modsOn = (m) => !R.mods || R.mods.has(m.name);
    const suitePart = () => `<select id="runSuite"><option value="">— choose a suite file —</option>${suites}</select>
      ${curSuite ? (curSuite.modules.length ? `<p class="small"><b>Modules in this suite</b> <span class="muted">(the &lt;test&gt; blocks of the XML) — untick the ones you do not want, or press ▷ to run just one. The suite's own parameters and listeners are kept.</span></p>
        <div class="row"><button class="btn link" data-act="runModsAll">all modules</button><button class="btn link" data-act="runModsNone">none</button><span class="muted small">${curSuite.modules.filter(modsOn).length} of ${curSuite.modules.length} chosen</span></div>
        <div class="table-wrap" data-css="max-height:280px;overflow:auto"><table class="small">${curSuite.modules.map((m) => `<tr><td><input type="checkbox" data-rmod="${esc(m.name)}" ${modsOn(m) ? 'checked' : ''}></td><td>${play('module', m.name, `Run only the module "${m.name}"`)}</td><td><b>${esc(m.name)}</b>${m.enabled ? '' : ' <span class="badge warn">switched off in the XML</span>'}</td><td class="muted">${esc(m.classes.map((c) => (/\(all tests/.test(c) ? `package ${c.split(' ')[0].replace(/\.\*$/, '')}` : c.split('.').pop())).slice(0, 6).join(', '))}${m.classes.length > 6 ? ` +${m.classes.length - 6} more` : ''}</td></tr>`).join('')}</table></div>`
        : `<p class="muted small">${curSuite.suiteOfSuites ? 'This suite lists other suite files — choose one of those to pick modules.' : esc(curSuite.classes.slice(0, 12).join(', '))}</p>`) : ''}`;
    const q = String(S.runQ || '').toLowerCase().trim();
    const testsPart = () => {
      if (!PT.length) return '<p class="muted small">No @Test methods found in the project.</p>';
      const hit = (c, m) => !q || `${c.cls} ${m.name} ${m.description} ${(m.tc && `${m.tc.id} ${m.tc.title}`) || ''}`.toLowerCase().includes(q);
      const short = (c) => c.split('.').pop();
      // 0.10.14: every script is listed in its class with a tick box and ▷. Drafts (switched off until their open points are resolved)
      // run on request in projects the agent made: the run switches them on for that run only (RunDrafts), their code is not changed.
      const canRun = (m) => m.enabled || !!P.draftsRunnable;
      const why = (m) => { const rs = m.reasons || []; return rs.length ? `<span title="${esc(rs.join('\n'))}">${rs.slice(0, 2).map(esc).join('; ')}${rs.length > 2 ? ` <span class="muted">+${rs.length - 2} more</span>` : ''}</span>` : esc(m.draft ? 'open points are listed in the script' : '@Test(enabled = false) in the code'); };
      const links = (c, m) => `<button class="btn link" data-act="runOpenTest" data-file="${esc(c.file)}" data-line="${m.line || 1}">Open script ↗</button>${m.tc && m.tc.key ? ` <button class="btn link" data-act="runOpenCase" data-key="${esc(m.tc.key)}">Test case</button>` : ''}`;
      const rows = PT.map((c) => {
        const ms = c.methods.filter((m) => hit(c, m)); if (!ms.length) return '';
        const runnable = ms.filter(canRun); const nReadyC = ms.filter((m) => m.enabled).length; const nDr = ms.filter((m) => !m.enabled && m.draft).length;
        const allOn = runnable.length && runnable.every((m) => R.tsel.has(`${c.cls}#${m.name}`));
        return `<tr class="sel"><td>${runnable.length ? `<input type="checkbox" data-rcls="${esc(c.cls)}" ${allOn ? 'checked' : ''} title="Tick every test of this class">` : ''}</td><td>${runnable.length ? play('class', c.cls, `Run every test in ${short(c.cls)}`) : ''}</td><td colspan="2"><b>${esc(short(c.cls))}</b> <span class="muted">${ms.length} test(s)${nReadyC ? ` · ${nReadyC} ready` : ''}${nDr ? ` · ${nDr} draft` : ''}${ms.length - nReadyC - nDr ? ` · ${ms.length - nReadyC - nDr} switched off` : ''}</span></td></tr>`
          + ms.map((m) => {
            const k = `${c.cls}#${m.name}`; const desc = esc((m.description || (m.tc && m.tc.title) || '').replace(/^\s*DRAFT\s+/, '').replace(m.tc ? new RegExp(`^${String(m.tc.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:—-]\\s*`) : /^$/, '').slice(0, 90));
            const badge = m.enabled ? '' : m.draft ? ' <span class="badge warn" title="Generated, but switched off until its open points are resolved. It runs only when you choose it, and may stop at the first open point.">Draft</span>' : ' <span class="badge" title="@Test(enabled = false) in the code">Off</span>';
            const box = canRun(m) ? `<input type="checkbox" data-rtest="${esc(k)}" ${R.tsel.has(k) ? 'checked' : ''}>` : '';
            return `<tr><td data-css="padding-left:18px">${box}</td><td>${canRun(m) ? play('test', k, `Run only ${m.name}${m.enabled ? '' : ' (draft, on request)'}`) : ''}</td>
              <td><code>${esc(m.name)}</code>${badge}</td><td>${m.tc ? `<b>${esc(m.tc.id)}</b> ` : ''}<span class="muted">${desc}</span>
              ${m.enabled ? '' : `<div class="small"><span class="muted">Open points:</span> ${why(m)} · ${links(c, m)}</div>`}</td></tr>`;
          }).join('');
      }).join('');
      const nReady = PT.reduce((n, c) => n + c.methods.filter((m) => m.enabled).length, 0);
      const nDraft = PT.reduce((n, c) => n + c.methods.filter((m) => !m.enabled && m.draft).length, 0);
      const offKeys = new Set(PT.flatMap((c) => c.methods.filter((m) => !m.enabled).map((m) => `${c.cls}#${m.name}`)));
      const draftsPicked = [...R.tsel].filter((k) => offKeys.has(k)).length;
      return `<div class="row"><input type="text" id="runQ" placeholder="Search tests: class, method, test case ID…" value="${esc(S.runQ || '')}" data-css="flex:1;max-width:420px"><button class="btn link" data-act="runTestsNone">clear</button><span class="muted small">${R.tsel.size} chosen · ${nTests} script(s) in ${PT.length} class(es): <b>${nReady}</b> ready${nDraft ? ` · ${nDraft} draft` : ''}${nTests - nReady - nDraft ? ` · ${nTests - nReady - nDraft} switched off` : ''}</span></div>
        ${nDraft ? `<details id="runDrafts" ${S.runDraftsOpen ? 'open' : ''}><summary class="small"><span class="badge warn">Draft</span> — why a reviewed script can still be a draft, and what happens when you run one</summary>
          <div class="help small">A script stays a <b>draft</b> (<code>@Test(enabled = false)</code>) until its <b>open points</b> are resolved: elements with no locator yet (their screen was not captured), the login user / PIN, test data, or steps and checks the test case does not make clear. The <b>review checks the code against the test case — it cannot fill these in</b>, so a reviewed script can still be a draft. Each draft below lists its open points.<br>
            ${P.draftsRunnable ? '<b>You can still tick and run drafts:</b> the run switches the chosen drafts on for that run only (the code is not changed). A draft usually stops at its first open point — the run report shows where, which tells you what to resolve next.<br>' : '<b>This project was not made by the agent</b>, so drafts cannot be run from here: switch a test on in the code (remove <code>enabled = false</code>) to run it.<br>'}
            <b>To make them ready:</b> capture the missing screens (<button class="btn link" data-go="screen">Capture screens</button>; screens behind a VPN need the VPN on while capturing), answer the open points of each test case, then generate again (<button class="btn link" data-go="generator">Generate scripts</button>).</div></details>` : ''}
        ${draftsPicked ? `<div class="help small"><span class="badge warn">Draft</span> ${draftsPicked} of the chosen test(s) ${draftsPicked === 1 ? 'is a draft' : 'are drafts'}: ${draftsPicked === 1 ? 'it runs' : 'they run'} on request and may stop at the first open point.</div>` : ''}
        <div class="table-wrap" data-css="max-height:420px;overflow:auto"><table class="small">${rows || '<tr><td class="muted">No test matches the search.</td></tr>'}</table></div>
        <p class="muted small">▷ runs that test (or class) straight away with the settings below. Tick several and press <b>Run now</b> to run them together.</p>`;
    };
    // 0.10.15: test data keys are created in testdata.properties by the agent; the values still empty are listed to fill in
    const TD = P.testData; const tdEmpty = TD ? TD.empty : [];
    const tdNote = tdEmpty.length ? `<div class="help small"><b>Test data to fill in:</b> ${tdEmpty.length} value(s) are still empty in <code>${esc(TD.file)}</code> — ${tdEmpty.slice(0, 8).map((x) => `<code>${esc(x.key)}</code>`).join(', ')}${tdEmpty.length > 8 ? ` +${tdEmpty.length - 8} more` : ''}. Tests that read an empty value stop with "fill it in". Secrets (PIN, password, OTP): write <code>env:NAME</code> and set that environment variable — never the value itself.
      <button class="btn secondary" data-act="runOpenTest" data-file="${esc(TD.file)}" data-line="${tdEmpty[0].line}">Open ${esc(TD.file.split('/').pop())} ↗</button></div>` : '';
    // 0.10.28: env:NAME secrets whose variable is not set on this computer (the run would stop at that value)
    const tdEnv = TD && TD.missingEnv ? TD.missingEnv : [];
    const envNote = tdEnv.length ? `<div class="help small"><span class="badge warn">Not set</span> <b>Environment variable(s) missing on this computer:</b> ${[...new Set(tdEnv.map((x) => x.env))].map((n) => `<code>${esc(n)}</code>`).join(', ')} (used by ${tdEnv.slice(0, 4).map((x) => `<code>${esc(x.key)}</code>`).join(', ')}${tdEnv.length > 4 ? ` +${tdEnv.length - 4} more` : ''}). Tests that read them stop there. Set each one as a Windows user environment variable (Start → "Edit environment variables for your account"), then restart VS Code / IntelliJ so the agent sees it.</div>` : '';
    const what = `<div class="card"><h3>1. What to run</h3>${tdNote}${envNote}
      <div class="row">${tab('suite', `Suite (XML) · ${P.suites.length}`)}${tab('tests', `Individual tests · ${nTests}`)}${P.automated.length ? tab('cases', `Test cases by ID · ${P.automated.length}`) : ''}</div>
      ${R.mode === 'suite' ? suitePart() : R.mode === 'tests' ? testsPart() : R.mode === 'cases' ? (P.automated.length ? `<div class="row"><button class="btn link" data-act="runSelAll">select all</button><button class="btn link" data-act="runSelNone">clear</button></div>
        ${categoryChips(P.categories, S.runCat || '', 'runCat')}
        <div class="table-wrap" data-css="max-height:240px;overflow:auto"><table class="small">${P.automated.filter((a) => !S.runCat || (a.categories || []).includes(S.runCat)).map((a) => `<tr><td><input type="checkbox" data-rsel="${esc(a.key)}" ${R.sel.has(a.key) ? 'checked' : ''}></td><td><b>${esc(a.id)}</b>${a.draft ? ' <span class="badge warn" title="Generated, but its open points are not resolved: it runs on request and may stop at the first one">Draft</span>' : ''}</td><td>${esc(a.title.slice(0, 70))}</td><td class="muted"><code>${esc(a.testClass.split('.').pop())}.${esc(a.method)}</code></td></tr>`).join('')}</table></div>`
        : '<p class="muted small">No test case has been automated yet (drafts cannot run). Use <button class="btn link" data-go="generator">Generate scripts</button>, or run a suite file.</p>')
        : ''}</div>`;
    const propRow = (pr) => {
      // a setting with a fixed choice (the app's language: the languages whose steps are stored in the config)
      if (pr.options && pr.options.length) {
        return `<tr><td><b>${esc(pr.label || pr.name)}</b> <code>${esc(pr.name)}</code>${pr.hint ? `<br><span class="muted">${esc(pr.hint)}</span>` : ''}</td>
          <td><select data-rprop="${esc(pr.name)}" data-css="max-width:320px"><option value="">${esc(pr.emptyLabel || 'Project default')}</option>${pr.options.map((o) => `<option value="${esc(o)}" ${R.props[pr.name] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}${pr.all ? `<option value="*" ${R.props[pr.name] === '*' ? 'selected' : ''}>${esc(pr.all)}</option>` : ''}</select></td></tr>`;
      }
      const list =pr.name === 'env' && P.environments.length ? P.environments : /udid|device/i.test(pr.name) ? devs.map((d) => d.udid) : [];
      return `<tr><td><code>${esc(pr.name)}</code>${pr.hint ? `<br><span class="muted">${esc(pr.hint)}</span>` : ''}</td>
        <td><input type="text" data-rprop="${esc(pr.name)}" value="${esc(R.props[pr.name] || '')}" placeholder="${esc(pr.default ? `default: ${pr.default}` : 'leave empty for the project default')}" ${list.length ? `list="dl-${esc(pr.name)}"` : ''} data-css="max-width:320px">
        ${list.length ? `<datalist id="dl-${esc(pr.name)}">${list.map((v) => `<option value="${esc(v)}">`).join('')}</datalist>` : ''}</td></tr>`;
    };
    const settings = `<div class="card"><h3>2. Settings (optional)</h3><p class="muted small">These are the settings your project reads when it starts (found in its code). Leave a box empty to use the project's own default. Secrets are never typed here — they stay in environment variables.</p>
      <div class="table-wrap"><table class="small">${P.props.map(propRow).join('') || '<tr><td class="muted">The project reads no settings from the command line.</td></tr>'}</table></div></div>`;
    const running = P.running || S.runActive;
    const go = `<div class="card"><h3>3. Run</h3>
      ${S.runNeedsConfirm ? `<div class="help"><b>Careful:</b> ${esc(S.runNeedsConfirm)}<br><label class="small"><input type="checkbox" id="runConfirm"> I confirm these tests may perform real transactions or account changes in the chosen environment.</label></div>` : ''}
      <div class="row">${running ? `<button class="btn" data-act="runStop">Stop the run</button><span class="badge warn">running…</span>${onCloud && CL.provider ? ` <button class="btn link" data-act="runWatch">watch it live on ${esc(CL.provider === 'lambdatest' ? 'LambdaTest' : CL.provider === 'browserstack' ? 'BrowserStack' : 'Sauce Labs')}</button>` : ' <span class="muted small">it runs in the emulator window (or on the connected phone)</span>'}` : `<button class="btn" data-act="runStart" ${S.busy || !P.maven ? 'disabled' : ''}>Run now</button>`}
      ${S.runCommand ? `<span class="muted small">Command: <code>${esc(S.runCommand)}</code></span>` : ''}</div>
      <pre id="runLog" class="small log">${esc((S.runLog || []).join('\n')) || 'The live log appears here.'}</pre></div>`;
    const more = onCloud ? `<details class="card"><summary><b>Run on several devices</b> <span class="muted small">the same tests on other phones, one after another</span></summary>
      <p class="small">One device per line: name, then the Android version (as on the Cloud devices page). The device above runs first.</p>
      <textarea id="runDevices" rows="4" class="small" placeholder="Galaxy S24, 14&#10;Pixel 8, 14&#10;Galaxy A54, 13">${esc(S.runDevices || '')}</textarea>
      <div class="row"><button class="btn secondary" data-act="runMatrix" ${S.busy || running ? 'disabled' : ''}>Run on all these devices</button><span class="muted small">Uses your cloud minutes for every device. The results appear side by side on Reports & history.</span></div></details>` : '';
    const ci = `<details class="card"><summary><b>Run every night on a build server</b> <span class="muted small">Jenkins or GitHub Actions</span></summary>
      ${S.ci ? `<p class="small">${esc(S.ci.note || '')}</p><h4>Jenkinsfile</h4><pre class="small">${esc(S.ci.jenkins)}</pre><button class="btn secondary" data-act="ciAdd" data-kind="jenkins">Add the Jenkinsfile to the project</button>
        <h4>GitHub Actions</h4><pre class="small">${esc(S.ci.gha)}</pre><button class="btn secondary" data-act="ciAdd" data-kind="gha">Add the GitHub Actions file to the project</button>`
        : '<p class="small">A pipeline file that runs this project\'s tests every night on the cloud devices, with the results and failure screens kept.</p><button class="btn secondary" data-act="ciPreview">Show the pipeline files</button>'}</details>`;
    return `${intro}${unreviewed}${where}${ready}${what}${settings}${go}${more}${ci}`;
  };

  // ---------------------------------------------------------------- reports & history (C30, C34)
  async function loadRuns(open) { try { if (!S.jira) S.jira = await call('jiraGet').catch(() => ({})); if (S.matrix === undefined) S.matrix = await call('matrixLast').catch(() => null); S.runs = await call('runsList'); if (open) S.runDetail = await call('runDetail', { id: open }); } catch (e) { toast(e.message, true); } render(); }
  const RUN_BADGE = { passed: ['ok', 'Passed'], failed: ['bad', 'Failed'], error: ['bad', 'Did not run properly'], cancelled: ['', 'Stopped'], running: ['warn', 'Running'] };
  const TEST_BADGE = { PASS: ['ok', 'passed'], FAIL: ['bad', 'failed'], SKIP: ['warn', 'skipped'] };
  const dur = (ms) => (ms == null ? '—' : ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
  pages.reports = () => {
    const c = S.state.client;
    if (!c) return `<h1>Reports & history</h1><div class="help">Add a client first.</div>`;
    const intro = `<h1>Reports & history</h1><p class="lead">Every test run for <b>${esc(c.name)}</b>: what ran, what passed or failed and why, screenshots, logs and the reports your framework produced.</p>`;
    if (!S.runs) return `${intro}<div class="empty">Loading…</div>`;
    if (!S.runs.length) return `${intro}<div class="empty">No runs yet. <button class="btn" data-go="execution">Run tests</button></div>`;
    const list = `<div class="card table-wrap"><table class="small"><tr><th>When</th><th>What</th><th>Result</th><th>Tests</th><th>Time</th><th></th></tr>
      ${S.runs.map((r) => { const b = RUN_BADGE[r.running ? 'running' : r.status] || ['', r.status]; const t = r.totals; return `<tr class="${S.runDetail && S.runDetail.id === r.id ? 'sel' : ''}"><td>${esc(new Date(r.startedAt).toLocaleString())}</td>
        <td>${r.mode === 'cases' || r.mode === 'tests' ? `${r.selected} chosen test(s)${r.drafts ? ` <span class="badge warn" title="Drafts run on request">${r.drafts} draft</span>` : ""}` : `<code>${esc(r.suiteFile || '')}</code>${r.modules ? ` <span class="muted">· ${r.modules.length === 1 ? `module ${esc(r.modules[0])}` : `${r.modules.length} modules`}</span>` : ''}`}</td><td><span class="badge ${b[0]}">${esc(b[1])}</span></td>
        <td>${t ? `${t.passed} ✓ · ${t.failed} ✗ · ${t.skipped} skipped` : '—'}</td><td>${dur(r.durationMs)}</td><td><button class="btn link" data-act="runOpen" data-id="${esc(r.id)}">open</button>${r.running ? '' : ` · <button class="btn link" data-act="runReport" data-id="${esc(r.id)}" title="The run's report in your browser">report</button>`}</td></tr>`; }).join('')}</table></div>`;
    const J = S.jira || {}; const jc = J.cfg || {};
    const jiraCard = `<details class="card"><summary><b>Jira</b> ${J.ready ? `<span class="badge ok">connected: ${esc(jc.project)}</span>` : '<span class="muted small">create bugs from failed tests in one click</span>'}</summary>
      <div class="grid2 small"><label class="field"><span>Jira site</span><input id="jiraSite" value="${esc(jc.site || '')}" placeholder="yourcompany.atlassian.net"></label>
      <label class="field"><span>Your Jira e-mail</span><input id="jiraEmail" value="${esc(jc.email || '')}"></label>
      <label class="field"><span>Project key</span><input id="jiraProject" value="${esc(jc.project || '')}" placeholder="QA"></label>
      <label class="field"><span>Issue type</span><input id="jiraType" value="${esc(jc.issueType || 'Bug')}"></label>
      <label class="field"><span>Labels (optional)</span><input id="jiraLabels" value="${esc(jc.labels || '')}" placeholder="mobile automation"></label>
      <label class="field"><span>API token ${J.ready ? '(saved - leave empty to keep it)' : ''}</span><input id="jiraToken" type="password" autocomplete="off"><small>id.atlassian.com → Security → API tokens. Kept in secure storage, never in a file.</small></label></div>
      <button class="btn" data-act="jiraSave" ${S.busy ? 'disabled' : ''}>Save and check</button></details>`;
    const M = S.matrix;
    const matrixCard = M ? `<div class="card table-wrap"><h3>Last run on several devices</h3><table class="small"><tr><th>Test</th>${M.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${Object.entries(M.rows).map(([t, v]) => `<tr><td><code>${esc(t)}</code></td>${M.cols.map((c) => { const st = v[c]; return `<td>${st ? `<span class="badge ${st === 'PASS' ? 'ok' : st === 'UNSTABLE' ? 'warn' : st === 'SKIP' ? 'warn' : 'bad'}">${esc(st === 'PASS' ? 'passed' : st === 'FAIL' ? 'failed' : st.toLowerCase())}</span>` : '<span class="muted">-</span>'}</td>`; }).join('')}</tr>`).join('')}</table></div>` : '';
    return `${intro}${matrixCard}${list}${jiraCard}${S.runDetail ? runDetailCard(S.runDetail) : ''}`;
  };
  function runDetailCard(r) {
    const b = RUN_BADGE[r.running ? 'running' : r.status] || ['', r.status]; const t = r.totals;
    const tests = (r.tests || []).slice().sort((x, y) => (x.status === 'FAIL' ? -1 : 0) - (y.status === 'FAIL' ? -1 : 0));
    const fails = tests.filter((x) => x.status === 'FAIL');
    const A = r.artifacts || { html: [], screenshots: [], healing: [] };
    const retry = fails.length && !r.running ? `<div class="row"><button class="btn secondary" data-act="runRetry" data-id="${esc(r.id)}" ${S.busy ? 'disabled' : ''}>Run the ${fails.length} failed test(s) again</button><span class="muted small">Same settings. Useful when a device or network hiccup caused the failure; a test that fails again is a real problem.</span></div>` : '';
    const tng = A.html.find((h) => /surefire-reports[\/]index.html$/.test(h.file));
    const reportRow = r.running ? '' : `<div class="row"><button class="btn" data-act="runReport" data-id="${esc(r.id)}">Open the HTML report</button>${r.allure ? `<button class="btn secondary" data-act="runAllure" data-id="${esc(r.id)}">Open the Allure report</button>` : ''}${tng ? `<button class="btn secondary" data-act="runArtifact" data-id="${esc(r.id)}" data-file="${esc(tng.file)}">TestNG report</button>` : ''}<span class="muted small">opens in your browser · kept with this run, so you can send it to someone</span></div>`;
    return `<h2>Run ${esc(r.id)}</h2>${reportRow}
      <div class="card"><p><span class="badge ${b[0]}">${esc(b[1])}</span> ${t ? `<b>${t.passed}</b> passed, <b>${t.failed}</b> failed, <b>${t.skipped}</b> skipped of ${t.total}` : ''} · ${dur(r.durationMs)} · started ${esc(new Date(r.startedAt).toLocaleString())}</p>
        <p class="muted small">Command: <code>${esc(r.command)}</code>${Object.keys(r.props || {}).length ? ` · settings: ${Object.entries(r.props).filter(([, v]) => v).map(([k, v]) => `<code>${esc(k)}=${esc(v)}</code>`).join(' ')}` : ''}</p>
        ${r.networkProblem ? `<div class="help warn"><b>Network problem:</b> ${esc(r.networkProblem.text)}</div>` : ''}
        ${r.problem ? `<div class="help"><b>The run did not produce test results.</b> Usually the project did not compile, the device/Appium was not reachable, or a setting is missing. The important lines:<pre class="small" data-css="white-space:pre-wrap">${esc(r.problem)}</pre></div>` : ''}
        ${(r.configFailures || []).length ? `<div class="help"><b>Set-up failed</b> (before the tests): ${r.configFailures.map((x) => `<code>${esc(x.method)}</code>: ${esc((x.error && x.error.message) || '')}`).join('<br>')}<br><span class="muted small">When set-up fails, TestNG skips the tests.</span></div>` : ''}
        ${r.locatorLearning && r.locatorLearning.elements ? `<p class="small">Locators learned from this run: ${r.locatorLearning.elements} element(s) checked${r.locatorLearning.reranked.length ? `; better way moved first for ${r.locatorLearning.reranked.map(esc).join(', ')}` : ''}. See <button class="btn link" data-go="locators">Locator repository</button>.</p>` : ''}
        ${r.retryOf ? `<p class="muted small">This run repeated the failed tests of run ${esc(r.retryOf)}.</p>` : ''}${retry}
        ${r.sensitiveConfirmed ? `<p class="muted small">Sensitive tests confirmed by you before the run: ${r.sensitiveConfirmed.map(esc).join(', ')}</p>` : ''}</div>
      ${fails.length || r.problem ? `<div class="row"><button class="btn secondary" data-act="runCopilotExplain" data-id="${esc(r.id)}" ${S.busy ? 'disabled' : ''}>Ask Copilot why it failed</button><span class="muted small">errors and log lines only, PINs/codes masked — suggestions only</span></div>` : ''}
      ${(S.explain || {})[r.id] ? explainList(S.explain[r.id]) : ''}
      ${groupsCard(r)}
      ${fails.length ? `<h3>Why tests failed</h3>${fails.map((x) => `<div class="card"><b>${esc(x.caseId || '')}</b> <code>${esc(x.className.split('.').pop())}.${esc(x.method)}</code> ${x.description ? `<span class="muted small">${esc(x.description)}</span>` : ''}
        ${x.error && x.error.appSaid ? `<p><span class="badge bad">The app showed</span> <b>${esc(x.error.appSaid)}</b> <span class="small muted">(on the screen when the test failed: the app or its server said no, not the script)</span></p>` : ''}
        ${x.error && x.error.plain ? `<p><b>${esc(x.error.plain.text)}</b> <span class="small">${esc(x.error.plain.hint)}</span>${x.retried ? ' <span class="badge">retried once</span>' : ''}</p>` : ''}
        <p class="small${x.error && x.error.plain ? ' muted' : ''}"><b>${esc(x.error ? x.error.type.split('.').pop() : 'Failed')}</b>: ${esc(x.error ? x.error.message : '')}</p>${prevCode(r, x)}${failTools(r, x)}${x.error && x.error.stack ? `<details><summary class="small">technical details</summary><pre class="small" data-css="white-space:pre-wrap;max-height:300px;overflow:auto">${esc(x.error.stack)}</pre></details>` : ''}</div>`).join('')}` : ''}
      ${tests.length ? `<div class="card table-wrap"><table class="small"><tr><th>Test case</th><th>Test method</th><th>Result</th><th>Time</th></tr>${tests.map((x) => { const tb = x.unstable ? ['warn', x.status === 'PASS' ? 'passed (unstable)' : 'failed, then passed'] : (TEST_BADGE[x.status] || ['', x.status]); return `<tr><td>${esc(x.caseId || '—')}</td><td><code>${esc(x.className.split('.').pop())}.${esc(x.method)}</code></td><td><span class="badge ${tb[0]}">${tb[1]}</span></td><td>${dur(x.durationMs)}</td></tr>`; }).join('')}</table></div>` : ''}
      <h3>Reports, screenshots and logs</h3><div class="card small">
        ${A.html.length ? `<p>Reports made by the run: ${A.html.filter((h) => !/[\/]old[\/]/.test(h.file)).map((h) => `<button class="btn link" data-act="runArtifact" data-id="${esc(r.id)}" data-file="${esc(h.file)}">${esc(h.kind)}: ${esc(h.file.split('/').pop())}</button>`).join(' ')}</p>` : '<p class="muted">The run produced no HTML report.</p>'}
        ${A.allureResults ? `<p>Allure results are in <code>${esc(A.allureResults)}</code>. To see the Allure report run <code>allure serve ${esc(A.allureResults)}</code> in the project (needs the Allure command-line tool).</p>` : ''}
        ${r.evidence && (r.evidence.dumps.length || r.evidence.healing.length) ? `<p>Screens kept with this run (element trees at the moment of failure — compare them with the screens recorded before): ${[...r.evidence.dumps.map((f) => ['dumps', f]), ...r.evidence.healing.filter((f) => /\.xml$/.test(f)).map((f) => ['healing', f])].map(([k, f]) => `<button class="btn link" data-act="runDump" data-id="${esc(r.id)}" data-kind="${k}" data-file="${esc(f)}">${esc(f)}</button>`).join(' ')}</p>` : ''}
        ${PHASE2 && A.healing.length ? `<p>${A.healing.length} self-healing record(s) — review them in <button class="btn link" data-go="healing">Self-healing</button>.</p>` : ''}
        ${A.screenshots.length ? `<p>Screenshots: ${A.screenshots.map((f) => `<button class="btn link" data-act="runArtifact" data-id="${esc(r.id)}" data-file="${esc(f)}">${esc(f.split('/').pop())}</button>`).join(' ')}</p>` : ''}
        ${S.runShot ? `<img src="${S.runShot}" alt="screenshot" data-css="max-width:320px;border:1px solid var(--vscode-panel-border)">` : ''}
        <details><summary>Log (last ${Math.min(400, r.logLines)} of ${r.logLines} lines)</summary><pre class="small log">${esc(r.logTail)}</pre></details>
        <button class="btn secondary" data-act="runLogOpen" data-id="${esc(r.id)}">Open the full log</button></div>`;
  }

  // 0.10.29: per failed test - what is on the screen instead of a missing element, and a Jira bug
  function failTools(r, x) {
    const k = `${x.className}#${x.method}`; const F = (S.fix || {})[`${r.id}|${k}`]; const J = S.jira || {};
    const missing = x.error && x.error.plain && /not found|did not appear/.test(x.error.plain.text);
    let fix = '';
    if (missing && !F) fix = `<button class="btn link small" data-act="fixSuggest" data-id="${esc(r.id)}" data-test="${esc(k)}">What is on the screen instead?</button>`;
    if (F) {
      fix = F.why ? `<p class="small muted">${esc(F.why)}</p>` : `<div class="small"><b>The test looked for "${esc(F.name)}". On the failure screen:</b><ul class="clean">${F.candidates.map((c, i) => `<li><span class="badge">${esc(c.kind)}</span> <b>${esc(c.label || '(no label)')}</b> <code>${esc((c.locators[0] || {}).strategy || '')}=${esc((c.locators[0] || {}).value || '')}</code> <button class="btn link" data-act="fixApply" data-id="${esc(r.id)}" data-test="${esc(k)}" data-i="${i}">Use this for "${esc(F.name)}"</button></li>`).join('')}</ul></div>`;
    }
    const jira = x.jira ? `<span class="badge ok">Jira ${esc(x.jira)}</span>` : `<button class="btn link small" data-act="jiraBug" data-id="${esc(r.id)}" data-test="${esc(k)}">${J.ready ? 'Create a Jira bug' : 'Bug text to paste in Jira'}</button>`;
    const text = (S.bugText || {})[`${r.id}|${k}`];
    const video = x.video ? `<button class="btn link small" data-act="runVideo" data-id="${esc(r.id)}" data-test="${esc(k)}">▶ Watch the video (LambdaTest)</button>` : '';
    return `<div class="row small">${video}${fix}${jira}</div>${text ? `<textarea class="small" rows="9" readonly data-css="width:100%">${esc(text)}</textarea><p class="muted small">Select the text and copy it into a new Jira bug. Set up Jira on the Reports page to create bugs in one click (with the screenshot).</p>` : ''}`;
  }

  // 0.10.29: failures grouped by cause, and the tests that turned out unstable
  function groupsCard(r) {
    const G = r.failureGroups || [];
    const many = G.length > 1 || (G[0] && G[0].tests.length > 1);
    const un = (r.unstable || []).length ? `<div class="help warn"><b>Unstable, not broken:</b> ${r.unstable.map(esc).join(', ')} failed and then passed when run once more by itself. Usually timing or test data: worth a longer wait, not a bug report.</div>` : '';
    const again = Array.isArray(r.autoRetry) && !(r.unstable || []).length ? `<p class="muted small">${r.autoRetry.length} test(s) that failed in a way that is often timing were run once more by themselves (see the next run).</p>` : '';
    if (!many) return un + again;
    return `<h3>Failures by cause</h3><div class="card">${r.headline ? `<p><b>${esc(r.headline)}</b></p>` : ''}<table class="small"><tr><th>Cause</th><th>Tests</th><th>What to do</th></tr>${G.map((g) => `<tr><td><b>${esc(g.title)}</b></td><td>${g.tests.length}<div class="muted">${g.tests.slice(0, 6).map(esc).join(', ')}${g.tests.length > 6 ? '…' : ''}</div></td><td>${esc(g.hint || '')}</td></tr>`).join('')}</table></div>${un}${again}`;
  }

  // D66: the code of the last run where this test passed, next to the failed one
  function prevCode(r, x) {
    const k = `${x.className}#${x.method}`; const C = (S.runCmp || {})[k];
    if (!C) return `<button class="btn link small" data-act="runCmp" data-id="${esc(r.id)}" data-test="${esc(k)}">What changed since it last passed?</button>`;
    if (C.noHistory) return '<p class="muted small">This run is older than the code history (it starts with runs made by version 0.10).</p>';
    if (C.neverPassed) return '<p class="muted small">No earlier run (with code history) where this test passed.</p>';
    if (!C.files.length) return `<p class="small">Same code as when it last passed (run ${esc(C.passId)}, ${esc(new Date(C.passAt).toLocaleString())}): the cause is the app, the data, the device or the network — not the script.</p>`;
    return `<p class="small">Since it last passed (run ${esc(C.passId)}, ${esc(new Date(C.passAt).toLocaleString())}) ${C.files.length} file(s) changed: ${C.files.map((f) => `<button class="btn link" data-act="runCmpOpen" data-id="${esc(r.id)}" data-pass="${esc(C.passId)}" data-path="${esc(f.path)}">${esc(f.path.split('/').pop())}</button> <span class="muted">(${esc(f.status)})</span>`).join(' ')}</p>`;
  }
  function explainList(x) {
    if (x.invalid) return '<div class="help small">The answer from Copilot could not be read. Try again.</div>';
    return `<div class="card small"><b>Copilot's reading of the failures</b> (${esc(x.model || '')}; a suggestion, check it):<ul class="clean">${x.items.map((i) => `<li><code>${esc(i.test)}</code> <span class="badge warn">${esc(i.cause)}</span> ${esc(i.explanation)}${i.next ? `<br><b>Next:</b> ${esc(i.next)}` : ''}</li>`).join('') || '<li>No explanation given.</li>'}</ul></div>`;
  }

  // ---------------------------------------------------------------- Framework Doctor
  async function loadFd() { try { const t = await call('fdTarget'); if (S.fd && S.fd.root !== t.root) { S.fd = null; S.fdPlan = null; } S.fdT = t; } catch (e) { toast(e.message, true); } render(); }
  // what the last applied fix did, kept on the page (also after "Check again") until another fix is proved
  function fdDoneCard() {
    const D = S.fdDone; if (!D) return '';
    const removed = D.items.reduce((n, x) => n + x.removed, 0);
    return `<div class="card fd-proof"><h3>✓ Fix applied to ${esc(D.name)} <span class="muted small">${esc(D.at)}</span></h3>
      <div class="tiles"><div class="tile"><div class="big">${D.score[0]} → ${D.score[1]}</div><div>health score</div></div><div class="tile"><div class="big">${D.items.length}</div><div>locators now declared once in the common page object</div></div><div class="tile"><div class="big">${removed}</div><div>repeated copies removed</div></div><div class="tile"><div class="big">${D.written}</div><div>files changed</div></div></div>
      <p class="small">Every test still makes the same ${D.calls} call(s) to these elements as before (proved on a private copy and compiled before the project was touched). A run on a phone is still the final proof.</p>
      <details open><summary>What was moved</summary><table class="small"><tr><th>Now one shared element</th><th>Copies removed</th><th>Files</th></tr>${D.items.map((x) => `<tr><td><code>${esc(x.target)}</code></td><td>${x.removed}</td><td>${x.files || ''}</td></tr>`).join('')}</table></details>
      <details><summary>Changed files (${D.files.length}) — open one to see the exact change</summary><ul class="clean small">${D.files.map((f) => `<li><button class="btn link" data-act="fdCompare" data-path="${esc(f.rel)}">${esc(f.rel)}</button> <span class="muted">+${f.plus} −${f.minus}</span></li>`).join('')}</ul></details>
      <div class="row">${D.reviewId ? `<button class="btn secondary" data-act="rvGo" data-id="${esc(D.reviewId)}">Open it in the Reviewer</button>` : ''}${D.historyId ? `<button class="btn secondary" data-act="fdUndo" data-id="${esc(D.historyId)}" ${S.busy ? 'disabled' : ''}>Undo this fix</button>` : ''}</div>
      <p class="muted small">Backup: <code>${esc(D.backupDir)}</code></p></div>`;
  }
  function fdCheckedLine() {
    const C = S.fdChecked; if (!C) return '';
    const what = C.before ? (C.before.score !== C.score ? `score ${C.before.score} → ${C.score}` : `score ${C.score} — unchanged since the last check`) : `score ${C.score}`;
    return `<div class="help small" role="status"><b>Checked again at ${esc(C.at)}:</b> ${what}, ${C.n} point(s) found. ${C.fixable ? `${C.fixable} repeated locator group(s) can still be fixed and proved below.` : 'Nothing left that the Doctor can fix by itself — the points below need a person (open a line to see it).'}</div>`;
  }
  const RISK = { high: ['bad', 'High risk'], medium: ['warn', 'Medium'], low: ['', 'Low'] };
  /** How the Doctor finds issues, what it fixes by itself, and what "Choose another project" is for (feedback 9 Dec). */
  function fdHowCard() {
    const row = (r, t, how) => `<tr><td><span class="badge ${RISK[r][0]}">${RISK[r][1]}</span></td><td><b>${t}</b></td><td>${how}</td></tr>`;
    return `<details class="card"><summary><b>How the Doctor finds issues, and what it fixes</b></summary><div class="small">
      <p><b>How it finds them.</b> It reads the project's Java files, test data and message files on this computer — no phone, network or AI. Each rule looks for one exact pattern that a reviewer can confirm on the line shown:</p>
      <table class="small"><tr><th>Risk</th><th>Issue</th><th>What it looks for</th></tr>
      ${row('high', 'Check that can never pass', 'an element itself compared with a text such as "True"')}
      ${row('high', 'Test case with no check', 'a test-case marker (report start) followed by no assertion before the next one')}
      ${row('high', 'One locator, several elements', 'the same locator under different field names in one class')}
      ${row('high', 'Text or test data that does not exist', 'a TestData / message key that is in none of the properties files')}
      ${row('medium', 'Locator declared 3 times or more', 'the same locator value declared in several page objects')}
      ${row('medium', 'Test case ID in more than one test', 'two tests that report the same ID')}
      ${row('medium', 'Error thrown away', 'an empty catch block')}
      ${row('low', 'Fixed wait', 'Thread.sleep and similar fixed waits')}</table>
      <p><b>The score</b> starts at 100; every rule with findings takes off points (at most its share, shown under the score), so one rule cannot hide the others.</p>
      <p><b>What it fixes by itself — only one thing:</b> a locator declared 3 times or more is declared once in <code>CommonPageObj</code> and every copy is replaced by a use of that one. It is proved first on a private copy: the copy must compile, and every test must still make exactly the same calls (counted in the compiled code). Only then may you apply it — with a backup, a list of every changed file, a Reviewer session and Undo.</p>
      <p><b>What it does not do:</b> it does not rewrite wrong test logic, simplify code or change waits. Those findings show the line and what to do, for a person. Wrong logic in tests (for example a negative login that types the right PIN) is found by the <b>Reviewer → Review the whole project</b>, which shows the exact correction and applies it only when you press <b>Correct it for me</b>.</p>
      <p><b>Choose another project…</b> checks any Java + Appium project folder (another team's framework, a copy, a new branch) without adding it to a client: useful before you take over a framework, or to compare two. It is only read. A fix applied there changes that folder (with backup and Undo). To generate tests into that project, make it this client's project on the <b>Automation framework</b> page (Choose project folder); to start a new client from it, use <b>Use another client's framework</b> there. <b>back to this client's project</b> returns to the client's own project.</p></div></details>`;
  }

  pages.fdoctor = () => {
    const T = S.fdT || {}; const R = S.fd; const P = S.fdPlan; const dis = S.busy ? 'disabled' : '';
    const head = `<h1>Framework Doctor</h1><p class="lead">Finds tests that give false confidence, shows the exact line, and proves a fix before your project is touched. No phone, network or AI needed.</p>
      <div class="row"><button class="btn" data-act="fdScan" ${dis || (T.root ? '' : 'disabled')}>${S.busy === 'scan' ? 'Checking…' : R ? 'Check again' : 'Check my framework'}</button>
      <button class="btn secondary" data-act="fdChoose" ${dis}>Choose another project…</button>${T.root && !T.own ? `<button class="btn link" data-act="fdOwn" ${dis}>back to this client's project</button>` : ''}</div>
      <p class="muted small">${T.root ? `Project: <code>${esc(T.root)}</code>${T.own ? ` — ${esc((S.state.client || {}).name || '')}'s project` : ' — <b>another project</b>, checked on its own (not this client&#39;s project)'}` : 'This client has no automation project yet. Choose a project folder.'}</p>
      ${fdHowCard()}`;
    const HS = { applied: ['ok', 'in the project now'], undone: ['', 'undone'], changed: ['warn', 'files changed since'], missing: ['bad', 'project folder not found'] };
    const H = T.history || []; const when = (x) => new Date(x).toLocaleString();
    const hist = `<div class="card"><h3>Change history</h3>${H.length ? H.map((h) => `<div class="fd-item"><div class="row"><b>${esc(h.name)}</b><span class="badge ${HS[h.state][0]}">${HS[h.state][1]}</span><span class="muted">${esc(when(h.at))}</span>${h.score ? `<span>score ${h.score[0]} → ${h.score[1]}</span>` : ''}<span class="muted">${h.files.length} files</span>${h.state === 'applied' ? `<button class="btn secondary" data-act="fdUndo" data-id="${esc(h.id)}" ${dis}>Undo</button>` : ''}</div>
      <details><summary class="small">Details</summary><div class="small">Project: <code>${esc(h.root)}</code></div>${h.undoneAt ? `<div class="small">Undone: ${esc(when(h.undoneAt))}</div>` : ''}<div class="small">Backup: <code>${esc(h.backupDir)}</code></div><div class="small">Moved to CommonPageObj: ${(h.items || []).map((x) => `<code>${esc(x.target)}</code>`).join(', ')}</div>
      <ul class="small">${h.files.map((f) => `<li>${esc(f.rel)} <span class="muted">(${{ fixed: 'has the fix', original: 'as before the fix', changed: 'changed since, or missing' }[f.state]})</span></li>`).join('')}</ul></details></div>`).join('') : '<p class="muted">No fixes applied yet. Every applied fix is listed here, and can be undone even after a restart.</p>'}</div>`;
    if (!R) return head + fdDoneCard() + (S.fdLast ? `<div class="card fd-proof"><b>${esc(S.fdLast)}</b></div>` : '') + hist;
    const by = (r) => R.findings.filter((x) => x.rule === r);
    const risks = { high: 0, medium: 0, low: 0 }; R.findings.forEach((x) => { risks[R.rules[x.rule].risk]++; });
    const tone = R.score >= 80 ? 'ok' : R.score >= 60 ? 'warn' : 'bad';
    const fixable = R.groups.filter((g) => g.fixable);
    const top = `<div class="card fd-top"><div class="fd-score ${tone}" role="img" aria-label="Health score ${R.score} of 100"><b>${R.score}</b><span>of 100</span></div>
      <div><div class="fd-risks"><span><b>${risks.high}</b> high risk</span><span><b>${risks.medium}</b> medium</span><span><b>${risks.low}</b> low</span></div>
      <p>${R.tests} tests, ${R.markers} test case markers and ${R.locators} locators in ${R.files} files, read in ${(R.ms / 1000).toFixed(1)} s.</p>
      <details><summary class="small">How the score is worked out</summary><table class="small"><tr><th>Starts at 100</th><th>Found</th><th>Points lost</th><th>At most</th></tr>${R.scoreParts.map((p) => `<tr><td>${esc(R.rules[p.rule].title)}</td><td>${p.count}</td><td>−${p.lost}</td><td>${p.max}</td></tr>`).join('')}</table><p class="muted small">The weights are our choice: use the score to compare the same project over time.</p></details></div></div>`;
    const last = S.fdLast ? `<div class="card fd-proof"><b>${esc(S.fdLast)}</b></div>` : '';
    const fix = fixable.length && !P ? `<div class="card"><h3>${fixable.length} repeated locator${fixable.length > 1 ? 's' : ''} can be moved to CommonPageObj</h3><p>The Doctor makes the change on a private copy, compiles it, and compares every call before and after. Your project stays as it is until you approve.</p>
      <button class="btn" data-act="fdProve" ${dis}>${S.busy === 'prove' ? 'Proving…' : 'Fix and prove'}</button>${S.busy === 'prove' ? ` <span class="muted" role="status">${esc(S.fdStep || 'Starting…')} (about a minute)</span>` : ''}</div>` : '';
    const plan = P ? `<div class="card fd-proof"><h3>Proved on a private copy: nothing in your project has changed yet</h3>
      <div class="tiles"><div class="tile"><div class="big">${P.items.length}</div><div>locators moved</div></div><div class="tile"><div class="big">${P.items.reduce((n, x) => n + x.removed, 0)}</div><div>copies removed</div></div><div class="tile"><div class="big">${P.proof.reduce((n, x) => n + x.after, 0)}</div><div>shared calls, same before and after</div></div><div class="tile"><div class="big">${P.otherCalls.toLocaleString()}</div><div>other calls, all unchanged</div></div><div class="tile"><div class="big">${P.score[0]} → ${P.score[1]}</div><div>health score</div></div></div>
      <p>✓ Compiled before and after (${P.classes} classes). This proves the code still makes the same calls; it does not replace a run on a phone.</p>
      ${P.skipped.length ? `<p class="warn-text">Left alone: ${P.skipped.map((x) => esc(x.reason)).join('; ')}</p>` : ''}
      <div class="row"><button class="btn" data-act="fdApply" ${dis}>Apply to ${esc(T.own && T.client ? `${T.client}: ${T.name}` : T.name)} (${P.files.length} files)</button><button class="btn secondary" data-act="fdDrop" ${dis}>Discard</button></div>
      <details><summary>Which locators</summary><table class="small"><tr><th>Now declared once as</th><th>Copies removed</th><th>Calls before</th><th>Calls after</th></tr>${P.items.map((x) => { const q = P.proof.find((y) => y.name === x.target) || {}; return `<tr><td><code>${esc(x.target)}</code></td><td>${x.removed}</td><td>${q.before}</td><td>${q.after}</td></tr>`; }).join('')}</table></details>
      <details><summary>Every changed line (${P.files.length} files)</summary>${P.files.map((f) => `<details class="fd-file"><summary class="small">${esc(f.rel)}</summary><pre class="fd-diff">${f.diff.map((l) => `<span class="${l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}">${esc(`${l.t} ${l.text}`)}</span>`).join('\n')}</pre></details>`).join('')}</details></div>` : '';
    const cards = Object.entries(R.rules).filter(([r]) => by(r).length).map(([r, I]) => {
      const L = by(r); const n = (S.fdMore || {})[r] ? L.length : 5;
      return `<div class="card fd-rule"><div class="row"><span class="badge ${RISK[I.risk][0]}">${RISK[I.risk][1]}</span><h3>${esc(I.title)}</h3><span class="muted">${L.length}</span></div>
        <p>${esc(I.why)}</p><p class="muted small"><b>What to do:</b> ${esc(I.todo)}</p>
        ${L.slice(0, n).map((x) => { const g = x.group && R.groups.find((y) => y.id === x.group); return `<div class="fd-item"><button class="btn link" data-act="fdOpen" data-file="${esc(x.file)}" data-line="${x.line}">${esc(x.file.split('/').pop())}:${x.line}</button>${x.id ? ` <b>${esc(x.id)}</b>` : ''}${g ? ` <span class="badge ${g.fixable ? 'ok' : 'warn'}">${g.fixable ? 'can be fixed and proved' : 'needs a person'}</span>` : ''}
          <pre class="fd-code">${esc(x.code)}</pre>${x.detail && x.detail.length ? `<div class="muted small">${x.detail.map(esc).join(' · ')}</div>` : ''}${g && !g.fixable ? `<div class="small warn-text">Left alone: ${esc(g.reason)}.</div>` : ''}</div>`; }).join('')}
        ${L.length > 5 ? `<button class="btn link" data-act="fdMore" data-rule="${r}">${n === 5 ? `Show all ${L.length}` : 'Show fewer'}</button>` : ''}</div>`;
    }).join('');
    return head + fdCheckedLine() + top + fdDoneCard() + last + plan + fix + hist + (cards || '<div class="card">No problems found by these checks.</div>');
  };

  // ---------------------------------------------------------------- dashboard (C35)
  /** 0.10.30: health - pass rate trend, why tests fail, slowest tests, per language, network and login problems. */
  function healthCards(H) {
    if (!H || !H.trend.runs) return '';
    const T = H.trend;
    const arrow = T.change === null ? '' : T.change > 2 ? ` <span class="badge ok">up ${T.change} points</span>` : T.change < -2 ? ` <span class="badge bad">down ${-T.change} points</span>` : ' <span class="badge">steady</span>';
    const mins = (ms) => (ms >= 60000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 1000)} s`);
    const P = H.problems;
    const warn = [
      P.loginStopped ? `<div class="help warn"><b>Logins stopped:</b> ${esc(P.loginStopped)} The framework skipped the other logins of that run so the test account is not locked. Check the login by hand before the next run.</div>` : '',
      P.tunnelLost ? `<div class="help warn"><b>The tunnel stopped during ${P.tunnelLost} of the last runs.</b> Usually the computer ran low on memory: close other programs before a cloud run.</div>` : '',
      P.network && !P.tunnelLost ? `<div class="help warn"><b>${P.network} of the last runs had network problems</b> (VPN off, or a server not answering).</div>` : '',
    ].join('');
    return `<h2>Health</h2>${warn}
      <div class="grid2">
        <div class="card"><h3>Pass rate</h3><p><span class="big">${T.now === null ? '-' : `${T.now}%`}</span>${arrow}</p><p class="muted small">Tests passed in the last ${T.runs} run(s)${T.before !== null ? `; ${T.before}% in the runs before` : ''}. Automatic re-runs are not counted.${H.avgRunMs ? ` A run takes ${mins(H.avgRunMs)} on average.` : ''}</p></div>
        <div class="card"><h3>Why tests failed lately</h3>${H.causes.length ? `<ul class="clean small">${H.causes.map((c) => `<li><b>${c.tests}×</b> ${esc(c.title)}<span class="muted"> - in ${c.runs} run(s)</span></li>`).join('')}</ul>` : '<p class="muted small">No failures in the last runs.</p>'}</div>
        <div class="card"><h3>Slowest tests</h3>${H.slowest.length ? `<table class="small">${H.slowest.map((s) => `<tr><td><code>${esc(s.test)}</code></td><td>${mins(s.avgMs)}</td><td class="muted">${s.runs} run(s)</td></tr>`).join('')}</table>` : '<p class="muted small">No timings yet.</p>'}</div>
        <div class="card"><h3>By app language</h3>${H.languages.length ? `<table class="small">${H.languages.map((l) => `<tr><td><b>${esc(l.lang)}</b></td><td><span class="badge ${l.status === 'passed' ? 'ok' : 'bad'}">${l.passed} of ${l.total} passed</span></td><td class="muted">${esc(new Date(l.at).toLocaleDateString())}</td></tr>`).join('')}</table>` : '<p class="muted small">No run chose an app language yet (Run tests: App language, or "All languages").</p>'}</div>
      </div>
      ${P.unstable.length ? `<div class="card"><h3>Unstable lately</h3><p class="small">${P.unstable.map((u) => `<code>${esc(u)}</code>`).join(' ')}</p><p class="muted small">Failed, then passed when run again by themselves: usually timing or test data.</p></div>` : ''}`;
  }
  async function loadDash() { try { S.dash = await call('dashboard'); } catch (e) { S.dash = { error: e.message }; } render(); }
  pages.dashboard = () => {
    const c = S.state.client;
    if (!c) return `<h1>Dashboard</h1><div class="help">Add a client first.</div>`;
    const D = S.dash; if (!D) return '<h1>Dashboard</h1><div class="empty">Loading…</div>';
    if (D.error) return `<h1>Dashboard</h1><div class="help">${esc(D.error)}</div>`;
    const auto = D.byStatus.automated || 0; const pct = D.cases ? Math.round((auto / D.cases) * 100) : 0;
    const lastPct = D.last && D.last.totals.total ? Math.round((D.last.totals.passed / D.last.totals.total) * 100) : null;
    const tile = (big, label, sub) => `<div class="card tile"><div class="big">${esc(String(big))}</div><div><b>${esc(label)}</b></div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`;
    const max = Math.max(1, ...D.recent.map((r) => r.total));
    const bars = D.recent.length ? `<div class="runchart" role="img" aria-label="Results of the last ${D.recent.length} runs">${D.recent.map((r) => `<div class="rc-col" title="${esc(new Date(r.at).toLocaleString())}: ${r.passed} passed, ${r.failed} failed, ${r.skipped} skipped">
        <div class="rc-stack" data-css="height:${Math.round((r.total / max) * 100)}%">${r.skipped ? `<i class="sk" data-css="flex:${r.skipped}"></i>` : ''}${r.failed ? `<i class="fl" data-css="flex:${r.failed}"></i>` : ''}${r.passed ? `<i class="ps" data-css="flex:${r.passed}"></i>` : ''}</div></div>`).join('')}</div>
      <div class="row small legend"><span><i class="ps"></i> passed</span><span><i class="fl"></i> failed</span><span><i class="sk"></i> skipped</span><span class="muted">oldest → newest · hover a bar for numbers</span></div>
      <details><summary class="small">as a table</summary><table class="small"><tr><th>Run</th><th>Passed</th><th>Failed</th><th>Skipped</th></tr>${D.recent.map((r) => `<tr><td>${esc(new Date(r.at).toLocaleString())}</td><td>${r.passed}</td><td>${r.failed}</td><td>${r.skipped}</td></tr>`).join('')}</table></details>` : '<p class="muted small">No runs yet.</p>';
    return `<h1>Dashboard</h1><p class="lead">How automation is going for <b>${esc(c.name)}</b>.</p>
      <div class="tiles">
        ${tile(D.cases, 'test cases', `${auto} automated · ${D.byStatus.draft || 0} draft · ${D.byStatus['not-automated'] || 0} not yet`)}
        ${tile(`${pct}%`, 'automated', D.byStatus['needs-review'] ? `${D.byStatus['needs-review']} need review (changed)` : '')}
        ${tile(lastPct === null ? '—' : `${lastPct}%`, 'passed in the last run', D.last ? `${D.last.totals.passed} of ${D.last.totals.total} · ${esc(new Date(D.last.at).toLocaleDateString())}` : 'no runs yet')}
        ${tile(D.runs, 'runs', '')}
        ${!PHASE2 ? '' : tile(D.healing.total, 'self-healing events', `${D.healing.auto} automatic · ${D.healing.approval} needed a person · ${D.healing.pending || 0} waiting`)}
        ${tile(D.locators.elements, 'known screen elements', (() => { const SRC = { framework: 'from your framework', locatorforge: 'from LocatorForge', screen: 'captured from screens', user: 'added by hand', healing: 'from self-healing' }; const e = Object.entries(D.locators.bySource); return e.length ? `${e.reduce((n, [, v]) => n + v, 0)} ways to find them: ${e.map(([k, v]) => `${v} ${esc(SRC[k] || k)}`).join(', ')}` : ''; })() + (D.locators.broken ? ` · ${D.locators.broken} marked broken` : ''))}
      </div>
      <h2>Last runs</h2><div class="card">${bars}</div>
      ${healthCards(D.health)}
      <div class="grid2">
        <div class="card"><h3>Failing now</h3>${D.failingNow.length ? `<ul class="clean small">${D.failingNow.map((f) => `<li><b>${esc(f.id)}</b> — ${esc(f.message || '')}</li>`).join('')}</ul>` : '<p class="muted small">Nothing is failing in its latest run.</p>'}</div>
        <div class="card"><h3>Unstable (flaky)</h3><p class="muted small">Passed and failed in recent runs without changes — often timing or test-data problems.</p>${D.flaky.length ? `<ul class="clean small">${D.flaky.map((f) => `<li><b>${esc(f.id)}</b> <code>${esc(f.pattern)}</code></li>`).join('')}</ul>` : '<p class="muted small">None found.</p>'}</div>
      </div>
      <div class="row"><button class="btn secondary" data-go="reports">Reports & history</button><button class="btn secondary" data-go="execution">Run tests</button><button class="btn link" data-act="dashReload">refresh</button></div>`;
  };

  // ---------------------------------------------------------------- 0.10.29 App Lab
  function loadLab() { call('labState').then((r) => { S.lab = { ...(S.lab || {}), st: r }; render(); }).catch((e) => toast(e.message, true)); }
  const gradeBadge = (g) => `<span class="badge ${g === 'good' ? 'ok' : g === 'warn' ? 'warn' : 'bad'}">${g === 'good' ? 'OK' : g === 'warn' ? 'Check' : 'Problem'}</span>`;
  function labHead(title, lead) {
    const L = S.lab && S.lab.st;
    const cloud = L && L.cloud ? `<span class="badge">${esc(L.cloud.provider)} · ${esc(L.cloud.device)}</span>` : '<span class="badge warn">no cloud phone set up — Cloud devices page</span>';
    const stop = S.busy && S.labRunning ? ' <button class="btn secondary" data-act="labStop">■ Stop after this step</button>' : '';
    return `<h1>${esc(title)}</h1><p class="lead">${lead}</p><p class="small">${cloud}${stop}</p>`;
  }
  function labRuns(kind) {
    const L = S.lab && S.lab.st; const runs = ((L && L.runs) || []).filter((r) => r.kind === kind);
    if (!runs.length) return '';
    return `<details><summary class="small">Earlier runs (${runs.length})</summary><table class="small">${runs.map((r) => `<tr><td>${gradeBadge(r.grade)}</td><td>${esc(new Date(r.at).toLocaleString())}</td><td>${esc(r.summary)}</td><td>${r.report ? `<button class="btn link" data-act="labOpen" data-file="${esc(r.report)}">open report</button>` : ''}</td></tr>`).join('')}</table></details>`;
  }
  function labNeedState() { if (!S.lab || !S.lab.st) { if (!S.labLoading) { S.labLoading = true; loadLab(); } return '<div class="empty"><span class="spinner"></span></div>'; } S.labLoading = false; return ''; }
  const recOptions = (id, sel, dir) => `<select id="${id}" data-css="max-width:460px">${((S.lab.st.recordings) || []).map((r, i) => `<option value="${esc(r.dir)}" ${(dir ? r.dir === dir : sel === i) ? 'selected' : ''}>${esc(r.name)} — ${r.screens} screen(s)</option>`).join('')}</select>`;

  pages.labBug = () => {
    const wait = labNeedState(); const B = (S.lab && S.lab.bug) || {};
    const head = labHead('Bug reproducer', 'Paste a bug report or a Jira ticket. The agent follows its steps on the cloud phone and tells you whether the bug shows, with a screenshot of every step. A reproduced bug becomes a regression test in one click.');
    if (wait) return head + wait;
    const r = B.result;
    return `${head}
      <div class="card"><label class="field"><span>The bug (steps to reproduce, expected, actual)</span><textarea id="labBugText" rows="10" placeholder="Title: Send money shows an error for a new number&#10;Steps to reproduce:&#10;1. Tap Send money&#10;2. Enter mobile number 22200000001&#10;3. Enter amount 100&#10;4. Tap Next&#10;Expected: the review screen opens&#10;Actual: &quot;Something went wrong&quot; is shown">${esc(B.text || '')}</textarea></label>
        <div class="row"><label class="small"><input type="checkbox" id="labBugLogin" ${B.login !== false ? 'checked' : ''}> Log in first (the bug happens after login)</label>
        <label class="small"><input type="checkbox" id="labBugFinal"> Allow confirm / pay / send steps (test server only)</label></div>
        <div class="row"><button class="btn secondary" data-act="labBugParse" ${S.busy ? 'disabled' : ''}>Check how the agent reads it</button><button class="btn" data-act="labBugRun" ${S.busy || !S.lab.st.cloud ? 'disabled' : ''}>Reproduce on the cloud phone</button></div></div>
      ${B.parsed ? `<div class="card"><h3>How the agent reads it</h3><ol class="small">${B.parsed.plan.map((s) => `<li>${s.understood ? '✓' : '<span class="badge warn">not understood</span>'} ${esc(s.text)}</li>`).join('')}</ol>
        <p class="small"><b>Expected:</b> ${esc(B.parsed.bug.expected || '—')} · <b>Actual:</b> ${esc(B.parsed.bug.actual || '—')}</p>${B.parsed.plan.some((s) => !s.understood) ? '<p class="small warn">Reword the steps marked "not understood" as "Tap …", "Enter … in …", "Check that … is shown", "Go back".</p>' : ''}</div>` : ''}
      ${r ? `<div class="card"><h3>${gradeBadge(r.verdict.verdict === 'reproduced' ? 'bad' : r.verdict.verdict === 'blocked' ? 'warn' : 'good')} ${esc(r.verdict.verdict === 'reproduced' ? 'Reproduced' : r.verdict.verdict === 'blocked' ? 'Could not finish' : 'Not reproduced')}</h3><p>${esc(r.verdict.why)}</p>
        <ol class="small">${r.steps.map((s) => `<li>${s.ok ? '✓' : '✗'} ${esc(s.text)} <span class="muted">${(s.ms / 1000).toFixed(1)} s</span>${s.error ? ` — <span class="bad">${esc(s.error)}</span>` : ''}${s.appSaid ? ` — the app showed “${esc(s.appSaid)}”` : ''}</li>`).join('')}</ol>
        <div class="row"><button class="btn" data-act="labOpen" data-file="${esc(r.report)}">Open the report (screenshots)</button><button class="btn secondary" data-act="labBugCase" data-dir="${esc(r.dir)}" ${S.busy ? 'disabled' : ''}>Make it a regression test</button></div></div>` : ''}
      ${labRuns('bug')}`;
  };

  pages.labCompare = () => {
    const wait = labNeedState(); const head = labHead('What changed in the new build', 'Compare two recordings of the app — the old build and the new one. You see new, removed and changed screens, the locators that will break (with the fix, before any test fails) and draft test cases for the new screens. Make a recording with Cloud devices → "Explore the app" after uploading each build.');
    if (wait) return head + wait;
    const recs = S.lab.st.recordings.filter((r) => !r.loose); const R = (S.lab && S.lab.cmp) || null;
    if (recs.length < 2) return `${head}<div class="help">You need two recordings of the app (one per build): on the Cloud devices page upload the build and press <b>Explore the app</b>. ${recs.length ? 'One recording is there; make another with the new build.' : 'No recordings yet.'}</div>${labRuns('compare')}`;
    return `${head}<div class="card"><div class="grid2"><label class="field"><span>Old build (recorded first)</span>${recOptions('labOld', Math.min(1, recs.length - 1), (S.lab.cmpSel || [])[0])}</label><label class="field"><span>New build</span>${recOptions('labNew', 0, (S.lab.cmpSel || [])[1])}</label></div>
        <button class="btn" data-act="labCompare" ${S.busy ? 'disabled' : ''}>Compare</button></div>
      ${R ? `<div class="card"><h3>${R.summary.newScreens} new · ${R.summary.goneScreens} gone · ${R.summary.changedScreens} changed · ${R.summary.sameScreens} unchanged screen(s)</h3><button class="btn link" data-act="labOpen" data-file="${esc(R.report)}">open the report with screenshots</button></div>
        ${R.heal.length ? `<div class="card"><h3>Locators that will break on the new build (${R.heal.length})</h3><table class="small"><tr><th></th><th>Element</th><th>Finds nothing now</th><th>Fix</th><th>Sure?</th></tr>${R.heal.map((h) => `<tr><td>${h.suggest.length ? `<input type="checkbox" data-heal="${esc(h.key)}" ${h.confidence >= 0.6 ? 'checked' : ''} aria-label="Fix ${esc(h.name)}">` : ''}</td><td><b>${esc(h.name)}</b><br><span class="muted">${esc(h.screen)}</span></td><td>${h.broken.map((x) => `<code>${esc(x.value)}</code>`).join('<br>')}</td><td>${h.suggest.length ? h.suggest.map((x) => `<code>${esc(x.strategy)}: ${esc(x.value)}</code>`).join('<br>') : '<span class="bad">gone from the screen</span>'}</td><td>${Math.round(h.confidence * 100)}%</td></tr>`).join('')}</table>
          <button class="btn" data-act="labHeal" data-dir="${esc(R.dir)}" ${S.busy ? 'disabled' : ''}>Add the ticked fixes to the locator repository</button> <span class="muted small">The old locators stay; the new ones are added next to them.</span></div>` : '<div class="card small">✓ Every known locator still finds its element on the new build.</div>'}
        ${R.drafts.length ? `<div class="card"><h3>Draft tests for the new screens (${R.drafts.length})</h3>${R.drafts.map((d) => `<div class="small"><label><input type="checkbox" data-draft="${esc(d.id)}" checked> <b>${esc(d.title)}</b></label> <span class="muted">${esc(d.steps.join(' → '))}</span></div>`).join('')}
          <button class="btn secondary" data-act="labDrafts" data-dir="${esc(R.dir)}" ${S.busy ? 'disabled' : ''}>Add the ticked drafts to Test cases</button></div>` : ''}
        ${R.screens.length ? `<div class="card"><h3>Changed screens</h3>${R.screens.map((x) => `<div class="small"><b>${esc(x.now)}</b>: ${x.changed.map((c) => `“${esc(c.from)}” → “${esc(c.to)}”`).concat(x.added.map((a) => `+ ${esc(a)}`), x.removed.map((a) => `− ${esc(a)}`)).join(' · ')}</div>`).join('')}</div>` : ''}` : ''}
      ${labRuns('compare')}`;
  };

  pages.labHunt = () => {
    const wait = labNeedState(); const H = (S.lab && S.lab.hunt) || null;
    const head = labHead('Bug hunter', 'The agent explores the app by itself like a curious tester: taps what it has not tried, types odd values (empty, very long, emoji, symbols, negative), turns the phone, sends the app to the background and cuts the network. Crashes, frozen screens, error messages and developer text on screen are reported with the steps to get there. It never taps pay, confirm, send, delete or log out, and never submits a form.');
    if (wait) return head + wait;
    return `${head}<div class="card"><div class="row"><label class="field"><span>Minutes</span><input type="number" id="labHuntMin" min="1" max="30" value="${esc((S.lab.huntMin) || 5)}" data-css="max-width:90px"></label>
        <label class="field"><span>Repeat a run (seed, optional)</span><input type="text" id="labHuntSeed" placeholder="e.g. 4711" data-css="max-width:120px"></label></div>
        <div class="row"><label class="small"><input type="checkbox" id="labHuntLogin"> Log in first (hunt inside the app)</label><label class="small"><input type="checkbox" id="labHuntNet" ${S.lab.st.cloud && S.lab.st.cloud.netControl ? 'checked' : 'disabled'}> Also cut the network now and then${S.lab.st.cloud && !S.lab.st.cloud.netControl ? ' (LambdaTest only)' : ''}</label></div>
        <button class="btn" data-act="labHunt" ${S.busy || !S.lab.st.cloud ? 'disabled' : ''}>Start hunting</button> <span class="muted small">Uses the cloud phone for the minutes chosen. Cancel any time from the notification.</span></div>
      ${H ? `<div class="card"><h3>${H.findings.length ? `<span class="bad">${H.findings.length} problem(s) found</span>` : '<span class="ok">No problems found</span>'}</h3><p class="small muted">${H.actions} actions on ${H.screens} screens · seed ${esc(H.seed)}</p>
        ${H.findings.map((f, i) => `<details ${i < 3 ? 'open' : ''}><summary><b>${esc(f.kind)}</b>: ${esc(f.message)}${f.times > 1 ? ` (seen ${f.times}×)` : ''}</summary><ol class="small">${f.trail.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></details>`).join('')}
        <button class="btn" data-act="labOpen" data-file="${esc(H.report)}">Open the report (screenshots)</button></div>` : ''}
      ${labRuns('hunt')}`;
  };

  pages.labNetwork = () => {
    const wait = labNeedState(); const N = (S.lab && S.lab.net) || null;
    const head = labHead('Network lab', 'Plays one test case several times on the cloud phone with network problems — the connection lost in the middle of the flow, no network at all, an unstable network — and tells you how the app copes: a clear message, a quiet recovery, an endless spinner, a general error or a crash. For a payment flow it warns when a lost connection could lead to a double transaction.');
    if (wait) return head + wait;
    const cs = S.lab.st.cases;
    return `${head}<div class="card"><label class="field"><span>Test case to play</span><select id="labNetCase" data-css="max-width:460px">${cs.map((c) => `<option value="${esc(c.key)}" ${S.lab.netSel === c.key ? 'selected' : ''}>${esc(c.id)} — ${esc(c.title.slice(0, 70))}</option>`).join('')}</select></label>
        <div class="row"><label class="field"><span>Lose the network at step (optional)</span><input type="number" id="labNetAt" min="1" placeholder="middle" data-css="max-width:100px"></label><label class="field"><span>For how many seconds</span><input type="number" id="labNetSec" min="3" max="60" value="10" data-css="max-width:90px"></label></div>
        <div class="row"><label class="small"><input type="checkbox" id="labNetLogin" checked> Log in first (with the saved login)</label><label class="small"><input type="checkbox" id="labNetFinal"> Allow confirm / pay / send steps (test server only)</label></div>
        <button class="btn" data-act="labNetwork" ${S.busy || !cs.length || !(S.lab.st.cloud && S.lab.st.cloud.netControl) ? 'disabled' : ''}>Run the network lab</button>${S.lab.st.cloud && !S.lab.st.cloud.netControl ? ' <span class="small warn">Needs LambdaTest (it switches the phone\'s network).</span>' : ''}</div>
      ${N ? `<div class="card"><table class="small"><tr><th>Network</th><th>Result</th><th>Details</th></tr>${N.rows.map((r) => `<tr><td><b>${esc(r.title)}</b><br><span class="muted">${esc(r.explain)}</span></td><td>${gradeBadge(r.grade)} ${esc(r.verdict)}</td><td>${r.details.map(esc).join('<br>')}</td></tr>`).join('')}</table>
        <button class="btn" data-act="labOpen" data-file="${esc(N.report)}">Open the report (screenshots)</button></div>` : ''}
      ${labRuns('network')}`;
  };

  pages.labLang = () => {
    const wait = labNeedState(); const R = (S.lab && S.lab.lang) || null;
    const head = labHead('Language check', 'Reads every screen of a recording and lists what a user of the app\'s language would trip over: text left untranslated, mixed languages, developer text (%s, null, translation keys), text cut off with "…", and numbers or money written the other language\'s way. No phone needed.');
    if (wait) return head + wait;
    if (!S.lab.st.recordings.length) return `${head}<div class="help">No recorded screens yet: explore the app (Cloud devices) or capture screens in the Screen analyzer first.</div>`;
    const names = { untranslated: 'Not translated', mixed: 'Mixed languages', placeholder: 'Developer text', cut: 'Cut off', format: 'Number / money format' };
    return `${head}<div class="card"><div class="grid2"><label class="field"><span>Screens to check</span>${recOptions('labLangDir', 0, (S.lab.langSel || [])[0])}</label>
        <label class="field"><span>The app's language</span><select id="labLangCode"><option value="">Find it from the screens</option>${[['es', 'Spanish'], ['en', 'English'], ['fr', 'French'], ['pt', 'Portuguese'], ['ar', 'Arabic']].map(([v, n]) => `<option value="${v}" ${(S.lab.langSel || [])[1] === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
        <button class="btn" data-act="labLang" ${S.busy ? 'disabled' : ''}>Check</button></div>
      ${R ? `<div class="card"><h3>${R.findings.length ? `${R.findings.length} finding(s)` : 'Nothing to report'} on ${R.screens} screen(s) — ${esc(R.langName)} app</h3>
        ${R.findings.length ? '' : '<p class="muted">No untranslated, developer or cut-off text was found.</p>'}<table class="small" ${R.findings.length ? '' : 'hidden'}><tr><th>Problem</th><th>Text</th><th>Why</th><th>Screen</th></tr>${R.findings.map((f) => `<tr><td>${esc(names[f.kind] || f.kind)}</td><td><b>${esc(f.text)}</b></td><td>${esc(f.why)}</td><td class="muted">${esc(f.screens.slice(0, 2).join(', '))}${f.screens.length > 2 ? ` +${f.screens.length - 2}` : ''}</td></tr>`).join('')}</table>
        <button class="btn link" data-act="labOpen" data-file="${esc(R.report)}">open the report</button></div>` : ''}
      ${labRuns('language')}`;
  };

  pages.glossary = () => `<h1>Words explained</h1><p class="lead">Short, plain explanations of the terms used in this tool.</p>
    <div class="card table-wrap"><table>${GLOSSARY.filter(([t]) => PHASE2 || t !== 'Self-healing').map(([t, d]) => `<tr><td data-css="width:30%"><b>${esc(t)}</b></td><td>${esc(d)}</td></tr>`).join('')}</table></div>`;

  function plannedPage(id) {
    const [title, text, chunk] = PLANNED[id];
    return `<h1>${esc(title)}</h1><div class="card planned"><p class="lead" data-css="margin:0 auto">${esc(text)}</p>
      <p><span class="badge">Coming in a later version</span></p>
      <p class="muted small">This page is shown so you can see what is coming. It does not do anything yet. (Work package ${esc(chunk)}.)</p></div>`;
  }

  // ---------------------------------------------------------------- render + events
  /** 0.10.21: while recording, a bar stays at the top of every page with Stop and Discard (Stop always works). */
  function recBar() {
    if (S.rec === undefined) { S.rec = null; call('recordState').then((r) => { S.rec = r; if (r) render(); }).catch(() => {}); }
    const R = S.rec; if (!R) return '';
    const n = R.steps.filter((x) => !x.skipped).length; const last = [...R.steps].reverse().find((x) => !x.skipped);
    return `<div class="recbar" role="status"><span class="badge bad">● Recording</span> <b>${esc(R.caseId)}</b> — ${n} step(s)${last ? ` · last: ${esc(last.text)}` : ' · tap, type, Back or Scroll on the device from the Screen analyzer'}
      <span class="recbar-actions"><button class="btn" data-act="recStop" ${S.busy ? 'disabled' : ''}>■ Stop recording</button><button class="btn secondary" data-act="recDiscard" ${S.busy ? 'disabled' : ''}>Discard</button>${S.section !== 'screen' ? '<button class="btn link" data-go="screen">back to the Screen analyzer</button>' : ''}</span></div>`;
  }
  function render() {
    renderNav(); renderTop();
    if (!S.state || S.switching) { $('#view').innerHTML = `<div class="empty"><span class="spinner big" aria-hidden="true"></span><p>${S.switching ? `Switching to ${esc(S.switching)}…` : 'Loading…'}</p></div>`; return; }
    const fn = pages[S.section]; $('#view').innerHTML = recBar() + (fn ? fn() : PLANNED[S.section] ? plannedPage(S.section) : pages.home());
    if (S.refocus) { const el = document.getElementById(S.refocus); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } S.refocus = null; }
  }

  // read the clients form back into an object
  function readClientForm() {
    const c = JSON.parse(JSON.stringify(S.state.client));
    c.name = $('#cName').value.trim();
    c.projects = [...document.querySelectorAll('[data-project]')].map((pe, pi) => ({
      ...(S.state.client.projects[pi] || {}), name: pe.querySelector(':scope > .row [data-f=name]').value.trim(),
      apps: [...pe.querySelectorAll('[data-app]')].map((ae) => Object.fromEntries([...ae.querySelectorAll('[data-f]')].map((i) => [i.dataset.f, i.value.trim()]))),
    }));
    c.environments = [...document.querySelectorAll('[data-env]')].map((ee) => ({
      name: ee.querySelector(':scope > .row [data-f=name]').value.trim(), notes: ee.querySelector('[data-f=notes]').value.trim(),
      secrets: Object.fromEntries([...ee.querySelectorAll('[data-secret]')].map((se) => [se.querySelector('[data-f=key]').value.trim(), se.querySelector('[data-f=val]').value.trim().replace(/^env:\s*env:/i, 'env:')]).filter(([k]) => k)),
    }));
    return c;
  }
  // structural edits (add/remove) keep unsaved typing by reading the form first
  function editClient(mut) { const c = readClientForm(); mut(c); S.state.client = c; S.dirty = true; render(); }

  async function loadState() { S.state = await call('getState'); render(); }
  async function loadCopilot() { try { S.copilot = await call('copilotStatus'); } catch (e) { toast(e.message, true); } render(); }

  document.addEventListener('click', async (ev) => {
    const navToggle = ev.target.closest('[data-nav-toggle]');
    if (navToggle) { const g = navToggle.dataset.navToggle; S.open[g] = !S.open[g]; keepState(); renderNav(); $(`[data-nav-toggle="${g}"]`).focus(); return; }
    const g = ev.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
    const b = ev.target.closest('[data-act]'); if (!b) return;
    const a = b.dataset.act; const i = Number(b.dataset.i); const j = Number(b.dataset.j);
    switch (a) {
      // D65 Reviewer
      case 'rvGo': S.rv = Object.assign(S.rv || {}, { openId: b.dataset.id, compile: null, ai: {} }); go('review'); break;
      case 'rvOpen': await act(async () => { S.rv.openId = b.dataset.id; S.rv.compile = null; S.rv.ai = {}; S.rv.cur = await call('reviewGet', { id: b.dataset.id }); }); window.scrollTo(0, 0); break;
      case 'rvClose': S.rv.openId = null; S.rv.cur = null; await loadReview(); break;
      case 'rvReload': await loadReview(); break;
      case 'rvRecheck': await act(async () => { S.rv.cur = await call('reviewGet', { id: S.rv.openId }); }, 'Checked again.'); break;
      case 'rvDiff': await act(() => call('reviewDiff', { id: S.rv.openId, path: b.dataset.path })); break;
      case 'rvAccept': case 'rvUndo': await act(async () => { S.rv.cur = await call('reviewDecide', { id: S.rv.openId, path: b.dataset.path, decision: a === 'rvUndo' ? 'undo' : 'accept' }); }, a === 'rvUndo' ? 'The file is back as it was.' : 'Accepted.'); break;
      case 'rvMerge': case 'rvUndoAll': await act(async () => { const r = await call('reviewFinish', { id: S.rv.openId, status: a === 'rvMerge' ? 'merged' : 'undone' }); if (r.cancelled) return; S.rv.sessions = r.sessions; S.rv.openId = null; S.rv.cur = null; S.cases = null; S.runPlan = null; }, a === 'rvMerge' ? 'The changes are kept.' : 'Everything is back as it was.'); break;
      case 'rvCompile': await act(async () => { S.rv.compile = await call('reviewCompile'); }); break;
      case 'rvAsk': await act(async () => { S.rv.ai = S.rv.ai || {}; S.rv.ai[b.dataset.path] = await call('reviewCopilot', { id: S.rv.openId, path: b.dataset.path }); }); break;
      case 'rvAudit': await act(async () => { S.rv.audit = await call('reviewAudit'); }); break;
      case 'rvFix': await act(async () => { await call('reviewFix', { file: b.dataset.file, line: Number(b.dataset.line) }); }, 'Correct the file and save it. Your corrections are collected under "Your corrections" in the list.'); break;
      case 'rvAutoFix': await act(async () => {
        const r = await call('reviewAutoFix', { file: b.dataset.file, line: Number(b.dataset.line) }); if (r.cancelled) return;
        S.rv = Object.assign(S.rv || {}, await call('reviewList')); if (S.rv.audit) S.rv.audit = await call('reviewAudit');
        if (S.rv.openId) S.rv.cur = await call('reviewGet', { id: S.rv.openId });
        toast(`${r.method || 'The test'} is corrected. It is listed under "Your corrections" — compare it, then keep it or undo it.`);
      }); break;
      case 'rvAgent': await act(async () => { const r = await call('reviewInstallAgent'); if (!r.cancelled) toast(r.unchanged ? 'The Reviewer is already in Copilot Chat for this project — nothing to change. In Copilot Chat pick the agent "MobileAgentReviewer" and type: review' : `${r.updated ? 'Updated' : 'Added'}. In Copilot Chat pick the agent "MobileAgentReviewer" and type: review`); }); break;
      // D63 categories
      case 'catPick': {
        S.cf = { ...(S.cf || {}), cat: b.dataset.cat || '' };
        S.sel = new Set(b.dataset.cat ? filteredCases().map((x) => x.key) : []);
        render(); break;
      }
      case 'catGenerate': {
        const keys = S.cases.cases.filter((x) => S.sel.has(x.key)).map((x) => x.key);
        S.gen = { sel: new Set(keys), cat: (S.cf || {}).cat || '' }; go('generator'); break;
      }
      case 'catRun': S.runCat = (S.cf || {}).cat || ''; S.runSelKeys = [...(S.sel || [])]; go('execution'); break;
      case 'genCat': S.gen.cat = b.dataset.cat || ''; S.gen.sel = new Set(S.cases.cases.filter((x) => !S.gen.cat || (x.categories || []).includes(S.gen.cat)).map((x) => x.key)); S.gen.analyses = null; S.gen.preview = null; render(); break;
      case 'runCat': S.runCat = b.dataset.cat || ''; S.run.sel = new Set(S.runPlan.automated.filter((x) => !S.runCat || (x.categories || []).includes(S.runCat)).map((x) => x.key)); render(); break;
      // D66 previous code of a failed test
      case 'runCmp': await act(async () => { S.runCmp = S.runCmp || {}; S.runCmp[b.dataset.test] = await call('runCompare', { id: b.dataset.id, test: b.dataset.test }); }); break;
      case 'runCmpOpen': await act(() => call('runCompareOpen', { id: b.dataset.id, passId: b.dataset.pass, path: b.dataset.path })); break;
      case 'runDump': await act(() => call('runEvidenceOpen', { id: b.dataset.id, kind: b.dataset.kind, file: b.dataset.file })); break;
      // D67 languages
      case 'langReady': await act(async () => { S.lang = { ...(S.lang || {}), ready: await call('langReadiness') }; }); break;
      case 'langMark': await act(async () => {
        const slot = b.dataset.slot; const language = ($(slot === 'b' ? '#langB' : '#langA').value || '').trim();
        if (!language) throw new Error('Type the name of the language first.');
        const r = await call('langMark', { slot, language });
        S.lang = { ...(S.lang || {}), a: r.a || (S.lang || {}).a, b: r.b || (S.lang || {}).b, waiting: r.waiting || null, pair: r.pairs ? r : null };
      }); break;
      case 'langSave': await act(async () => { const r = await call('langSaveTranslations'); if (!r.cancelled) toast(`Saved: ${r.file}`); }); break;
      case 'openHome': call('openFile', { which: 'home' }); break;
      case 'fdScan': case 'fdChoose': case 'fdOwn': case 'fdProve': case 'fdApply': case 'fdUndo': {
        if (S.busy) break;
        S.busy = a === 'fdProve' ? 'prove' : 'scan'; S.fdStep = ''; render();
        const scan = async () => { S.fd = await call('fdScan'); S.fdT = S.fd.target; S.fdPlan = null; };
        try {
          if (a === 'fdScan') {
            const before = S.fd ? { score: S.fd.score, n: S.fd.findings.length } : null;
            await scan();
            const t = new Date().toLocaleTimeString(); const fixable = S.fd.groups.filter((x) => x.fixable).length;
            S.fdChecked = { at: t, score: S.fd.score, n: S.fd.findings.length, before, fixable };
            toast(`Checked again at ${t}: score ${S.fd.score}${before && before.score !== S.fd.score ? ` (was ${before.score})` : before ? ' (unchanged)' : ''}, ${S.fd.findings.length} point(s).`);
          }
          if (a === 'fdChoose' || a === 'fdOwn') { const old = (S.fdT || {}).root; S.fdT = await call('fdChooseFolder', { reset: a === 'fdOwn' }); if (S.fdT.root !== old) { S.fd = null; S.fdPlan = null; S.fdLast = ''; S.fdDone = null; S.fdChecked = null; } }
          if (a === 'fdProve') { S.fdLast = ''; S.fdDone = null; S.fdChecked = null; S.fdPlan = await call('fdProve', { ids: S.fd.groups.filter((x) => x.fixable).map((x) => x.id) }); }
          if (a === 'fdApply') {
            const old = S.fd.score; const P0 = S.fdPlan; const r = await call('fdApply');
            if (!r.cancelled) {
              await scan(); S.fdLast = ''; S.fdChecked = null;
              S.fdDone = { at: new Date().toLocaleString(), name: S.fdT.name, root: S.fdT.root, written: r.written, backupDir: r.backupDir, reviewId: r.reviewId, historyId: r.historyId,
                score: [old, S.fd.score], items: (P0 ? P0.items : []).map((x) => ({ target: x.target, removed: x.removed, files: x.files })), files: (P0 ? P0.files : []).map((f) => ({ rel: f.rel, plus: f.diff.filter((l) => l.t === '+').length, minus: f.diff.filter((l) => l.t === '-').length })),
                calls: P0 ? P0.proof.reduce((n, x) => n + x.after, 0) : 0 };
              toast(`Fix applied: ${r.written} files changed, health score ${old} → ${S.fd.score}.`);
            }
          }
          if (a === 'fdUndo') { const h = (S.fdT.history || []).find((x) => x.id === b.dataset.id); const r = await call('fdUndo', { id: b.dataset.id }); if (!r.cancelled) { if (S.fd) await scan(); else S.fdT = await call('fdTarget'); S.fdPlan = null; S.fdDone = null; S.fdChecked = null; S.fdLast = `Undone in ${h ? h.name : 'the project'}: ${r.restored} files are back as they were.`; } }
        } catch (e) { toast(e.message, true); } finally { S.busy = false; render(); }
        break;
      }
      case 'fdOpen': call('fdOpen', { file: b.dataset.file, line: Number(b.dataset.line) }).catch((e) => toast(e.message, true)); break;
      case 'fdMore': S.fdMore = { ...(S.fdMore || {}), [b.dataset.rule]: !(S.fdMore || {})[b.dataset.rule] }; render(); break;
      case 'fdDrop': S.fdPlan = null; render(); break;
      case 'fdCompare': call('reviewDiff', { id: S.fdDone && S.fdDone.reviewId, path: b.dataset.path }).catch((e) => toast(e.message, true)); break;
      case 'createClient': {
        const name = $('#newClientName').value.trim();
        if (!name) { toast('Please type a client name first.', true); return; }
        await act(async () => { S.state = await call('createClient', { name }); }, `Client "${name}" added. Next: upload your existing automation project, or skip it.`); break;
      }
      case 'addProject': editClient((c) => c.projects.push({ name: '', apps: [{}] })); break;
      case 'removeProject': editClient((c) => c.projects.splice(i, 1)); break;
      case 'addApp': editClient((c) => c.projects[i].apps.push({})); break;
      case 'removeApp': editClient((c) => c.projects[i].apps.splice(j, 1)); break;
      case 'addEnv': editClient((c) => c.environments.push({ name: '', notes: '', secrets: {} })); break;
      case 'removeEnv': editClient((c) => c.environments.splice(i, 1)); break;
      case 'addSecret': editClient((c) => { const s = c.environments[i].secrets || {}; s[`SECRET_${Object.keys(s).length + 1}`] = 'env:'; c.environments[i].secrets = s; }); break;
      case 'removeSecret': editClient((c) => { const k = Object.keys(c.environments[i].secrets)[j]; delete c.environments[i].secrets[k]; }); break;
      case 'archiveClient': await act(async () => { const r = await call('archiveClient'); if (r.cancelled) return; S.state = r.state; S.cases = null; S.locs = null; S.runs = null; S.dash = null; toast(`${r.name} was removed. Its settings are kept in ${r.archived} — move that folder back into "clients" to restore it.`); }); break;
      case 'saveClient': { const client = readClientForm(); await act(async () => { S.state = await call('updateClient', { client }); S.dirty = false; }, 'Saved.'); break; }
      case 'uploadFolder': case 'uploadZip':
        await act(async () => { const r = await call('uploadFramework', { kind: a === 'uploadZip' ? 'zip' : 'folder' }); S.state = r.state; S.style = null; loadStyle(); if (!r.cancelled) toast(`Done — Scenario ${S.state.scan.assessment.scenario}. Scroll down to see what was found.`); }); break;
      case 'rescan': await act(async () => { S.state = (await call('rescan')).state; S.style = null; loadStyle(); }, 'Read again — results updated.'); break;
      case 'openScan': call('openFile', { which: 'scan' }); break;
      case 'openProfile': call('openFile', { which: 'profile' }); break;
      case 'refreshCopilot': S.copilot = null; render(); loadCopilot(); break;
      case 'testModel': await act(async () => { S.lastAi = await call('copilotTest', { modelId: b.dataset.id }); }, 'Copilot answered — see "Last answer" below.'); break;
      case 'probe': await act(async () => { const r = await call('copilotProbe', { modelId: b.dataset.id }); S.copilot = await call('copilotStatus');
        toast(r.ok ? 'This model can read screenshots.' : `This model cannot read screenshots (${r.detail}). The agent will send it text only.`, !r.ok); }); break;
      case 'checkLf': {
        const url = $('#lfUrl').value.trim();
        await act(async () => {
          S.lf = await call('checkLocatorForge', { url });
          if (S.lf.url && /^https?:\/\//.test(S.lf.url)) S.state = await call('updateClient', { client: { ...S.state.client, locatorForge: { url: S.lf.url } } });
        });
        break;
      }
      // ---- setup + framework creation
      case 'doctor': S.doctor = null; render(); await loadDoctor(); break;
      case 'tool': await act(async () => {
        const r = await call('toolAction', { action: b.dataset.tool });
        if (r && r.checks) { S.doctor = r; toast('Done — downloaded and verified.'); } else toast(`Opened the "${r.terminal}" terminal. When it has finished, press "check again".`);
      }); break;
      case 'createFramework': await act(async () => {
        const r = await call('createFramework', { clientId: S.state.activeClientId }); if (r.cancelled) return;
        S.created = r; S.state = r.state;
        toast(r.compile.ran ? (r.compile.ok ? 'New project created and it compiles.' : 'Project created, but it did not compile — see the details.') : 'Project created. Install Maven (Computer setup) to check it compiles.', r.compile.ran && !r.compile.ok);
      }); break;
      case 'tunnelTest': await act(async () => {
        const r = await call('tunnelTest');
        toast(r.none ? 'This project does not use a tunnel.' : `The tunnel "${r.name}" connected in ${r.seconds} s and was stopped again. Its log: ${r.log}`);
      }); break;
      case 'replicateTo': await act(async () => {
        const sourceId = S.state.activeClientId; const to = $('#replTo').value;
        S.state = await call('selectClient', { id: to });
        S.locs = null; S.gen = null; S.runPlan = null; S.run = null; S.cases = null;
        const r = await call('createFrameworkFrom', { sourceId, clientId: to }); if (r.cancelled) { render(); return; }
        S.copied = r; S.state = r.state;
        toast(r.compile.ran ? (r.compile.ok ? `${S.state.client.name}'s project was created from ${r.from} and it compiles.` : 'Project created, but it did not compile — see the details.') : 'Project created. Install Maven (Computer setup) to check it compiles.', r.compile.ran && !r.compile.ok);
      }); break;
      case 'locScreen': { const sc = b.dataset.sc; const o = S.locOpen || (S.locOpen = new Set()); if (o.has(sc)) o.delete(sc); else o.add(sc); render(); } break;
      case 'createFrameworkFrom': await act(async () => {
        const r = await call('createFrameworkFrom', { sourceId: $('#copyFrom').value, clientId: S.state.activeClientId }); if (r.cancelled) return;
        S.copied = r; S.state = r.state;
        toast(r.compile.ran ? (r.compile.ok ? `Project created from ${r.from} and it compiles.` : 'Project created, but it did not compile — see the details.') : 'Project created. Install Maven (Computer setup) to check it compiles.', r.compile.ran && !r.compile.ok);
      }); break;
      case 'rulesChoose': case 'rulesReset': await act(async () => { const r = await call('frameworkChooseRules', { reset: b.dataset.act === 'rulesReset' }); if (r.cancelled) return; S.rules = r; toast(`Copilot will use ${r.files.length} rules file(s).`); }); break;
      case 'frameworkAddHealing': await act(async () => {
        const r = await call('frameworkAddHealing'); if (r.cancelled) return; S.state = await call('getState');
        toast(r.patched.length ? `Self-healing added: ${r.patched.length} change(s), backups kept (.agent-backup).${r.skipped.length ? ` Not added: ${r.skipped.join('; ')}` : ''}` : `Nothing changed: ${r.skipped.join('; ')}`, !r.patched.length);
      }); break;
      case 'genCopilotReview': { const fp = b.dataset.path;
        await act(async () => { const r = await call('genCopilotReview', { path: fp }); (S.review = S.review || {})[fp] = r; toast(r.findings.length ? `Copilot: ${r.findings.length} suggestion(s) — see under the file.` : 'Copilot found nothing to change.'); }); break; }
      case 'runCopilotExplain': { const rid = b.dataset.id;
        await act(async () => { const r = await call('runCopilotExplain', { id: rid }); (S.explain = S.explain || {})[rid] = r; }); break; }
      case 'healCalibrate': await act(async () => { S.calib = (await call('healingCalibrate')).report; }); break;
      case 'openFramework': call('openFolderInVsCode', { which: 'framework' }).catch((e) => toast(e.message, true)); break;
      // ---- generate scripts
      case 'genSelAll': S.cases.cases.filter((x) => !S.gen.cat || (x.categories || []).includes(S.gen.cat)).forEach((x) => S.gen.sel.add(x.key)); render(); break;
      case 'genSelNone': S.gen.sel.clear(); render(); break;
      case 'genAnalyze': await act(async () => { const r = await call('genAnalyze', { keys: [...S.gen.sel] }); S.gen.analyses = r.analyses; S.gen.login = r.login; S.gen.preview = null; S.gen.result = null; }); break;
      case 'genLogin': { const k = b.dataset.key; const answer = { user: $(`#lu-${CSS.escape(k)}`).value, secret: $(`#ls-${CSS.escape(k)}`).value };
        await act(async () => { await call('genAnswer', { key: k, kind: 'login', answer }); const r = await call('genAnalyze', { keys: S.gen.analyses.map((x) => x.key) }); S.gen.analyses = r.analyses; S.gen.login = r.login; S.gen.preview = null; }, 'Login saved for all test cases of this client.'); break; }
      case 'genAns': case 'genUseSugg': {
        const k = b.dataset.key; const qid = b.dataset.qid;
        const answer = a === 'genUseSugg' ? b.dataset.sentence : $(`#ans-${CSS.escape(k)}-${CSS.escape(qid)}`).value;
        const kind = a === 'genUseSugg' ? 'step' : b.dataset.kind;
        await act(async () => {
          const scope = b.dataset.scope || '';
          const upd = await call('genAnswer', { key: k, qid, answer, kind, scope });
          if (kind === 'secret' || scope === 'client') { const r = await call('genAnalyze', { keys: S.gen.analyses.map((x) => x.key) }); S.gen.analyses = r.analyses; } else S.gen.analyses = S.gen.analyses.map((x) => (x.key === k ? upd : x));
          S.gen.preview = null;
        }, 'Answer saved.'); break;
      }
      case 'genCopilot': { const k = b.dataset.key;
        await act(async () => { const r = await call('genAskCopilot', { key: k }); S.gen.sugg = { ...(S.gen.sugg || {}), [k]: r };
          toast(r.nothingToAsk ? 'Nothing unclear to ask about.' : r.suggestions.length ? `Copilot suggested ${r.suggestions.length} answer(s). Press "Use this" to accept one.` : 'Copilot had no usable suggestion. Please answer yourself.'); }); break; }
      case 'genConfirm': { const k = b.dataset.key;
        await act(async () => { const upd = await call('genLink', { key: k, target: b.dataset.target, elementKey: b.dataset.el }); S.gen.analyses = S.gen.analyses.map((x) => (x.key === k ? upd : x)); S.gen.preview = null; }); break; }
      case 'genPickEl': { const k = b.dataset.key; const t = b.dataset.target; const el = (S.allEls || []).find((e) => e.key === b.dataset.el);
        await act(async () => { const upd = await call('genLink', { key: k, target: t, elementKey: b.dataset.el }); S.gen.analyses = S.gen.analyses.map((x) => (x.key === k ? upd : x)); S.gen.preview = null; if (S.gsq) delete S.gsq[`${k}|${t}`]; }, el ? `"${t}" is now ${el.name} (${el.screen}).` : 'Linked.'); break; }
      case 'genAddLoc': { const k = b.dataset.key; const t = b.dataset.target; const sfx = `${CSS.escape(k)}-${CSS.escape(t)}`;
        const strategy = $(`#ls-${sfx}`).value; const value = $(`#lv-${sfx}`).value.trim(); const screen = $(`#lc-${sfx}`).value.trim();
        if (!value) { toast('Type the locator value first, e.g. the accessibility id.', true); return; }
        await act(async () => { const upd = await call('genAddLocator', { key: k, target: t, name: t, screen, platform: 'both', strategy, value }); S.gen.analyses = S.gen.analyses.map((x) => (x.key === k ? upd : x)); S.gen.preview = null; S.locs = null; S.allEls = undefined; }, 'Locator added to the repository and linked.'); break; }
      case 'teamSave': await act(async () => { S.team = await call('teamIntegrationSave', { merge: $('#teamMerge').checked, suiteFile: $('#teamSuite').value }); }, 'Saved.'); break;
      case 'genPreview': await act(async () => { try { S.team = await call('teamIntegrationInfo'); } catch { S.team = null; } S.gen.preview = await call('genPreview', { keys: S.gen.analyses.map((x) => x.key) }); S.gen.result = null; }); break;
      case 'genReset': await act(async () => { const r = await call('generatedReset'); if (r.cancelled) return; S.gen.preview = null; S.gen.result = null; S.cases = await call('casesList');
        toast(`Started over: ${r.deleted.length} generated file(s) removed, ${r.restored.length} properties file(s) restored, ${r.casesReset} case(s) back to "not automated".${r.keptEdited.length || r.keptChanged.length ? ` Kept because a person changed them: ${[...r.keptEdited, ...r.keptChanged].slice(0, 5).join(', ')}` : ''}`); }); break;
      case 'genWrite': await act(async () => { S.gen.result = await call('genWrite'); S.gen.preview = null; S.cases = await call('casesList'); },
        'Done — see the result below.'); break;
      // ---- self-healing review
      case 'healReload': S.heal = null; render(); loadHeal(); break;
      case 'healShot': await act(async () => { S.healShots[b.dataset.file] = await call('healingShot', { file: b.dataset.shot }); }); break;
      case 'healApprove': case 'healReject': case 'healPick': {
        const decision = a === 'healReject' ? 'reject' : 'approve';
        const candidate = a === 'healPick' ? Number(b.dataset.i) : undefined;
        await act(async () => { await call('healingDecide', { file: b.dataset.file, decision, candidate }); S.heal = await call('healingList'); S.locs = null; },
          decision === 'reject' ? 'Rejected. Nothing was changed.' : 'Approved. The new locator is saved in the locator repository; the old one is marked broken.'); break;
      }
      // ---- LocatorForge upload
      case 'lfUpload': { const mode = $('#lfMode').value; S.lfMode = mode;
        await act(async () => { const r = await call('lfUpload', { mode }); if (!r.cancelled) S.lfRes = r; }); break; }
      case 'finderAnalyse': await act(async () => { const r = await call('finderAnalyse', { mode: $('#finderMode').value }); if (r.cancelled) return; S.finder = r; S.finderHits = null; S.finderScreen = null; S.finderQ = ''; }); break;
      case 'finderSearch': { S.finderQ = $('#finderQuery').value; await act(async () => { S.finderHits = await call('finderSearch', { query: S.finderQ }); }); break; }
      case 'finderScreen': { S.finderOpen = true; await act(async () => { ev.preventDefault(); S.finderScreen = await call('finderScreen', { id: b.dataset.id }); }); break; }
      case 'finderImport': await act(async () => { const r = await call('finderImport'); S.locs = null; toast(`${r.added} new way(s) to find elements added to the locator repository (${r.total - r.added - r.invalid} were already known).`); }); break;
      case 'finderExport': await act(async () => { const r = await call('finderExport', { format: b.dataset.format }); if (!r.cancelled) toast(`Downloaded: ${r.file}`); }); break;
      case 'locExport': await act(async () => { const r = await call('locatorsExport', { format: b.dataset.format }); if (!r.cancelled) toast(`Downloaded ${r.rows} locator(s): ${r.file}`); }); break;
      case 'lfImportCsv': await act(async () => { const r = await call('lfImportCsv', {}); if (r.cancelled) return; S.locs = null; toast(`${r.added} new locator(s) added from the CSV (${r.total - r.added} were already known${r.adjusted ? `, ${r.adjusted} XPath(s) adjusted` : ''}).`); }); break;
      case 'lfImport': await act(async () => { const r = await call('lfImport'); S.locs = null; toast(`${r.added} new locator(s) added (${r.total - r.added} were already known).`); }); break;
      // ---- screen analyzer
      case 'appInstall': { const x = b.dataset.i !== undefined && S.apps ? S.apps.apps[+b.dataset.i] : null;
        await act(async () => { const r = await call('screenInstall', { file: x ? x.file : null }); if (r.cancelled) return; if (r.apps && S.apps) S.apps.apps = r.apps;
          toast(`${r.package} ${r.versionName} installed on ${r.device}${r.opened ? ' and opened. Go to the screen you want, then press Capture.' : '. Open it on the device, then press Capture.'}`); }); break; }
      // ---- 0.10.29 App Lab
      case 'labOpen': await act(() => call('labOpen', { file: b.dataset.file })); break;
      case 'labStop': call('labStop').then(() => toast('Stopping after the current step…')).catch(() => {}); break;
      // (form values are read BEFORE act(): act re-renders the page, which would reset the fields)
      case 'labBugParse': { const text = $('#labBugText').value; const login = $('#labBugLogin').checked;
        await act(async () => { S.lab.bug = { ...(S.lab.bug || {}), text, login, parsed: null }; S.lab.bug.parsed = await call('labBugParse', { text }); }); break; }
      case 'labBugRun': { const text = $('#labBugText').value; const login = $('#labBugLogin').checked; const allowFinal = $('#labBugFinal').checked;
        S.lab.bug = { ...(S.lab.bug || {}), text, login }; S.labRunning = true;
        await act(async () => { const r = await call('labBugRun', { text, login, allowFinal }); if (r.cancelled) return; S.lab.bug.result = r; loadLab(); }); S.labRunning = false; break; }
      case 'labBugCase': await act(async () => { const r = await call('labBugToCase', { dir: b.dataset.dir }); S.cases = null; toast(`Added the regression test ${r.id} to Test cases. Generate its script on the Generate scripts page.`); }); break;
      case 'labCompare': { const oldDir = $('#labOld').value; const newDir = $('#labNew').value;
        await act(async () => { S.lab.cmp = await call('labCompare', { oldDir, newDir }); S.lab.cmpSel = [oldDir, newDir]; loadLab(); }); break; }
      case 'labHeal': { const keys = [...document.querySelectorAll('[data-heal]')].filter((x) => x.checked).map((x) => x.dataset.heal); if (!keys.length) { toast('Tick the fixes to add first.', true); break; }
        await act(async () => { const r = await call('labHealApply', { dir: b.dataset.dir, keys }); S.locs = null; toast(`${r.added} locator(s) added to the repository.`); }); break; }
      case 'labDrafts': { const ids = [...document.querySelectorAll('[data-draft]')].filter((x) => x.checked).map((x) => x.dataset.draft); if (!ids.length) { toast('Tick the drafts to add first.', true); break; }
        await act(async () => { const r = await call('labDraftsAdd', { dir: b.dataset.dir, ids }); S.cases = null; toast(`Added ${r.added.length} draft test case(s): ${r.added.join(', ')}.`); }); break; }
      case 'labHunt': { const minutes = $('#labHuntMin').value; const seed = $('#labHuntSeed').value.trim(); const login = $('#labHuntLogin').checked; const network = $('#labHuntNet').checked;
        S.lab.huntMin = minutes; S.labRunning = true;
        await act(async () => { S.lab.hunt = await call('labHunt', { minutes, seed, login, network }); loadLab(); }); S.labRunning = false; break; }
      case 'labNetwork': { const a = { caseKey: $('#labNetCase').value, dropAt: $('#labNetAt').value, seconds: $('#labNetSec').value, login: $('#labNetLogin').checked, allowFinal: $('#labNetFinal').checked };
        S.lab.netSel = a.caseKey; S.labRunning = true;
        await act(async () => { const r = await call('labNetwork', a); if (r.cancelled) return; S.lab.net = r; loadLab(); }); S.labRunning = false; break; }
      case 'labLang': { const dir = $('#labLangDir').value; const lang = $('#labLangCode').value;
        await act(async () => { S.lab.lang = await call('labLanguage', { dir, lang }); S.lab.langSel = [dir, lang]; loadLab(); }); break; }
      case 'elTap': await devAction({ kind: 'tap', index: +b.dataset.i }); break;
      // 0.10.29: while recording, a check that an element is shown (no device action)
      case 'elCheck': await act(async () => {
        const e = S.cap && S.cap.elements.find((x) => x.index === +b.dataset.i);
        const r = await call('screenAction', { kind: 'check', index: +b.dataset.i, screen: ($('#capScreen') && $('#capScreen').value.trim()) || S.capScreen || '', name: e ? (e.label || ((S.capAi && S.capAi.names[e.index]) || '')) : '' });
        S.rec = r.recording || S.rec;
      }, 'Check added.'); break;
      case 'recStartNew': { const title = ($('#recNewTitle') && $('#recNewTitle').value.trim()) || '';
        if (!title) { toast('Give the new test a name first, e.g. "Send money to a saved contact".', true); return; }
        toast('Getting the device ready: the emulator, Appium and the app are started when needed (the first time takes 1–3 minutes)…');
        await act(async () => {
          const cloud = S.scrSrc === 'cloud';
          S.rec = await call('recordStart', { newCase: title, cloud }); S.recCases = null;
          S.cap = await call('screenCapture', { cloud }); S.capAi = null; S.capSel = new Set(S.cap.elements.filter((e) => e.label && e.locators.some((l) => l.unique)).map((e) => e.index));
          if (!S.capScreenFixed) S.capScreen = (S.cap.device.currentActivity || '').replace(/^.*\./, '').replace(/Activity$/, '') || '';
        }, 'Recording a new test. Use the app below like a tester: tap, type, Back, Scroll — and press "✓ check it is shown" next to what should appear.'); break; }
      case 'shotTap': { const r = b.getBoundingClientRect(); const k = b.naturalWidth / r.width;
        await devAction({ kind: 'tap', x: Math.round((ev.clientX - r.left) * k), y: Math.round((ev.clientY - r.top) * k) }); break; }
      case 'devType': { const t = $('#devText').value; if (!t) { toast('Type something first.', true); return; } await devAction({ kind: 'type', text: t }); const i = $('#devText'); if (i) i.value = ''; break; }
      case 'devKey': await devAction({ kind: b.dataset.k }); break;
      case 'cloudScrStart': await act(async () => {
        const r = await call('screenCloudStart'); if (r.cancelled) return;
        S.cloudScr = r.info; S.cap = r.cap; S.capAi = null; S.capSel = new Set(S.cap.elements.filter((e) => e.label && e.locators.some((l) => l.unique)).map((e) => e.index));
        if (!S.capScreenFixed) S.capScreen = (S.cap.device.currentActivity || '').replace(/^.*\./, '').replace(/Activity$/, '') || '';
      }, 'The cloud phone is open. Move to the screen you want, then capture it.'); break;
      case 'capFor': {
        // 0.10.17: the analyzer knows which elements the tests need on this screen, links them on Save and comes back here
        const sc = b.dataset.sc; const un = ((S.gen && S.gen.preview && S.gen.preview.unresolved) || []).filter((u) => (u.screen || 'App') === sc);
        S.capNeed = { screen: sc, items: un.map((u) => ({ caseKey: u.caseKey, target: u.target })), pick: {} };
        S.capScreen = sc; S.capScreenFixed = true; S.cap = null; go('screen');
        toast(`Open the app at the "${sc}" screen, then press Capture. The agent then shows which captured element each test needs.`); break;
      }
      case 'capNeedCancel': S.capNeed = null; render(); break;
      case 'recStart': { const k = $('#recCase') && $('#recCase').value; if (!k) { toast('Choose the test case to record first.', true); return; }
        // 0.10.18: Record starts the emulator, Appium and the app by itself, then shows the screen to start from
        toast('Getting the device ready: the emulator, Appium and the app are started when needed (the first time takes 1–3 minutes)…');
        await act(async () => {
          const cloud = S.scrSrc === 'cloud';
          S.rec = await call('recordStart', { caseKey: k, cloud });
          S.cap = await call('screenCapture', { cloud }); S.capAi = null; S.capSel = new Set(S.cap.elements.filter((e) => e.label && e.locators.some((l) => l.unique)).map((e) => e.index));
          if (!S.capScreenFixed) S.capScreen = (S.cap.device.currentActivity || '').replace(/^.*\./, '').replace(/Activity$/, '') || '';
        }, 'Recording. The app is on the screen below: tap elements (in the list or on the screenshot), type, Back, Enter, Scroll — each action is a step.'); break; }
      case 'recDrop': await act(async () => { S.rec = await call('recordDrop', { i: +b.dataset.i }); }); break;
      case 'recDiscard': await act(async () => { S.rec = await call('recordDiscard'); }, 'Recording discarded.'); break;
      case 'recClear': await act(async () => { await call('recordClear', { caseKey: b.dataset.key }); S.recCases = null; }, 'The test case uses its own steps again.'); break;
      case 'recStop':
        if (!S.rec || !S.rec.steps.some((x) => !x.skipped)) { await act(async () => { S.rec = await call('recordDiscard'); }, 'Recording stopped. No steps were recorded, so the test case keeps its own steps.'); break; }
        // steps were recorded: falls through to saving them
        // eslint-disable-next-line no-fallthrough
      case 'recSave': await act(async () => {
        const r = await call('recordSave'); S.rec = null; S.recCases = null; S.locs = null; S.allEls = undefined;
        // straight to Generate with that test case, analysed and previewed
        S.gen = { sel: new Set([r.caseKey]) }; go('generator');
        const an = await call('genAnalyze', { keys: [r.caseKey] }); S.gen.analyses = an.analyses; S.gen.login = an.login;
        S.gen.preview = await call('genPreview', { keys: [r.caseKey] });
        const c = S.gen.preview.cases.find((x) => x.key === r.caseKey);
        toast(`${r.steps} recorded step(s) are now the steps of ${r.caseId} (${r.saved} locator(s) saved).${r.secretsToAnswer.length ? ` Answer the value of ${r.secretsToAnswer.join(', ')} as env:NAME below.` : ''} ${c ? (c.draft ? `Still DRAFT: ${c.reasons.join('; ')}` : 'The script is ready - press Write to save it in the project.') : ''}`);
      }); break;
      case 'runWatch': await act(async () => { await call('runWatch'); }); break;
      case 'tdAdd': (S.tdRows = S.tdRows || []).push({ key: '', value: '' }); S.tdOpen = true; render(); break;
      case 'tdDel': S.tdRows.splice(+b.dataset.i, 1); S.tdOpen = true; render(); break;
      case 'tdSave': S.tdOpen = true; await act(async () => { const r = await call('testDataSave', { rows: S.tdRows }); S.td = r; S.tdRows = Object.entries(r.values).map(([key, value]) => ({ key, value })); S.gen = null; }, 'Test data saved. Generate the scripts again to use it.'); break;
      case 'cloudScrStop': await act(async () => { S.cloudScr = await call('screenCloudStop'); }, 'The cloud phone was stopped.'); break;
      case 'appsFolder': await act(async () => { await call('screenAppsFolder'); }); break;
      case 'appsRefresh': await act(async () => { S.apps = await call('screenApps'); }); break;
      case 'capture': await act(async () => {
        S.cap = await call('screenCapture', { cloud: S.scrSrc === 'cloud' }); S.capAi = null; S.capSel = new Set(S.cap.elements.filter((e) => e.label && e.locators.some((l) => l.unique)).map((e) => e.index));
        if (!S.capScreen) S.capScreen = (S.cap.device.currentActivity || '').replace(/^.*\./, '').replace(/Activity$/, '') || '';
      }, 'Screen captured.'); break;
      case 'capAll': S.cap.elements.forEach((e) => S.capSel.add(e.index)); render(); break;
      case 'capNone': S.capSel.clear(); render(); break;
      case 'capSave': {
        const screen = $('#capScreen').value.trim();
        if (!screen) { toast('Please give this screen a name first, e.g. "Login".', true); return; }
        S.capScreen = screen; S.capScreenFixed = false;
        // 0.10.17: elements the tests need (from "Capture this screen") are saved and linked to them, even when not ticked
        const need = S.capNeed ? needPicks() : [];
        const want = new Set([...S.capSel, ...need.map((x) => x.index)]);
        const items = S.cap.elements.filter((e) => want.has(e.index)).map((e) => ({ index: e.index, name: e.label || ((S.capAi && S.capAi.names[e.index]) || '') || (need.find((x) => x.index === e.index) || {}).target || '', screen, locators: e.locators }));
        if (!items.length) { toast('Tick at least one element.', true); return; }
        await act(async () => {
          const r = await call('screenSave', { items, links: need });
          S.locs = null; S.allEls = undefined;
          let msg = `${r.added} locator(s) saved for ${items.length} element(s) on "${screen}".`;
          if (S.capNeed && S.gen && S.gen.analyses) {
            // back to Generate: the tests that waited for this screen are understood and previewed again
            S.capNeed = null; go('generator');
            const an = await call('genAnalyze', { keys: S.gen.analyses.map((x) => x.key) }); S.gen.analyses = an.analyses; S.gen.login = an.login;
            S.gen.preview = await call('genPreview', { keys: S.gen.analyses.map((x) => x.key) }); S.gen.result = null;
            const still = (S.gen.preview.unresolved || []).filter((u) => (u.screen || 'App') === screen).length;
            msg += ` ${r.linked.length} element(s) linked to the tests.${r.notLinked.length ? ` Not linked (no unique locator): ${r.notLinked.join(', ')}.` : ''} Previewed again: ${S.gen.preview.cases.filter((c) => !c.draft).length} ready, ${S.gen.preview.cases.filter((c) => c.draft).length} draft${still ? `, ${still} element(s) of "${screen}" still missing` : ''}. Press "Write to the project" to save the scripts.`;
          } else if (r.linked.length) msg += ` ${r.linked.length} element(s) linked to the tests.`;
          toast(msg);
        });
        break;
      }
      // ---- locator repository
      case 'styleSave': await act(async () => { S.style = await call('styleSave', { loginStatement: $('#styLogin').value, testsPackage: $('#styPkg').value, defaultGroup: $('#styGroup') ? $('#styGroup').value : undefined }); }, 'Saved. The next preview uses it.'); break;
      case 'runRecheck': S.runPlan = null; render(); loadRunPlan(); break;
      // ---- cloud devices
      case 'cloudSave': {
        const d = cloudDraft(); const accessKey = $('#clKey').value;
        await act(async () => {
          const r = await call('cloudSave', { provider: d.clProv || 'lambdatest', username: d.clUser, accessKey, region: d.clRegion, build: d.clBuild });
          S.cloudCheck = r.check; S.cloud = { ...S.cloud, ...r }; S.cloudDraft = {}; S.runPlan = null;
          toast(r.check.ok ? `${r.check.message} Next: choose a phone.` : r.check.message, !r.check.ok);
        }); break; }
      case 'cloudCheck': await act(async () => { S.cloudCheck = await call('cloudCheck'); toast(S.cloudCheck.message, !S.cloudCheck.ok); }); break;
      case 'cloudForget': await act(async () => { const r = await call('cloudForget'); S.cloud = { ...S.cloud, ...r, provider: undefined }; S.cloudCheck = null; S.cloudDevs = null; S.cloudDraft = {}; S.runPlan = null; }, 'Cloud login removed (also from secure storage).'); break;
      case 'cloudDashboard': call('cloudDashboard').catch((e) => toast(e.message, true)); break;
      case 'cloudDevices': await act(async () => { cloudDraft(); S.cloudDevs = await call('cloudDevices'); }, 'Device list loaded — pick one below.'); break;
      case 'cloudSetDevice': {
        const d = cloudDraft();
        await act(async () => { const r = await call('cloudSetDevice', { device: { name: d.clDev, platform: d.clPlat || 'android', version: d.clVer, real: d.clReal !== false } }); S.cloud = { ...S.cloud, ...r }; S.cloudDraft = { clProv: d.clProv }; S.runPlan = null; }, 'Phone saved. Next: upload your app.'); break; }
      case 'cloudUpload': await act(async () => { const r = await call('cloudUpload'); if (r.cancelled) return; S.cloud = { ...S.cloud, ...r }; S.runPlan = null; toast(`Uploaded. App id: ${r.uploaded.appId}. You can now run tests on the cloud.`); }); break;
      case 'cloudSetApp': {
        const d = cloudDraft();
        await act(async () => { const r = await call('cloudSetApp', { platform: d.clAppPlat, appId: d.clAppId }); S.cloud = { ...S.cloud, ...r }; S.cloudDraft.clAppId = ''; S.runPlan = null; }, 'App id saved.'); break; }
      case 'otpSave': {
        const d = cloudDraft(); d.otpUrl = $('#otpUrl').value; d.otpField = $('#otpField') ? $('#otpField').value : 'otp';
        await act(async () => { const r = await call('otpSave', { url: d.otpUrl, field: d.otpField }); S.state = await call('getState'); delete d.otpUrl; delete d.otpField; toast(r.otp ? 'OTP link saved.' : 'OTP link removed.'); }); break; }
      case 'otpTest': await act(async () => { const r = await call('otpTest'); toast(r.message); }); break;
      case 'cloudExplore': {
        const depth = $('#exDepth').value;
        await act(async () => { S.explore = await call('cloudExplore', { maxDepth: Number(depth) }); S.exNames = {}; S.exEls = {}; toast(`${S.explore.screens.length} screen(s) recorded. Check the names, then add them to the locator repository.`); }); break; }
      case 'exploreOpen': await act(async () => { const r = await call('exploreOpen', {}); if (r.cancelled) return; S.explore = r; S.exNames = {}; S.exEls = {}; toast(`${r.screens.length} recorded screen(s) opened. Check the names, then add them to the locator repository.`); }); break;
      case 'flowRecordFile': await act(async () => { const r = await call('flowRecordFile', {}); if (r.cancelled) return; S.explore = r; S.exNames = {}; S.exEls = {}; toast(`"${r.flow}": ${r.screens.length} screen(s) recorded. Check the names, then add them to the locator repository.`); }); break;
      case 'exploreNamesFile': await act(async () => { const r = await call('exploreNamesFile', {}); if (r.cancelled) return; S.exNames = r.screens; S.exEls = r.elements;
        toast(`Names filled in for ${r.named} screen(s) from ${r.file.split(/[\\/]/).pop()}. Elements it does not name are skipped. Check them, then press "Add to the locator repository".`); }); break;
      case 'statusReport': await act(async () => { const r = await call('statusReport'); toast(`AUTOMATION_STATUS.md written: ${r.ready} ready, ${r.drafts} draft, ${r.cannot} cannot be automated.`); }); break;
      case 'exploreSave': {
        document.querySelectorAll('[data-exname]').forEach((el) => { (S.exNames = S.exNames || {})[el.dataset.exname] = el.value.trim(); });
        S.exEls = S.exEls || {}; document.querySelectorAll('[data-exel]').forEach((el) => { (S.exEls[el.dataset.exel] = S.exEls[el.dataset.exel] || {})[el.dataset.exlabel] = el.value.trim(); });
        await act(async () => { const r = await call('exploreSave', { screens: S.explore.screens.map((s) => S.exNames[s.i] || s.name), elements: S.exEls }); S.explore.saved = r; S.locs = null;
          toast(`${r.added} locator(s) added for ${r.elements} element(s) on ${r.screens} screen(s)${r.skipped ? `, ${r.skipped} skipped` : ''}. Existing ones were kept. Next: Generate scripts.`); }); break; }
      case 'runSelAll': S.runPlan.automated.forEach((x) => S.run.sel.add(x.key)); render(); break;
      case 'runSelNone': S.run.sel.clear(); render(); break;
      case 'runTab': S.run.mode = b.dataset.mode; S.runNeedsConfirm = null; render(); break;
      case 'runModsAll': S.run.mods = null; render(); break;
      case 'runModsNone': S.run.mods = new Set(); render(); break;
      case 'runTestsNone': S.run.tsel.clear(); render(); break;
      case 'runOpenTest': await call('runOpenTest', { file: b.dataset.file, line: Number(b.dataset.line) }).then((r) => toast(`Opened ${r.file} at line ${r.line}.`)).catch((e) => toast(e.message, true)); break;
      case 'runOpenCase': go('cases'); S.caseDetail = await call('caseDetail', { key: b.dataset.key }).catch((e) => { toast(e.message, true); return null; }); render(); window.scrollTo(0, 0); break;
      case 'runOne': // ▷ next to a module, class or test: choose just that, then run
        if (b.dataset.kind === 'module') { S.run.mode = 'suite'; S.run.mods = new Set([b.dataset.val]); }
        else if (b.dataset.kind === 'class') { const c = (S.runPlan.projectTests || []).find((x) => x.cls === b.dataset.val); S.run.mode = 'tests'; S.run.tsel = new Set(c ? c.methods.filter((m) => m.enabled || S.runPlan.draftsRunnable).map((m) => `${c.cls}#${m.name}`) : []); }
        else { S.run.mode = 'tests'; S.run.tsel = new Set([b.dataset.val]); }
        S.runNeedsConfirm = null; // falls through to start the run
      // eslint-disable-next-line no-fallthrough
      case 'runStart': {
        const R = S.run; document.querySelectorAll('[data-rprop]').forEach((el) => { R.props[el.dataset.rprop] = el.value; });
        const confirmSensitive = !!($('#runConfirm') && $('#runConfirm').checked);
        const cur = (S.runPlan.suites || []).find((x) => x.file === R.suite);
        await act(async () => {
          try {
            const r = await call('runStart', { mode: R.mode, suiteFile: R.suite, modules: R.mode === 'suite' && R.mods && cur ? cur.modules.map((m) => m.name).filter((n) => R.mods.has(n)) : undefined, tests: R.mode === 'tests' ? [...R.tsel] : undefined, caseKeys: [...R.sel], props: R.props, confirmSensitive, target: R.target });
            S.runNeedsConfirm = null; S.runLog = []; S.runCommand = r.command; S.runActive = r.id; S.runs = null; S.dash = null;
          } catch (e) { if (/I confirm/.test(e.message)) { S.runNeedsConfirm = e.message; return; } throw e; }
        }); break; }
      case 'genTry': await act(async () => {
          try { const r = await call('genTry', { test: b.dataset.test }); S.runLog = []; S.runCommand = r.command; S.runActive = r.id; S.runs = null; S.dash = null; S.runDetail = null; S.runPlan = null; go('execution'); }
          catch (e) { if (/I confirm/.test(e.message)) { toast(`${e.message} Open "Run tests", tick it there and run it.`, true); return; } throw e; }
        }, 'Running the test…'); break;
      case 'fixSuggest': await act(async () => { const k = `${b.dataset.id}|${b.dataset.test}`; S.fix = { ...(S.fix || {}), [k]: await call('runFixSuggest', { id: b.dataset.id, test: b.dataset.test }) }; }); break;
      case 'fixApply': await act(async () => { const r = await call('runFixApply', { id: b.dataset.id, test: b.dataset.test, index: Number(b.dataset.i) }); S.locs = null; toast(`${r.added} locator(s) added for "${r.name}". Open Generate scripts, press Preview and Write again, then Try it now.`); }); break;
      case 'jiraBug': await act(async () => {
          const k = `${b.dataset.id}|${b.dataset.test}`;
          if ((S.jira || {}).ready) { const r = await call('jiraBug', { id: b.dataset.id, test: b.dataset.test, create: true }); if (r.key) { toast(`Jira bug ${r.key} created.`); S.runDetail = await call('runDetail', { id: b.dataset.id }); } }
          else { const r = await call('jiraBug', { id: b.dataset.id, test: b.dataset.test }); S.bugText = { ...(S.bugText || {}), [k]: r.plain }; }
        }); break;
      case 'jiraSave': { const a = { site: $('#jiraSite').value, email: $('#jiraEmail').value, project: $('#jiraProject').value, issueType: $('#jiraType').value, labels: $('#jiraLabels').value, token: $('#jiraToken').value };
        await act(async () => { const r = await call('jiraSave', a); S.jira = await call('jiraGet'); toast(`Jira connected: ${r.project}.`); }); break; }
      case 'runMatrix': { const text = $('#runDevices').value; S.runDevices = text;
        const devices = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [name, version] = l.split(','); return { name: name.trim(), version: (version || '').trim() }; });
        const R = S.run; document.querySelectorAll('[data-rprop]').forEach((el) => { R.props[el.dataset.rprop] = el.value; });
        const cur = (S.runPlan.suites || []).find((x) => x.file === R.suite); const first = (S.runPlan.cloud || {}).device || null;
        await act(async () => {
          const r = await call('runMatrix', { devices: first && first.name ? [first, ...devices] : devices, mode: R.mode, suiteFile: R.suite, modules: R.mode === 'suite' && R.mods && cur ? cur.modules.map((m) => m.name).filter((n) => R.mods.has(n)) : undefined, tests: R.mode === 'tests' ? [...R.tsel] : undefined, caseKeys: [...R.sel], props: R.props, confirmSensitive: !!($('#runConfirm') && $('#runConfirm').checked) });
          S.runLog = []; S.runCommand = r.command; S.runActive = r.id; S.runs = null; S.dash = null; S.matrix = undefined;
        }, 'Running on the first device…'); break; }
      case 'ciPreview': await act(async () => { S.ci = await call('ciPreview'); }); break;
      case 'runVideo': call('runVideo', { id: b.dataset.id, test: b.dataset.test }).then(() => toast('The video opened in your browser (LambdaTest keeps it for 30 days).')).catch((e) => toast(e.message, true)); break;
      case 'ciAdd': await act(async () => { const r = await call('ciAdd', { kind: b.dataset.kind }); if (r.file) toast(`Written: ${r.file}`); }); break;
      case 'demoCreate': await act(async () => { const r = await call('demoCreate'); S.state = await call('getState'); toast(`"${r.name}" created with ${r.cases} test cases. Next: Automation framework → create a standard framework.`); go('home'); }); break;
      case 'diagnostics': await act(async () => { const r = await call('diagnostics'); toast(`Diagnostics file written: ${r.file}`); }); break;
      case 'runRetry': await act(async () => {
          const confirmSensitive = !!($('#runConfirm') && $('#runConfirm').checked);
          try {
            const r = await call('runRetryFailed', { id: b.dataset.id, confirmSensitive });
            S.runNeedsConfirm = null; S.runLog = []; S.runCommand = r.command; S.runActive = r.id; S.runs = null; S.dash = null; S.runDetail = null; S.runPlan = null; go('execution');
          } catch (e) { if (/I confirm/.test(e.message)) { toast(`${e.message} Open "Run tests", tick it there, and run them again.`, true); return; } throw e; }
        }, 'Running the failed tests again…'); break;
      case 'aiLimits': await call('openSettings', { query: 'mobileAgent.ai' }); break;
      case 'clearAiCache': await act(async () => { await call('copilotClearCache'); S.copilot = await call('copilotStatus'); }, 'Remembered answers forgotten.'); break;
      case 'runStop': await act(async () => { await call('runStop', { id: S.runActive || S.runPlan.running }); }, 'Stopping…'); break;
      case 'runOpen': S.runShot = null; await act(async () => { S.runDetail = await call('runDetail', { id: b.dataset.id }); }); break;
      case 'runArtifact': await act(async () => { const r = await call('runArtifact', { id: b.dataset.id, file: b.dataset.file }); if (r.image) S.runShot = r.image; }); break;
      case 'runReport': call('runReport', { id: b.dataset.id }).then(() => toast('The report opened in your browser.')).catch((e) => toast(e.message, true)); break;
      case 'runAllure': toast('Opening the Allure report…'); call('runAllure', { id: b.dataset.id }).catch((e) => toast(e.message, true)); break;
      case 'runLogOpen': call('runOpenLog', { id: b.dataset.id }).catch((e) => toast(e.message, true)); break;
      case 'dashReload': S.dash = null; render(); loadDash(); break;
      case 'capAi': await act(async () => { S.capAi = await call('screenAskCopilot', { useScreenshot: b.dataset.shot === '1' }); if (S.capAi.screen && !S.capScreen) S.capScreen = S.capAi.screen; }); break;
      case 'consentOn': await act(async () => { S.state = await call('setScreenshotConsent', { allow: true, confirmText: $('#consentText').value }); }, 'Allowed and recorded. You can withdraw it at any time.'); break;
      case 'consentOff': await act(async () => { S.state = await call('setScreenshotConsent', { allow: false }); }, 'Withdrawn. Screenshots will not be sent.'); break;
      case 'locImport': await act(async () => { const r = await call('locatorsImport'); S.locs = await call('locatorsList'); toast(`${r.added} new locator(s) added. Existing ones were kept.`); }); break;
      case 'locRemove': await act(async () => { await call('locatorRemove', { key: b.dataset.key, index: Number(b.dataset.i) }); S.locs = await call('locatorsList'); }, 'Removed. The change is kept in the history.'); break;
      // ---- import
      case 'impPick': await act(async () => { const r = await call('importPick'); if (!r.cancelled) { S.imp = r; S.impResult = null; } }); break;
      case 'impSuggest': await act(async () => { const r = await call('importSuggest'); S.imp = r;
        toast(r.aiApplied ? `Copilot guessed ${r.aiApplied} column(s). They are marked "Copilot guess" — please check them.` : 'Copilot had no further suggestions. You can pick the meanings yourself.'); }); break;
      case 'impCommit': case 'impKeepBoth': case 'impReplace': await act(async () => {
        const onClash = b.dataset.act === 'impKeepBoth' ? 'keep-both' : b.dataset.act === 'impReplace' ? 'replace' : undefined;
        const r = await call('importCommit', { onClash });
        if (r.needsChoice) { S.impClash = r; return; }   // same IDs from another file/sheet: the person chooses (MAA-003)
        S.impClash = null; S.impResult = r; S.imp = null; S.cases = null; S.state = await call('getState'); window.scrollTo(0, 0); toast('Import finished.');
      }); break;
      case 'impCancel': await call('importCancel'); S.imp = null; S.impClash = null; render(); break;
      // ---- test cases
      case 'caseOpen': S.caseEditing = null; S.caseDetail = await call('caseDetail', { key: b.dataset.key }).catch((e) => { toast(e.message, true); return null; }); render(); window.scrollTo(0, 0); break;
      case 'caseClose': S.caseDetail = null; S.caseEditing = null; render(); break;
      case 'caseEditOpen': S.caseEditing = b.dataset.key; S.ceDraft = {}; render(); break;
      case 'caseEditCancel': S.caseEditing = null; S.ceDraft = {}; render(); break;
      case 'caseEditSave': { const key = b.dataset.key; const fields = {};
        for (const k of S.caseDetail.editable || []) { const el = $(`#ce-${k}`); if (el) fields[k] = el.value; }
        const r = await act(() => call('caseEdit', { key, fields }));
        if (r) { S.caseDetail = r.detail; S.caseEditing = null; S.ceDraft = {}; S.cases = await call('casesList').catch(() => S.cases); toast(r.changed ? `Saved. ${key} now uses your version.` : 'Nothing was changed.'); render(); }
        break; }
      case 'caseRevert': { const r = await act(() => call('caseRevertEdit', { key: b.dataset.key }), "The file's version is used again.");
        if (r) { S.caseDetail = r; S.caseEditing = null; S.cases = await call('casesList').catch(() => S.cases); render(); } break; }
      case 'caseDataSave': { const key = b.dataset.key; const values = readData('cd');   // read before act() re-renders the form
        const r = await act(() => call('caseSetData', { keys: [key], values }), `Test data saved for ${key}. Generate the script again to use it.`);
        if (r) { S.caseDetail = await call('caseDetail', { key }).catch(() => S.caseDetail); S.cases = await call('casesList').catch(() => S.cases); render(); } break; }
      case 'pinShow': { const el = $(`#${b.dataset.for}`); if (el) el.type = b.checked ? 'text' : 'password'; break; }
      case 'dfShow': S.df.show = b.checked; render(); break;
      case 'dfDel': { const k = b.dataset.key; if (S.df.del.has(k)) S.df.del.delete(k); else S.df.del.add(k); render(); break; }
      case 'dfAdd': S.df.add.push({ key: '', value: '' }); render(); break;
      case 'dfAddDel': S.df.add.splice(i, 1); render(); break;
      case 'dfUndo': S.df.edits = {}; S.df.del = new Set(); S.df.add = []; render(); break;
      case 'dfReload': await act(async () => { const r = await call('dataFilesGet', { file: S.df.file }); S.df = { ...r, edits: {}, del: new Set(), add: [], show: S.df.show }; }); break;
      case 'dfSave': { const D = S.df; const set = {};
        for (const [k, v] of Object.entries(D.edits)) { const e = D.entries.find((x) => x.key === k); if (e && e.value !== v && !D.del.has(k)) set[k] = v; }
        for (const r of D.add) { const k = r.key.trim(); if (!k) continue; if (D.entries.some((e) => e.key === k)) { toast(`"${k}" is already in the file: change it in its row.`, true); return; } set[k] = r.value; }
        const r = await act(() => call('dataFileSave', { file: D.file, set, remove: [...D.del] }));
        if (r) { S.df = { ...r, edits: {}, del: new Set(), add: [], show: D.show }; toast(r.changed ? `Saved ${D.file}: ${[r.updated.length && `${r.updated.length} changed`, r.added.length && `${r.added.length} added`, r.removed.length && `${r.removed.length} removed`].filter(Boolean).join(', ')}.` : 'Nothing to save.'); render(); }
        break; }
      case 'bulkDataOpen': S.bulkData = true; render(); break;
      case 'bulkDataClose': S.bulkData = false; render(); break;
      case 'bulkDataSave': { const v = readData('bd'); const clear = $('#bdClear').checked;
        for (const k of Object.keys(v)) { v[k] = v[k].trim(); if (!v[k] && !clear) delete v[k]; }
        if (!Object.keys(v).length) { toast('Type a mobile number, PIN or amount first.', true); return; }
        const n = S.sel.size;
        const r = await act(() => call('caseSetData', { keys: [...S.sel], values: v }), `Test data saved for ${n} test case(s). Generate their scripts again to use it.`);
        if (r) { S.bulkData = false; S.cases = await call('casesList').catch(() => S.cases); render(); } break; }
      case 'openScript': await call('openCaseScript', { key: b.dataset.key, which: b.dataset.which || 'generated' })
        .then((r) => toast(`Opened ${r.file} at line ${r.line}.`)).catch((e) => toast(e.message, true)); break;
      case 'autoTab': S.cf = { ...(S.cf || {}), auto: b.dataset.state || '' }; render(); break;
      case 'casesMore': S.casesMore = true; render(); break;
      case 'selNone': S.sel = new Set(); render(); break;
      case 'copilotPrompt': {
        const ids = b.dataset.key ? [b.dataset.key] : S.cases.cases.filter((x) => S.sel && S.sel.has(x.key)).map((x) => x.id);
        if (!ids.length) { toast('Tick one or more test cases first.', true); break; }
        if (ids.length > 15) { toast('Copilot works best with up to 15 test cases at a time. Tick fewer (for example one module).', true); break; }
        const text = copilotRequest(ids); const copied = await copyText(text);
        S.copilotPrompt = { text, copied };
        // D65: copy the project now, so what Copilot writes is reviewed before it is kept
        try { const rv = await call('reviewBegin', { origin: 'ai', label: `Copilot Chat: ${ids.slice(0, 6).join(', ')}${ids.length > 6 ? '…' : ''}`, cases: ids }); S.copilotPrompt.reviewId = rv.id; } catch (e) { /* no project yet: nothing to protect */ }
        render(); window.scrollTo(0, 0);
        toast(copied ? 'Copied. Paste it into GitHub Copilot Chat (Agent mode).' : 'Copy the request below and paste it into GitHub Copilot Chat (Agent mode).');
        break;
      }
      case 'copilotCopy': { const ok = await copyText(S.copilotPrompt.text); S.copilotPrompt.copied = ok; toast(ok ? 'Copied.' : 'Select the text and press Ctrl+C.', !ok); render(); break; }
      case 'copilotClose': S.copilotPrompt = null; render(); break;
      case 'cfClear': S.cf = {}; render(); break;
      case 'selAll': { const shown = filteredCases().slice(0, 300); S.sel = S.sel || new Set(); const all = shown.every((x) => S.sel.has(x.key));
        shown.forEach((x) => (all ? S.sel.delete(x.key) : S.sel.add(x.key))); render(); break; }
      case 'suiteAdd': { const name = $('#suiteName').value.trim(); if (!name) { toast('Type a suite name first, e.g. "Smoke".', true); return; }
        await act(async () => { await call('suiteAdd', { name, keys: [...S.sel] }); S.cases = await call('casesList'); }, `Added ${S.sel.size} test case(s) to suite "${name}".`); break; }
      case 'suiteRemove': await act(async () => { await call('suiteRemove', { name: S.cf.suite, keys: [...S.sel] }); S.sel.clear(); S.cases = await call('casesList'); }, 'Removed from suite.'); break;
      case 'suiteDelete': await act(async () => { await call('suiteDelete', { name: S.cf.suite }); S.cf.suite = ''; S.cases = await call('casesList'); }, 'Suite deleted. The test cases themselves are not affected.'); break;
      default: break;
    }
  });
  document.addEventListener('click', (ev) => {
    const cp = ev.target.closest('[data-cap]');
    if (cp) { const i = Number(cp.dataset.cap); cp.checked ? S.capSel.add(i) : S.capSel.delete(i); return; }
    const rs = ev.target.closest('[data-rsel]');
    if (rs) { rs.checked ? S.run.sel.add(rs.dataset.rsel) : S.run.sel.delete(rs.dataset.rsel); return; }
    const rm = ev.target.closest('[data-rmod]');
    if (rm) { const cur = S.runPlan.suites.find((x) => x.file === S.run.suite); if (!S.run.mods) S.run.mods = new Set(cur ? cur.modules.map((m) => m.name) : []); rm.checked ? S.run.mods.add(rm.dataset.rmod) : S.run.mods.delete(rm.dataset.rmod); render(); return; }
    const rt = ev.target.closest('[data-rtest]');
    if (rt) { rt.checked ? S.run.tsel.add(rt.dataset.rtest) : S.run.tsel.delete(rt.dataset.rtest); render(); return; }
    const rc = ev.target.closest('[data-rcls]');
    if (rc) { const c = (S.runPlan.projectTests || []).find((x) => x.cls === rc.dataset.rcls); for (const m of (c ? c.methods : []).filter((x) => x.enabled || S.runPlan.draftsRunnable)) rc.checked ? S.run.tsel.add(`${c.cls}#${m.name}`) : S.run.tsel.delete(`${c.cls}#${m.name}`); render(); return; }
    const g = ev.target.closest('[data-gsel]');
    if (g) { g.checked ? S.gen.sel.add(g.dataset.gsel) : S.gen.sel.delete(g.dataset.gsel); render(); return; }
    const cb = ev.target.closest('[data-sel]'); if (!cb) return;
    S.sel = S.sel || new Set(); cb.checked ? S.sel.add(cb.dataset.sel) : S.sel.delete(cb.dataset.sel); render();
  });
  // a new secret row starts as SECRET_n = env: — clicking the name selects it (typing replaces it), clicking the
  // reference puts the cursor after "env:" (typing the variable name completes it)
  document.addEventListener('focusin', (ev) => {
    const t = ev.target; if (!t || !t.closest || !t.closest('[data-secret]')) return;
    if (t.dataset.f === 'key' && /^SECRET_\d+$/.test(t.value)) setTimeout(() => t.select(), 0);
    if (t.dataset.f === 'val' && t.value === 'env:') setTimeout(() => t.setSelectionRange(4, 4), 0);
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.id === 'finderQuery') { const b = document.querySelector('[data-act="finderSearch"]'); if (b) b.click(); } });
  document.addEventListener('input', (ev) => {
    if (ev.target.dataset && ev.target.dataset.rprop !== undefined && S.run) { S.run.props[ev.target.dataset.rprop] = ev.target.value; return; }
    if (ev.target.id === 'cfQ') { S.cf = { ...(S.cf || {}), q: ev.target.value }; S.refocus = 'cfQ'; render(); }
    if (ev.target.dataset && ev.target.dataset.gsearch !== undefined) {
      S.gsq = S.gsq || {}; S.gsq[`${ev.target.dataset.gsearch}|${ev.target.dataset.target}`] = ev.target.value; S.refocus = ev.target.id; render(); return;
    }
    if (ev.target.id === 'runQ') { S.runQ = ev.target.value; S.refocus = 'runQ'; render(); return; }
    if (ev.target.id && ev.target.id.startsWith('ce-')) { S.ceDraft = S.ceDraft || {}; S.ceDraft[ev.target.id.slice(3)] = ev.target.value; return; }
    if (ev.target.id === 'dfQ') { S.dfQ = ev.target.value; S.refocus = 'dfQ'; render(); return; }
    if (ev.target.dataset && ev.target.dataset.dfk !== undefined && S.df) { S.df.edits[ev.target.dataset.dfk] = ev.target.value; updateDfSave(); return; }
    if (ev.target.dataset && ev.target.dataset.dfa && S.df) { const r = S.df.add[+ev.target.dataset.i]; if (r) r[ev.target.dataset.dfa] = ev.target.value; updateDfSave(); return; }
    if (ev.target.id === 'finderFilter') { S.finderFilter = ev.target.value; S.finderOpen = true; S.refocus = 'finderFilter'; render(); }
  });
  // the Run page's drafts list stays open across re-renders (toggle does not bubble: capture phase)
  document.addEventListener('toggle', (ev) => { if (ev.target && ev.target.id === 'runDrafts') S.runDraftsOpen = ev.target.open; if (ev.target && ev.target.id === 'dfCard') S.dfOpen = ev.target.open; }, true);
  // typing in the test data file table does not re-render (the cursor stays); only the Save button follows
  function updateDfSave() {
    const D = S.df; const btn = document.querySelector('[data-act="dfSave"]'); if (!D || !btn) return;
    const n = Object.keys(D.edits).filter((k) => { const e = D.entries.find((x) => x.key === k); return e && e.value !== D.edits[k]; }).length + D.del.size + D.add.filter((r) => r.key.trim()).length;
    btn.disabled = !n || S.busy; btn.textContent = n ? `Save ${n} change(s)` : 'Save';
  }
  document.addEventListener('change', async (ev) => {
    const t = ev.target;
    if (t.id === 'impSheet') await act(async () => { S.imp = await call('importConfigure', { sheetIndex: Number(t.value) }); });
    if (t.id === 'impHeader') { const n = Number(t.value); if (!Number.isInteger(n) || n < 1) { toast('Please enter a row number, e.g. 1.', true); return; } await act(async () => { S.imp = await call('importConfigure', { headerRow: n }); }); }
    if (t.dataset && t.dataset.map !== undefined) await act(async () => { S.imp = await call('importConfigure', { mapping: [{ col: Number(t.dataset.map), field: t.value }] }); });
    if (t.id === 'genSuite') { S.gen.suite = t.value; render(); }
    if (t.dataset && t.dataset.needpick !== undefined && S.capNeed) { S.capNeed.pick[t.dataset.needpick] = t.value; return; }
    if (t.name === 'runMode') { S.run.mode = t.value; S.runNeedsConfirm = null; render(); }
    if (t.name === 'runTarget') { S.run.target = t.value; render(); }
    if (t.dataset && t.dataset.rtunnel !== undefined && S.run) { S.run.props['mobile.lambdaTest.tunnel'] = t.checked ? ((S.runPlan && S.runPlan.tunnel || {}).kind === 'team' ? '' : 'true') : 'false'; render(); return; }
    if (t.id === 'clProv' || t.id === 'clPlat') { cloudDraft(); if (t.id === 'clProv') S.cloudCheck = null; render(); }
    if (t.id === 'clDevPick' && t.value !== '') {
      const d = cloudDraft(); const x = (S.cloudDevs.devices || []).filter((v) => v.platform === (d.clPlat || 'android'))[Number(t.value)];
      if (x) { d.clDev = x.name; d.clVer = x.version; render(); }
    }
    if (t.id === 'runSuite') { S.run.suite = t.value; S.run.mods = null; S.runNeedsConfirm = null; render(); }
    if (t.dataset && t.dataset.glink !== undefined && t.value) {
      const k = t.dataset.glink;
      await act(async () => { const upd = await call('genLink', { key: k, target: t.dataset.target, elementKey: t.value }); S.gen.analyses = S.gen.analyses.map((x) => (x.key === k ? upd : x)); S.gen.preview = null; });
    }
    const filt = { cfModule: 'module', cfPriority: 'priority', cfStatus: 'status', cfSuite: 'suite' }[t.id];
    if (filt) { S.cf = { ...(S.cf || {}), [filt]: t.value }; render(); }
    if (t.id === 'bulkStatus' && t.value) {
      if (!S.sel || !S.sel.size) { toast('Tick one or more test cases first.', true); t.value = ''; return; }
      const status = t.value; await act(async () => { await call('casesSetStatus', { keys: [...S.sel], status }); S.cases = await call('casesList'); }, `Status updated for ${S.sel.size} test case(s).`);
    }
  });
  document.addEventListener('input', (ev) => {
    if (S.section === 'clients' && ev.target.closest('#view') && ev.target.id !== 'newClientName') markDirty();
  });
  document.addEventListener('change', async (ev) => {
    if (ev.target.id === 'dfFile') { const file = ev.target.value; await act(async () => { const r = await call('dataFilesGet', { file }); S.df = { ...r, edits: {}, del: new Set(), add: [], show: S.df && S.df.show }; }); return; }
    if (ev.target.dataset && ev.target.dataset.td) { const r = (S.tdRows || [])[+ev.target.dataset.i]; if (r) r[ev.target.dataset.td] = ev.target.value; return; }
    if (ev.target.name === 'scrSrc') { S.scrSrc = ev.target.value; S.cap = null; S.capAi = null; render(); return; }
    if (ev.target.id === 'locQ') { S.locQ = ev.target.value; render(); const q = document.getElementById('locQ'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } return; }
    if (ev.target.id === 'clientSelect' && ev.target.value) {
      const chosenId = ev.target.value;   // read before any render(): render rebuilds this menu with the old choice
      S.switchingId = chosenId;
      if (S.dirty) toast('Unsaved changes for the previous client were discarded.', true);
      S.lf = null; S.dirty = false; S.cases = null; S.gen = null; S.locs = null; S.style = null; S.runPlan = null; S.run = null; S.runs = null; S.runDetail = null; S.dash = null; S.runLog = []; S.runActive = null; S.runCommand = null; S.heal = null; S.imp = null; S.impResult = null; S.sel = new Set(); S.caseDetail = null; S.caseEditing = null; S.bulkData = false; S.df = undefined; S.dfQ = ''; S.cf = {}; S.cloud = null; S.cloudCheck = null; S.cloudDevs = null; S.cloudDraft = {}; S.allEls = undefined;
      S.switching = ev.target.selectedOptions[0] ? ev.target.selectedOptions[0].textContent : 'the client';
      render();
      try {
        S.cloudScr = undefined; S.scrSrc = 'local'; S.cap = null; S.td = undefined; S.tdRows = null;
        await act(async () => { S.state = await call('selectClient', { id: chosenId }); });
        if (S.section === 'cases') await loadCases();
        if (S.section === 'cloud') await loadCloud();
      } finally { S.switching = null; S.switchingId = null; render(); }
    }
    if (ev.target.name === 'model') { await call('setModel', { modelId: ev.target.value }); S.copilot = await call('copilotStatus'); render(); toast(ev.target.value === '__auto__' ? 'The agent now chooses the model automatically.' : 'Model saved: used for every Copilot request (screenshots go to a model that can see pictures).'); }
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.id === 'newClientName') { ev.preventDefault(); document.querySelector('[data-act=createClient]').click(); } });

  render();
  loadState().then(() => { loadCopilot(); loadDoctor(); if (S.section === 'cases' || S.section === 'generator') loadCases(); if (S.section === 'locators') loadLocs(); if (S.section === 'execution') loadRunPlan(); if (S.section === 'reports') loadRuns(); if (S.section === 'dashboard') loadDash(); if (S.section === 'framework') loadStyle(); if (S.section === 'healing') loadHeal(); if (S.section === 'cloud') loadCloud(); if (S.section === 'review') loadReview(); });
})();
