'use strict';
// Regression tests for the QA bug report v0.9.0 (docs/QA_Bug_Report_v0.9.0_2026-11-30.xlsx): one test per bug where
// the fix can be checked without a device. Panel-level bugs run through the real panel code (scripts/headless.js)
// in a throw-away agent folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const RUN = require('../src/run/runner');
const { ClientStore } = require('../src/core/clientStore');
const { CaseStore } = require('../src/import/caseStore');
const TC = require('../src/import/testCases');
const S = require('../src/import/sheets');
const { checkLocator } = require('../src/gen/locatorRepo');
const { classSegment } = require('../src/generator/standardFramework');
const { buildStatusReport } = require('../src/gen/statusReport');

test('MAA-001 money-moving tests are recognised by class, method, case text and package wildcard', () => {
  const risky = ['com.x.tests.* (all tests in this package)', 'x.AccountTopUpTest.verifyAmountIsAccepted', 'tests.globex.Consumer.GLOBEXSendMoneyTest.VerifyConfirmScreen',
    'x.BillPaymentTest.verifySuccess', 'x.SecurityTest.changePin', 'x.CardTest.blockCard', 'x.HistoryTest.verifyStatement'];
  const safe = ['x.HomeTest.verifyBalanceIsDisplayed', 'x.LoginTest.login', 'x.ProfileTest.verifyFullName'];
  const got = RUN.sensitiveTests([...risky, ...safe], { texts: { 'x.HistoryTest.verifyStatement': 'Transfer money to bank' }, classesOf: (p) => (p === 'com.x.tests' ? ['com.x.tests.PayTest'] : []) });
  assert.deepEqual(got, risky);
  assert.deepEqual(RUN.sensitiveTests(['a.b.* (all tests in this package)']), ['a.b.* (all tests in this package)'], 'unknown package contents: ask');
});

test('MAA-002 class names for clients whose name starts with a number or has no Latin letters', () => {
  assert.equal(classSegment('123 Pay (UAT)'), 'C123PayUAT');
  assert.equal(classSegment('بنك الخليج'), 'Client');
  assert.equal(classSegment('class'), 'ClassApp');
});

test('MAA-003 same IDs from another file or sheet are found before anything is replaced', () => {
  const cs = new CaseStore(fs.mkdtempSync(path.join(os.tmpdir(), 'qa3-')));
  const mk = (id, t, sheet) => ({ key: id, id, fields: { title: t, steps: 'Tap A' }, steps: ['Tap A'], hash: t, source: { rows: [2, 2], sheet } });
  cs.commit([mk('TC1', 'Login', 'A')], { originalName: 'a.csv', sheet: 'A' });
  assert.equal(cs.clashes([mk('TC1', 'Login again', 'B')], { originalName: 'b.csv', sheet: 'B' }).length, 1);
  assert.equal(cs.clashes([mk('TC1', 'Login again', 'A')], { originalName: 'a.csv', sheet: 'A' }).length, 0, 're-import of the same sheet is an update, not a clash');
});

test('MAA-005 a % in a run setting is refused with a plain message before a run is saved', () => {
  assert.throws(() => RUN.buildArgs({ props: { discount: '50%' } }), /percent sign.*not allowed.*50 instead of 50%/);
});

test('MAA-006 / 023 / 027 client names and environments', () => {
  const st = new ClientStore(fs.mkdtempSync(path.join(os.tmpdir(), 'qa6-')));
  assert.equal(st.create('بنك الخليج').id, 'client-1');
  assert.equal(st.get('client-1').name, 'بنك الخليج');
  st.create('ACME Bank');
  assert.throws(() => st.create('acme bank'), /client called "ACME Bank" already exists/);
  const c = st.get('acme-bank'); c.environments = [{ name: 'QA' }, { name: 'qa' }];
  assert.throws(() => st.save(c), /two environments called "QA"/);
});

test('MAA-007 French and Arabic column headers', () => {
  const m = (h) => TC.autoMap(h).map((x) => x.field);
  assert.deepEqual(m(['ID du cas', 'Titre', 'Étapes', 'Résultat attendu']), ['id', 'title', 'steps', 'expected']);
  assert.deepEqual(m(['رقم الحالة', 'العنوان', 'الخطوات', 'النتيجة المتوقعة']), ['id', 'title', 'steps', 'expected']);
});

test('MAA-008 / 019 UTF-8 without BOM gives no warning; an unclosed quote names the line', () => {
  assert.deepEqual(S.readCsv(Buffer.from('ID,Steps\nTC1,Ouvrir l\'écran\n', 'utf8'), 'a.csv').warnings, []);
  assert.match(S.readCsv(Buffer.from('ID,Steps,Expected\nTC1,Open,Home\nTC2,"oops,Home\n'), 'q.csv').warnings[0], /Line 3 .*never closed/);
});

test('MAA-010 invalid locators are refused', () => {
  assert.match(checkLocator('xpath', '//*['), /not valid/);
  assert.match(checkLocator('css', '.btn'), /only for web pages/);
  assert.equal(checkLocator('xpath', "//*[@content-desc='Login']"), null);
});

test('MAA-012 an empty ID column: IDs are generated and the reason is shown', () => {
  const rows = [['Test Case ID', 'Title', 'Steps'], ['', 'Login', 'Tap Login'], ['', 'Logout', 'Tap Logout']];
  const b = TC.buildCases(rows, 0, TC.autoMap(rows[0]), { file: 'x.csv', sheet: 'S' });
  assert.equal(b.cases.length, 2);
  assert.ok(b.issues.some((i) => /empty on every row/.test(i.text)));
});

test('MAA-018 steps written on one line are split, ordinary sentences are not', () => {
  assert.deepEqual(TC.splitSteps('Step 1: Open app Step 2: Enter mobile number Step 3: Tap Next'), ['Open app', 'Enter mobile number', 'Tap Next']);
  assert.deepEqual(TC.splitSteps('a) Open app b) Tap Login'), ['Open app', 'Tap Login']);
  assert.deepEqual(TC.splitSteps('Tap Step 1 of 2 button'), ['Tap Step 1 of 2 button']);
});

test('MAA-020 status report: whole words, own keys, no repeated needs, the real data file', () => {
  const r = buildStatusReport([{ key: 'A#2', id: 'A', title: 't', module: 'M', status: 'draft' }],
    { cases: [{ key: 'A#2', id: 'A', draft: true, reasons: [`What value should the test use ${'for the amount field '.repeat(10)}?`, 'no locator yet for "PIN"', 'no locator yet for "PIN"'] }] }, new Date(), 'src/test/resources/Config/TestData.properties');
  const row = r.text.split('\n').find((l) => l.startsWith('| A#2'));
  assert.ok(row && (row.match(/PIN/g) || []).length === 1, row);
  assert.match(row, /field…|amount…/);
  assert.match(r.text, /Config\/TestData\.properties/);
});

test('panel: MAA-015 / 017 / 022 / 028 / 029 plain messages and a restorable client removal', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-panel-'));
  const script = `
    const { ask } = require(${JSON.stringify(path.join(__dirname, '..', 'scripts', 'headless.js'))});
    (async () => {
      const out = {};
      const err = async (f) => { try { await f(); return 'no error'; } catch (e) { return e.message; } };
      out.m017 = await err(() => ask('casesSetStatus', { keys: [], status: 'draft' }));
      await ask('createClient', { name: 'Acme' });
      out.m015 = await err(() => ask('openFile', { which: 'frameworkFolder' }));
      out.m022 = await err(() => ask('createFrameworkFrom', { sourceId: 'acme' }));
      out.m029 = await err(() => ask('exploreOpen', { dir: ${JSON.stringify(path.join(home, 'gone'))} }));
      const r = await ask('archiveClient');
      out.m028 = { name: r.name, archived: require('fs').existsSync(r.archived), left: r.state.clients.length };
      console.log(JSON.stringify(out)); process.exit(0);
    })().catch((e) => { console.error(e.message); process.exit(1); });`;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, MAA_HOME: home }, encoding: 'utf8' }).trim().split('\n').pop());
  assert.match(out.m017, /Create or choose a client first/);
  assert.match(out.m015, /No framework folder for this client yet/);
  assert.match(out.m022, /cannot copy its own framework/);
  assert.match(out.m029, /recording folder is no longer there/);
  assert.deepEqual(out.m028, { name: 'Acme', archived: true, left: 0 });
});
