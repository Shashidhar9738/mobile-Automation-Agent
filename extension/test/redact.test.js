'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { redactKeys } = require('../src/run/runner');

test('redactKeys hides key and password values however they are printed', () => {
  const out = redactKeys('accessKey: LT_abc123... user=x access_key=SECRET1, "apiKey":"k2" password = p4ss');
  assert.ok(!/LT_abc123|SECRET1|k2|p4ss/.test(out), out);
  assert.match(out, /accessKey: \*\*\*\*/);
  assert.match(out, /user=x/, 'other values stay readable');
});
