'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../src/run/report');

const run = {
  id: '20261209-151529', status: 'failed', startedAt: '2026-12-09T09:45:29Z', durationMs: 85000, command: 'mvn -B test -Denv=uat',
  props: { env: 'uat' }, totals: { total: 3, passed: 1, failed: 1, skipped: 1 },
  tests: [
    { className: 'a.LoginTest', method: 'loginWorks', status: 'PASS', durationMs: 2000, caseKey: 'k1' },
    { className: 'a.SendMoneyTest', method: 'sendMoney', status: 'FAIL', durationMs: 3000, caseKey: 'k2', error: { type: 'org.openqa.selenium.NoSuchElementException', message: 'no <Send> button', stack: 'at x' } },
    { className: 'a.Other', method: 'skipped', status: 'SKIP', durationMs: 0 },
  ],
  configFailures: [{ method: 'startApp', error: { message: 'Appium could not start the app' } }],
};

test('run report: totals, failures first with reason, case ids, escaped text, self-contained', () => {
  const html = R.buildRunReport(run, { clientName: 'GETESA', caseIds: { k2: 'TC_02' }, shots: [{ name: 'sendMoney-1.png', dataUri: 'data:image/png;base64,AAAA' }], logTail: 'line <1>' });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<div class="n">3<\/div>tests/);
  assert.match(html, /33%<\/div>pass rate/);
  assert.match(html, /Why tests failed \(1\)/);
  assert.match(html, /<b>TC_02<\/b>/);
  assert.match(html, /NoSuchElementException<\/b>: no &lt;Send&gt; button/);
  assert.match(html, /Set-up failed before the tests/);
  assert.match(html, /<img src="data:image\/png;base64,AAAA"/, 'the failed test\'s screenshot is inside the file');
  assert.match(html, /line &lt;1&gt;/);
  assert.doesNotMatch(html, /<script|https?:\/\/(?!www\.w3)/, 'no scripts or outside links: opens offline');
});

test('writeRunReport writes report.html with the log tail; keepAllureResults copies only this run\'s files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rep-'));
  fs.writeFileSync(path.join(dir, 'maven.log'), 'a\nlast line');
  const p = R.writeRunReport(dir, run, {});
  assert.strictEqual(p, path.join(dir, 'report.html'));
  assert.match(fs.readFileSync(p, 'utf8'), /last line/);
  const src = path.join(dir, 'res'); fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'old-result.json'), '{}'); const past = new Date(Date.now() - 3600e3); fs.utimesSync(path.join(src, 'old-result.json'), past, past);
  fs.writeFileSync(path.join(src, 'new-result.json'), '{}');
  assert.strictEqual(R.keepAllureResults(src, path.join(dir, 'kept'), Date.now() - 60e3), 1);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'kept')), ['new-result.json']);
});

test('loadShots keeps files inside the project only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-'));
  fs.writeFileSync(path.join(dir, 'a.png'), Buffer.from([1, 2, 3]));
  const s = R.loadShots(dir, ['a.png', '../outside.png']);
  assert.deepStrictEqual(s.map((x) => x.name), ['a.png']);
});
