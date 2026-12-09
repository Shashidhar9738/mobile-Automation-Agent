'use strict';
/**
 * Minimal in-memory ZIP reader (stored + deflate), enough for .xlsx / .ods files. No dependencies.
 * Reads the central directory, so data descriptors and ZIP64-free archives up to 4 GB work.
 */
const zlib = require('zlib');

function readZip(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  // find End Of Central Directory (signature 0x06054b50) scanning backwards over the optional comment
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file is not a valid Excel/ODS file (it is not a ZIP archive).');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('The file is damaged (bad ZIP directory).');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28); const extraLen = buf.readUInt16LE(p + 30); const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.set(name, { method, compSize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    names: () => [...entries.keys()],
    has: (name) => entries.has(name),
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const lp = e.localOff;
      if (buf.readUInt32LE(lp) !== 0x04034b50) throw new Error('The file is damaged (bad ZIP entry).');
      const start = lp + 30 + buf.readUInt16LE(lp + 26) + buf.readUInt16LE(lp + 28);
      const data = buf.subarray(start, start + e.compSize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return zlib.inflateRawSync(data);
      throw new Error(`Unsupported compression method ${e.method} in ${name}.`);
    },
    text(name) { const b = this.read(name); return b ? b.toString('utf8') : null; },
  };
}

module.exports = { readZip };
