'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { solidPng, crc32 } = require('../src/ai/png');

test('crc32 standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('solidPng produces a valid PNG of the right size and colour', () => {
  const png = Buffer.from(solidPng(4, 3, [220, 20, 20]));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 4);
  assert.equal(png.readUInt32BE(20), 3);
  const idatLen = png.readUInt32BE(33);
  assert.equal(png.subarray(37, 41).toString(), 'IDAT');
  const raw = zlib.inflateSync(png.subarray(41, 41 + idatLen));
  assert.equal(raw.length, 3 * (1 + 4 * 3));
  assert.deepEqual([...raw.subarray(1, 4)], [220, 20, 20]);
});
