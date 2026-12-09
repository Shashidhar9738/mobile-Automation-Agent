'use strict';
// 0.10.5: client test data used by every case; downloads that work behind office SSL inspection
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const U = require('../src/gen/understand');
const { downloadFile } = require('../src/core/http');

const tc = (testData, step = 'Enter the amount') => ({ key: 'K1', id: 'TC_01', fields: { title: 't', steps: step, testData }, steps: [step] });
const typed = (r) => r.steps.find((s) => s.action === 'type');

test('client test data fills a value the case does not have', () => {
  const r = U.analyzeCase(tc(''), {}, { clientData: { Amount: '150' } });
  assert.equal(typed(r).value, '150');
  assert.match(typed(r).valueFrom, /test data/);
});

test('the case\'s own test data wins; an empty or TBD value falls back to the client table', () => {
  assert.equal(typed(U.analyzeCase(tc('amount: 75'), {}, { clientData: { amount: '150' } })).value, '75');
  assert.equal(typed(U.analyzeCase(tc('amount: TBD'), {}, { clientData: { amount: '150' } })).value, '150');
});

test('without any test data the step still asks', () => {
  const r = U.analyzeCase(tc(''), {}, {});
  assert.equal(typed(r).value, null);
  assert.ok(r.questions.some((q) => /^value:/.test(q.qid)));
});

test('downloads follow redirects, report progress and give a reason instead of "fetch failed"', async () => {
  const body = Buffer.alloc(300000, 7);
  const srv = http.createServer((req, res) => {
    if (req.url === '/old') { res.writeHead(302, { Location: '/file' }); return res.end(); }
    if (req.url === '/file') { res.writeHead(200, { 'Content-Length': body.length }); return res.end(body); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const seen = [];
    const got = await downloadFile(`${base}/old`, { onProgress: (p) => seen.push(p), fallback: false });
    assert.equal(got.length, body.length);
    assert.equal(seen.at(-1), 100);
    await assert.rejects(downloadFile(`${base}/missing`, { fallback: false }), /HTTP 404/);
  } finally { srv.close(); }
  await assert.rejects(downloadFile('http://127.0.0.1:1/x', { fallback: false }), (e) => !/fetch failed/.test(e.message) && /ECONNREFUSED/.test(e.message));
});
