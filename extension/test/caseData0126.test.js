'use strict';
// 0.10.26: a test case's own Mobile number / PIN / Amount, editing imported cases, and the one-place test data file editor.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CaseStore } = require('../src/import/caseStore');
const TC = require('../src/import/testCases');
const U = require('../src/gen/understand');
const CG = require('../src/gen/codegen');
const DF = require('../src/gen/dataFiles');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'maa-0126-'));
const sheet = (steps, expected = 'Home screen is shown') => {
  const rows = [['Test case ID', 'Title', 'Steps', 'Expected'], ['TC_01', 'Login', steps, expected]];
  return TC.buildCases(rows, 0, [{ col: 0, field: 'id' }, { col: 1, field: 'title' }, { col: 2, field: 'steps' }, { col: 3, field: 'expected' }], { sheet: 'S' }).cases;
};

test('case data: mobile, plain PIN and amount are used for the right fields only', () => {
  const cs = new CaseStore(tmp());
  cs.commit(sheet('Enter mobile number\nEnter PIN\nEnter amount\nEnter receiver mobile number\nEnter invalid PIN\nTap Next'), { originalName: 'a.xlsx', sheet: 'S' });
  assert.strictEqual(cs.setData(['TC_01'], { mobile_number: '222123456', pin: '2468', amount: '100' }), 1); // secret-scan: ignore (sample)
  const tc = cs.load().cases.TC_01;
  assert.deepStrictEqual(tc.data, { mobile_number: '222123456', pin: '2468', amount: '100' }); // secret-scan: ignore (sample)
  const a = U.analyzeCase(tc, {});
  const typ = a.steps.filter((s) => s.action === 'type');
  const by = (t) => typ.find((s) => s.text === t);
  assert.strictEqual(by('Enter mobile number').value, '222123456');
  assert.strictEqual(by('Enter PIN').value, '2468');
  assert.strictEqual(by('Enter PIN').plainSecret, true);
  assert.strictEqual(by('Enter amount').value, '100');
  assert.notStrictEqual(by('Enter receiver mobile number').value, '222123456');
  assert.notStrictEqual(by('Enter invalid PIN').value, '2468');
  // an empty value removes it
  cs.setData(['TC_01'], { amount: '' });
  assert.deepStrictEqual(cs.load().cases.TC_01.data, { mobile_number: '222123456', pin: '2468' }); // secret-scan: ignore (sample)
});

test('edit: kept on re-import of the same file; a newer file version is noted, not applied; revert works', () => {
  const cs = new CaseStore(tmp());
  cs.commit(sheet('Tap Login'), { originalName: 'a.xlsx', sheet: 'S' });
  cs.setStatus(['TC_01'], 'automated');
  const r = cs.editCase('TC_01', { steps: 'Tap Login\nEnter PIN', expected: 'Home is shown' });
  assert.ok(r.changed);
  let c = cs.load().cases.TC_01;
  assert.deepStrictEqual(c.steps, ['Tap Login', 'Enter PIN']);
  assert.strictEqual(c.status, 'needs-review');
  assert.ok(c.edited && c.history.length === 1);
  // same file again: edits stay
  let d = cs.commit(sheet('Tap Login'), { originalName: 'a.xlsx', sheet: 'S' });
  assert.deepStrictEqual(d.unchanged, ['TC_01']);
  assert.strictEqual(cs.load().cases.TC_01.fields.expected, 'Home is shown');
  // the file changed too: still the person's version, flagged
  d = cs.commit(sheet('Tap Sign in'), { originalName: 'a.xlsx', sheet: 'S' });
  assert.deepStrictEqual(d.keptEdits, ['TC_01']);
  c = cs.load().cases.TC_01;
  assert.strictEqual(c.fields.expected, 'Home is shown');
  assert.strictEqual(c.edited.fileChanged, true);
  // data survives import and edit
  cs.setData(['TC_01'], { pin: '1357' }); cs.editCase('TC_01', { title: 'Login 2' }); // secret-scan: ignore (sample)
  assert.strictEqual(cs.load().cases.TC_01.data.pin, '1357');
  // back to the file's (first) version
  c = cs.revertEdit('TC_01');
  assert.strictEqual(c.fields.steps, 'Tap Login'); assert.ok(!c.edited);
  assert.throws(() => cs.editCase('TC_01', { title: '', description: '' }), /name or a description/);
});

test('mergeTestData: a case-owned value replaces the old one; others are kept', () => {
  const before = '# data\nTC_01.pin=1111\nTC_01.mobile_number=999\nTC_01.other=keep\n';
  const r = CG.mergeTestData(before, { 'TC_01.pin': '2468', 'TC_01.mobile_number': '222', 'TC_01.other': 'new' }, { overwrite: ['TC_01.pin', 'TC_01.mobile_number'] });
  assert.match(r.text, /^TC_01\.pin=2468$/m);
  assert.match(r.text, /^TC_01\.mobile_number=222$/m);
  assert.match(r.text, /^TC_01\.other=keep$/m);
  assert.deepStrictEqual(r.replaced.sort(), ['TC_01.mobile_number', 'TC_01.pin']);
  assert.strictEqual(r.conflicts.length, 1);
});

test('data file editor: reads, edits in place (comments/order kept), adds and removes', () => {
  const root = tmp(); const rel = 'src/test/resources/testdata/testdata.properties';
  const file = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '# Test data\r\nTC_01.mobile_number=222\r\n\r\n# login\r\nTC_01.pin = 2468\r\nTC_01.latest_otp=env:GETESA_OTP\r\nTC_02.amount=\r\n');
  assert.deepStrictEqual(DF.findDataFiles(root), [rel]);
  const e = DF.readDataFile(file);
  assert.deepStrictEqual(e.map((x) => [x.key, x.value, x.secret]), [['TC_01.mobile_number', '222', false], ['TC_01.pin', '2468', true], ['TC_01.latest_otp', 'env:GETESA_OTP', true], ['TC_02.amount', '', false]]);
  const r = DF.writeDataFile(file, { set: { 'TC_01.pin': '1357', 'TC_02.amount': '50', 'TC_03.amount': '10' }, remove: ['TC_01.latest_otp'] });
  assert.deepStrictEqual(r, { changed: true, added: ['TC_03.amount'], updated: ['TC_01.pin', 'TC_02.amount'], removed: ['TC_01.latest_otp'] });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '# Test data\r\nTC_01.mobile_number=222\r\n\r\n# login\r\nTC_01.pin = 1357\r\nTC_02.amount=50\r\nTC_03.amount=10\r\n');
  assert.ok(fs.existsSync(`${file}.agent-backup`));
  assert.strictEqual(DF.writeDataFile(file, { set: { 'TC_01.pin': '1357' } }).changed, false);
});
