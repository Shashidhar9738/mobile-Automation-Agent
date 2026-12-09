'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readSpreadsheet, parseCsv, detectDelimiter } = require('../src/import/sheets');
const T = require('../src/import/testCases');
const { CaseStore, findIdsInProject } = require('../src/import/caseStore');

const DIR = path.join(__dirname, 'fixtures', 'testcases');
const FILES = ['acme-testcases.xlsx', 'acme-testcases.ods', 'acme-consumer-utf8.csv', 'acme-consumer-ansi.csv'];
const build = (f) => { const s = readSpreadsheet(path.join(DIR, f)).sheets[0]; const h = T.detectHeaderRow(s.rows); return T.buildCases(s.rows, h, T.autoMap(s.rows[h]), { file: f, sheet: s.name }); };

// ---------------------------------------------------------------- readers (files made by real Excel)

test('xlsx: visible sheets only, title row above header, verbatim text, real date cell', () => {
  const r = readSpreadsheet(path.join(DIR, 'acme-testcases.xlsx'));
  assert.deepEqual(r.sheets.map((s) => s.name), ['Consumer', 'Merchant'], 'hidden "Lookup" sheet skipped');
  const rows = r.sheets[0].rows;
  assert.equal(rows[0][0], 'Acme Consumer - Account Top-up test cases');
  assert.equal(rows[3][4], 'To verify  the top-up screen opens ', 'double space and trailing space kept');
  assert.equal(rows[4][4], 'To verify amount ≥ 10 & < 1,000 MAD is accepted');
  assert.equal(rows[3][6], '1. Launch the app\n2. Log in with valid mobile number and PIN\n3. Tap Account Top-up');
  assert.equal(rows[3][11], '2026-11-19', 'date-formatted serial shown as a date');
});

test('ods: same content as xlsx, hidden sheet skipped', () => {
  const x = readSpreadsheet(path.join(DIR, 'acme-testcases.xlsx')).sheets[0].rows;
  const o = readSpreadsheet(path.join(DIR, 'acme-testcases.ods'));
  assert.deepEqual(o.sheets.map((s) => s.name), ['Consumer', 'Merchant']);
  assert.deepEqual(o.sheets[0].rows.map((r) => r.slice(0, 11)), x.map((r) => r.slice(0, 11)));
});

test('csv: UTF-8 identical to xlsx; ANSI file decoded and flagged with a warning', () => {
  const x = readSpreadsheet(path.join(DIR, 'acme-testcases.xlsx')).sheets[0].rows;
  const u = readSpreadsheet(path.join(DIR, 'acme-consumer-utf8.csv'));
  assert.deepEqual(u.sheets[0].rows.map((r) => r.slice(0, 11)), x.map((r) => r.slice(0, 11)));
  assert.equal(u.warnings.length, 0);
  const a = readSpreadsheet(path.join(DIR, 'acme-consumer-ansi.csv'));
  assert.equal(a.encoding, 'windows-1252');
  assert.equal(a.sheets[0].rows[5][4], 'Vérifier the full top-up flow');
  assert.match(a.warnings[0], /special characters .* may already have been lost/);
});

test('csv parser: quotes, escaped quotes, newlines in cells, semicolons, tabs', () => {
  assert.deepEqual(parseCsv('a,"b ""q"", c","line1\nline2"\r\n1,2,3'), [['a', 'b "q", c', 'line1\nline2'], ['1', '2', '3']]);
  assert.equal(detectDelimiter('ID;Steps;Expected\n1;a;b'), ';');
  assert.equal(detectDelimiter('ID\tSteps\n1\ta'), '\t');
});

test('unsupported files give plain messages', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-imp-'));
  fs.writeFileSync(path.join(tmp, 'old.xls'), 'x'); fs.writeFileSync(path.join(tmp, 'x.pdf'), 'x');
  assert.throws(() => readSpreadsheet(path.join(tmp, 'old.xls')), /Save As .*xlsx/);
  assert.throws(() => readSpreadsheet(path.join(tmp, 'x.pdf')), /not a supported file/);
});

// ---------------------------------------------------------------- mapping + building

test('header row detected below a title row; all columns mapped confidently', () => {
  const s = readSpreadsheet(path.join(DIR, 'acme-testcases.xlsx')).sheets[0];
  const h = T.detectHeaderRow(s.rows);
  assert.equal(h, 2);
  const map = Object.fromEntries(T.autoMap(s.rows[h]).map((m) => [m.header, m.field]));
  assert.deepEqual(map, { 'SI No': 'serial', Module: 'module', 'Sub-module': 'subModule', 'Test Case ID': 'id', Description: 'description',
    'Pre-requisite': 'preconditions', Steps: 'steps', 'Test Data': 'testData', Expected: 'expected', Priority: 'priority', Polarity: 'polarity', Created: '' });
});

test('other naming styles map too', () => {
  const m = (hs) => Object.fromEntries(T.autoMap(hs).map((x) => [x.header, x.field]));
  assert.deepEqual(m(['TC ID', 'Title', 'Test Steps', 'Expected Result']), { 'TC ID': 'id', Title: 'title', 'Test Steps': 'steps', 'Expected Result': 'expected' });
  assert.deepEqual(m(['Issue key', 'Summary', 'Precondition', 'Step Description', 'Expected Outcome', 'Automation Status']),
    { 'Issue key': 'id', Summary: 'title', Precondition: 'preconditions', 'Step Description': 'steps', 'Expected Outcome': 'expected', 'Automation Status': 'automationStatus' });
});

test('cases: multi-row case joined, duplicates kept and flagged, missing expected flagged, nothing invented', () => {
  const b = build('acme-testcases.xlsx');
  assert.deepEqual(b.cases.map((c) => c.key), ['ACME_TOPUP_01', 'ACME_TOPUP_02', 'ACME_TOPUP_03', 'ACME_TOPUP_04', 'ACME_TOPUP_04#2']);
  const c3 = b.cases[2];
  assert.deepEqual(c3.steps, ['Tap Next', 'Enter PIN', 'Tap Confirm']);
  assert.equal(c3.fields.expected, 'Summary screen is shown\nPIN accepted\nTop-Up Successful message is displayed');
  assert.deepEqual(c3.source.rows, [6, 8]);
  assert.equal(b.cases[0].fields.description, 'To verify  the top-up screen opens ', 'verbatim');
  assert.deepEqual(b.cases[0].steps, ['Launch the app', 'Log in with valid mobile number and PIN', 'Tap Account Top-up']);
  assert.equal(b.cases[0].extra.Created, '2026-11-19', 'unmapped columns kept');
  assert.equal(b.cases[3].fields.expected, undefined, 'no expected result invented');
  assert.ok(b.issues.some((i) => i.level === 'error' && /ACME_TOPUP_04.*more than once/.test(i.text)));
  assert.ok(b.issues.some((i) => /ACME_TOPUP_04 has no expected result/.test(i.text)));
});

test('same test cases from xlsx, ods and utf-8 csv produce identical content hashes', () => {
  const h = (f) => build(f).cases.map((c) => [c.key, c.hash]);
  const x = h('acme-testcases.xlsx').map(([k]) => k);
  assert.deepEqual(h('acme-testcases.ods').map(([k]) => k), x);
  // the date column is displayed differently by Excel's ODS/CSV export (19/11/2026 vs 2026-11-19); everything else equal
  const noDate = (f) => build(f).cases.map((c) => T.hashFields(c.fields));
  assert.deepEqual(noDate('acme-testcases.ods'), noDate('acme-testcases.xlsx'));
  assert.deepEqual(noDate('acme-consumer-utf8.csv'), noDate('acme-testcases.xlsx'));
});

test('sheet without an ID column: IDs made from serial numbers, with a warning', () => {
  const rows = [['SI No', 'Scenario', 'Steps', 'Expected'], ['1', 'Login', 'Open app', 'Home shown'], ['2', 'Logout', 'Tap logout', 'Login shown']];
  const b = T.buildCases(rows, 0, T.autoMap(rows[0]), { sheet: 'Login' });
  assert.deepEqual(b.cases.map((c) => c.key), ['Login-1', 'Login-2']);
  assert.ok(b.cases.every((c) => c.idGenerated));
  assert.ok(b.issues.some((i) => /No test-case ID column/.test(i.text)));
});

test('steps column not mapped is a blocking error', () => {
  const rows = [['ID', 'Name'], ['A1', 'x']];
  assert.ok(T.buildCases(rows, 0, T.autoMap(rows[0])).issues.some((i) => i.level === 'error' && /Test steps/.test(i.text)));
});

test('splitSteps handles numbering styles', () => {
  assert.deepEqual(T.splitSteps('Step 1: Open\nStep 2) Tap\n- Check\n• Done'), ['Open', 'Tap', 'Check', 'Done']);
  assert.deepEqual(T.splitSteps('1. Open app 2. Tap Login 3. Check'), ['Open app', 'Tap Login', 'Check']);
  assert.deepEqual(T.splitSteps('Enter amount 500'), ['Enter amount 500']);
});

test('Copilot mapping answer is validated (bad JSON, unknown fields, duplicates ignored)', () => {
  assert.deepEqual(T.parseMappingAnswer('Sure! {"0":"id","1":"steps","2":"steps","3":"banana","9":"title"}', 4), { 0: 'id', 1: 'steps' });
  assert.deepEqual(T.parseMappingAnswer('no json here', 3), {});
  assert.match(T.mappingPrompt(['A', 'B']), /0: "A", 1: "B"/);
});

// ---------------------------------------------------------------- store: re-import, status, suites

test('store: first import, re-import unchanged, changed case flagged for review, removed case kept', () => {
  const store = new CaseStore(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-store-')));
  const info = { originalName: 'acme-testcases.xlsx', sheet: 'Consumer' };
  let b = build('acme-testcases.xlsx');
  let d = store.commit(b.cases, info);
  assert.equal(d.added.length, 5);
  store.setStatus(['ACME_TOPUP_01'], 'automated');
  d = store.commit(build('acme-testcases.xlsx').cases, info);
  assert.deepEqual([d.added.length, d.changed.length, d.unchanged.length], [0, 0, 5]);
  // simulate an edited file: case 01 changed, case 02 removed
  b = build('acme-testcases.xlsx');
  b.cases[0].fields.expected += ' within 3 seconds'; b.cases[0].hash = T.hashFields(b.cases[0].fields);
  d = store.commit(b.cases.filter((c) => c.key !== 'ACME_TOPUP_02'), info);
  assert.deepEqual(d.changed, ['ACME_TOPUP_01']);
  assert.deepEqual(d.missing, ['ACME_TOPUP_02']);
  const db = store.load();
  assert.equal(db.cases.ACME_TOPUP_01.status, 'needs-review', 'automated case that changed needs review');
  assert.equal(db.cases.ACME_TOPUP_01.history.length, 1, 'old version kept');
  assert.ok(db.cases.ACME_TOPUP_02 && db.cases.ACME_TOPUP_02.missingInSource, 'never deleted');
  assert.equal(db.imports.length, 3);
});

test('store: suites and statuses', () => {
  const store = new CaseStore(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-store-')));
  store.commit(build('acme-testcases.xlsx').cases, { originalName: 'f', sheet: 's' });
  store.addToSuite('Smoke', ['ACME_TOPUP_01', 'ACME_TOPUP_03', 'NOPE']);
  store.addToSuite('Smoke', ['ACME_TOPUP_01']);
  assert.deepEqual(store.load().suites.Smoke.keys, ['ACME_TOPUP_01', 'ACME_TOPUP_03'], 'no duplicates, unknown keys ignored');
  store.removeFromSuite('Smoke', ['ACME_TOPUP_03']);
  assert.deepEqual(store.load().suites.Smoke.keys, ['ACME_TOPUP_01']);
  assert.throws(() => store.addToSuite('  ', ['ACME_TOPUP_01']), /suite name/);
  assert.throws(() => store.setStatus(['ACME_TOPUP_01'], 'done'), /Unknown status/);
  assert.equal(store.setStatus(['ACME_TOPUP_01', 'NOPE'], 'cannot-automate'), 1);
});

test('existing automation lookup finds IDs used in the uploaded framework', () => {
  const root = path.join(__dirname, 'fixtures', 'acme-framework');
  const found = findIdsInProject(root, ['ACME_Consumer_Topup_01', 'ACME_Login_01', 'NOT_THERE']);
  assert.deepEqual(Object.keys(found).sort(), ['ACME_Consumer_Topup_01', 'ACME_Login_01']);
  assert.ok(found.ACME_Consumer_Topup_01.some((h) => h.file.endsWith('AcmeTopupTest.java')));
  assert.ok(found.ACME_Consumer_Topup_01.some((h) => h.file.endsWith('TestCases.properties')));
});

test('store keeps an untouched copy of the uploaded file', () => {
  const store = new CaseStore(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-store-')));
  const src = path.join(DIR, 'acme-testcases.xlsx');
  const copy = store.keepSource(src);
  assert.deepEqual(fs.readFileSync(copy), fs.readFileSync(src));
});
