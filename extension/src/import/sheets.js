'use strict';
/**
 * Spreadsheet readers (chunk C10): .xlsx/.xlsm, .ods, .csv/.tsv/.txt -> { sheets: [{ name, rows: string[][] }] }.
 * Every cell value is returned as text exactly as the user sees it (no trimming of inner text), so test-case
 * descriptions stay verbatim. No dependencies.
 */
const fs = require('fs');
const path = require('path');
const { readZip } = require('../core/zipReader');

const MAX_ROWS = 50000;

function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}
const attr = (tag, name) => { const m = new RegExp(`\\b${name.replace(':', '\\:')}\\s*=\\s*"([^"]*)"`).exec(tag); return m ? decodeXml(m[1]) : null; };

// ---------------------------------------------------------------- XLSX

/** Excel escapes control characters as _xHHHH_ (e.g. _x000D_ for carriage return). */
const decodeOoxmlEscapes = (s) => s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

function textOfRuns(xml) {
  // all <t> inside, except phonetic runs <rPh>
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = ''; const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\s*\/>/g; let m;
  while ((m = re.exec(clean))) out += m[1] ? decodeXml(m[1]) : '';
  return decodeOoxmlEscapes(out).replace(/\r\n?/g, '\n');
}

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)[0]; let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
function dateStyles(stylesXml) {
  const result = new Set(); if (!stylesXml) return result;
  const custom = {}; const nf = /<numFmt\b[^>]*>/g; let m;
  while ((m = nf.exec(stylesXml))) custom[attr(m[0], 'numFmtId')] = attr(m[0], 'formatCode') || '';
  const xfs = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml) || [])[1] || '';
  const xre = /<xf\b[^>]*?(\/>|>)/g; let i = 0;
  while ((m = xre.exec(xfs))) {
    const id = Number(attr(m[0], 'numFmtId'));
    const code = custom[id];
    const isDate = BUILTIN_DATE_FORMATS.has(id) || (code && /(^|[^"\\])[dmyhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/^[#0.,%\s]+$/.test(code));
    if (isDate) result.add(i);
    i++;
  }
  return result;
}
function excelSerialToText(v, date1904) {
  const n = Number(v); if (!Number.isFinite(n)) return v;
  const ms = Math.round((n + (date1904 ? 1462 : 0) - 25569) * 86400000);
  const d = new Date(ms); if (Number.isNaN(d.getTime())) return v;
  const iso = d.toISOString();
  return n % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
}

function readXlsx(buf) {
  const zip = readZip(buf);
  const wb = zip.text('xl/workbook.xml');
  if (!wb) throw new Error('This file is not an Excel workbook (.xlsx).');
  const date1904 = /<workbookPr\b[^>]*date1904\s*=\s*"(1|true)"/.test(wb);
  const rels = {}; const relXml = zip.text('xl/_rels/workbook.xml.rels') || '';
  for (const m of relXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const target = attr(m[0], 'Target') || '';
    rels[attr(m[0], 'Id')] = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const shared = []; const ss = zip.text('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\s*\/>/g)) shared.push(m[1] ? textOfRuns(m[1]) : '');
  const dates = dateStyles(zip.text('xl/styles.xml'));
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = attr(m[0], 'name'); const rid = attr(m[0], 'r:id');
    if (attr(m[0], 'state') === 'hidden' || attr(m[0], 'state') === 'veryHidden') continue;
    const xml = zip.text(rels[rid]); if (!xml) continue;
    const rows = []; let lastRow = 0;
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rnum = Number(attr(rm[1], 'r')) || lastRow + 1; lastRow = rnum;
      if (rnum > MAX_ROWS) break;
      const cells = [];
      for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = cm[1]; const body = cm[2] || ''; const ref = attr(a, 'r');
        const idx = ref ? colIndex(ref) : cells.length; const t = attr(a, 't'); const s = Number(attr(a, 's'));
        const v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
        let val = '';
        if (t === 's') val = shared[Number(v)] || '';
        else if (t === 'inlineStr') val = textOfRuns((/<is>([\s\S]*?)<\/is>/.exec(body) || [])[1] || '');
        else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else if (t === 'str' || t === 'e') val = v !== undefined ? decodeOoxmlEscapes(decodeXml(v)) : '';
        else if (v !== undefined) val = dates.has(s) ? excelSerialToText(v, date1904) : decodeXml(v);
        cells[idx] = val;
      }
      for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = '';
      rows[rnum - 1] = cells;
    }
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    sheets.push({ name, rows: trimRows(rows) });
  }
  return { format: 'xlsx', sheets };
}

// ---------------------------------------------------------------- ODS

function odsText(cellXml) {
  const paras = [];
  for (const m of cellXml.matchAll(/<text:(?:p|h)\b[^>]*?(?:\/>|>([\s\S]*?)<\/text:(?:p|h)>)/g)) {
    let s = m[1] || '';
    s = s.replace(/<text:s\b[^>]*?(?:text:c="(\d+)")?[^>]*\/>/g, (_, c) => ' '.repeat(Number(c) || 1))
      .replace(/<text:tab\b[^>]*\/>/g, '\t').replace(/<text:line-break\b[^>]*\/>/g, '\n')
      .replace(/<text:note\b[\s\S]*?<\/text:note>/g, '')
      .replace(/<[^>]+>/g, '');
    paras.push(decodeXml(s));
  }
  return paras.join('\n');
}

function readOds(buf) {
  const zip = readZip(buf);
  const xml = zip.text('content.xml');
  if (!xml) throw new Error('This file is not an OpenDocument spreadsheet (.ods).');
  const sheets = [];
  // hidden sheets: their table style has table:display="false"
  const hiddenStyles = new Set();
  for (const sm of xml.matchAll(/<style:style\b([^>]*)>([\s\S]*?)<\/style:style>/g)) {
    if (attr(sm[1], 'style:family') === 'table' && /table:display\s*=\s*"false"/.test(sm[2])) hiddenStyles.add(attr(sm[1], 'style:name'));
  }
  for (const tm of xml.matchAll(/<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g)) {
    if (hiddenStyles.has(attr(tm[1], 'table:style-name'))) continue;
    const name = attr(tm[1], 'table:name') || `Sheet${sheets.length + 1}`;
    const rows = []; let pendingEmpty = 0;
    for (const rm of tm[2].matchAll(/<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const rep = Math.min(Number(attr(rm[1], 'table:number-rows-repeated')) || 1, MAX_ROWS);
      const cells = []; let trailingEmpty = 0;
      for (const cm of (rm[2] || '').matchAll(/<table:(table-cell|covered-table-cell)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:\1>)/g)) {
        const crep = Number(attr(cm[2], 'table:number-columns-repeated')) || 1;
        let val = cm[3] ? odsText(cm[3]) : '';
        if (!val) { const vt = attr(cm[2], 'office:value-type'); if (vt === 'boolean') val = String(attr(cm[2], 'office:boolean-value')).toUpperCase(); else if (vt) val = attr(cm[2], 'office:date-value') || attr(cm[2], 'office:value') || ''; }
        if (!val) { trailingEmpty += crep; continue; }
        for (let k = 0; k < trailingEmpty; k++) cells.push('');
        trailingEmpty = 0;
        for (let k = 0; k < Math.min(crep, 1000); k++) cells.push(val);
      }
      if (!cells.length) { pendingEmpty += rep; continue; }
      for (let k = 0; k < Math.min(pendingEmpty, MAX_ROWS); k++) rows.push([]);
      pendingEmpty = 0;
      for (let k = 0; k < rep && rows.length < MAX_ROWS; k++) rows.push(cells.slice());
    }
    sheets.push({ name, rows: trimRows(rows) });
  }
  return { format: 'ods', sheets };
}

// ---------------------------------------------------------------- CSV

function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''), encoding: bom ? 'utf-8' : 'utf-8 (no BOM)' }; } catch { return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'windows-1252' }; }
}

function detectDelimiter(text) {
  const firstLines = []; let inQ = false; let cur = '';
  for (const ch of text.slice(0, 20000)) {
    if (ch === '"') inQ = !inQ;
    if (ch === '\n' && !inQ) { firstLines.push(cur); cur = ''; if (firstLines.length >= 5) break; } else if (!inQ) cur += ch;
  }
  if (cur && firstLines.length < 5) firstLines.push(cur);
  const score = (d) => { const counts = firstLines.map((l) => l.split(d).length - 1); return counts[0] > 0 && counts.every((c) => c === counts[0]) ? counts[0] * 2 : Math.max(0, ...counts); };
  return [',', ';', '\t', '|'].map((d) => [d, score(d)]).sort((a, b) => b[1] - a[1])[0][0];
}

/** @param info optional: gets { unclosedQuoteRow } when a quoted cell never closes (MAA-019) */
function parseCsv(text, delimiter, info = {}) {
  const d = delimiter || detectDelimiter(text);
  const rows = []; let row = []; let field = ''; let inQ = false; let i = 0; let qRow = 0;
  while (i < text.length) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } inQ = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { inQ = true; qRow = rows.length + 1; i++; continue; }
    if (c === d) { row.push(field); field = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; if (rows.length >= MAX_ROWS) break; continue; }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (inQ) info.unclosedQuoteRow = qRow;
  return rows.map((r) => r.map((v) => v.replace(/\r\n?/g, '\n')));
}

function readCsv(buf, name) {
  const { text, encoding } = decodeText(buf);
  const delim = /\.tsv$/i.test(name || '') ? '\t' : undefined;
  const warnings = [];
  const ascii = !/[^\x00-\x7f]/.test(buf.toString('latin1'));
  if (!encoding.startsWith('utf-8') && !encoding.startsWith('utf-16') && !ascii) {   // UTF-8 with or without BOM is fine (MAA-008)
    warnings.push('This CSV was saved in an older text format, so special characters (such as ≥, €, accents) may already have been lost when it was saved — they may show as "?". To be safe, upload the Excel file (.xlsx) instead, or in Excel use Save As → "CSV UTF-8".');
  }
  const info = {}; const rows = trimRows(parseCsv(text, delim, info));
  if (info.unclosedQuoteRow) warnings.push(`Line ${info.unclosedQuoteRow} of the CSV starts a quoted cell (") that is never closed, so everything after it was read into that one cell. Check that line in the file, add the missing closing quote and import again.`);
  return { format: 'csv', encoding, warnings, sheets: [{ name: path.basename(name || 'CSV', path.extname(name || '')), rows }] };
}

// ---------------------------------------------------------------- common

/** Drop trailing empty rows and trailing empty cells. */
function trimRows(rows) {
  const out = rows.map((r) => { const c = r.slice(); while (c.length && String(c[c.length - 1]).trim() === '') c.pop(); return c; });
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

function readSpreadsheet(filePath) {
  const buf = fs.readFileSync(filePath); const name = path.basename(filePath);
  const ext = path.extname(name).toLowerCase();
  if (ext === '.xls') throw new Error('Old Excel files (.xls) can\'t be read. In Excel, choose File → Save As → "Excel Workbook (*.xlsx)" and upload that file.');
  const isZip = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
  if (isZip) {
    const zip = readZip(buf);
    if (zip.has('xl/workbook.xml')) return readXlsx(buf);
    if (zip.has('content.xml')) return readOds(buf);
    throw new Error('This file is a ZIP but not an Excel or ODS spreadsheet.');
  }
  if (['.csv', '.tsv', '.txt'].includes(ext)) return readCsv(buf, name);
  throw new Error(`"${name}" is not a supported file. Please upload Excel (.xlsx), OpenDocument (.ods) or CSV (.csv).`);
}

module.exports = { readSpreadsheet, readXlsx, readOds, readCsv, parseCsv, detectDelimiter, decodeXml };
