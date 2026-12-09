'use strict';
/**
 * Test-case import model (chunks C10, C11).
 * - FIELDS: the standard fields, each with plain-language help and the column names teams commonly use.
 * - detectHeaderRow / autoMap: find the header row and map columns to fields automatically.
 * - buildCases: turn sheet rows into test cases. Text is kept VERBATIM (never reworded).
 */
const crypto = require('crypto');

const FIELDS = [
  { key: 'id', label: 'Test case ID', help: 'The unique ID of the test case, e.g. TC_LOGIN_001. Kept exactly as in your file.',
    synonyms: ['test case id', 'testcase id', 'tc id', 'tcid', 'case id', 'test id', 'id', 'test case no', 'test case number', 'tc no', 'tc number', 'test key', 'issue key', 'key', 'jira id', 'scenario id', 'id du cas', 'id cas', 'id cas de test', 'identifiant', 'identifiant du cas', 'reference', 'ref', 'n cas', 'numero du cas', 'numero cas de test', 'رقم الحالة', 'معرف الحالة', 'رقم حالة الاختبار', 'معرف حالة الاختبار'] },
  { key: 'serial', label: 'Serial number', help: 'A row counter such as "SI No". Used as the ID only when there is no ID column.',
    synonyms: ['si no', 'sl no', 's no', 'sno', 'sr no', 'serial no', 'serial number', 'no', '#', 'sequence', 'numero', 'n', 'رقم', 'م', 'التسلسل'] },
  { key: 'title', label: 'Test case name', help: 'Short name/summary of the test case.',
    synonyms: ['test case name', 'test case title', 'testcase name', 'title', 'name', 'summary', 'test name', 'scenario', 'test scenario', 'scenario name', 'titre', 'nom du cas', 'nom du test', 'intitule', 'scenario de test', 'العنوان', 'اسم الحالة', 'اسم حالة الاختبار', 'السيناريو'] },
  { key: 'description', label: 'Description', help: 'What the test case checks.',
    synonyms: ['description', 'test case description', 'test description', 'objective', 'purpose', 'test objective', 'objectif', 'description du cas', 'الوصف', 'وصف الحالة', 'الهدف'] },
  { key: 'preconditions', label: 'Preconditions', help: 'What must be true before starting (logged in, data available...).',
    synonyms: ['preconditions', 'precondition', 'pre condition', 'pre conditions', 'pre requisite', 'pre requisites', 'prerequisite', 'prerequisites', 'pre req', 'setup', 'preconditions', 'pre requis', 'prerequis', 'conditions prealables', 'الشروط المسبقة', 'المتطلبات المسبقة'] },
  { key: 'steps', label: 'Test steps', help: 'The actions to perform.',
    synonyms: ['steps', 'test steps', 'step', 'test step', 'steps to reproduce', 'procedure', 'actions', 'action', 'step description', 'test procedure', 'etapes', 'etapes de test', 'etapes du test', 'procedure', 'actions a realiser', 'الخطوات', 'خطوات الاختبار', 'خطوات التنفيذ'] },
  { key: 'testData', label: 'Test data', help: 'Input values used by the test (never invented by the agent).',
    synonyms: ['test data', 'data', 'input', 'inputs', 'input data', 'test input', 'donnees de test', 'donnees', 'jeu de donnees', 'بيانات الاختبار', 'البيانات'] },
  { key: 'expected', label: 'Expected result', help: 'What the app should show or do. Never changed by the agent.',
    synonyms: ['expected', 'expected result', 'expected results', 'expected outcome', 'expected behaviour', 'expected behavior', 'expected output', 'result expected', 'resultat attendu', 'resultats attendus', 'attendu', 'comportement attendu', 'النتيجة المتوقعة', 'النتائج المتوقعة'] },
  { key: 'priority', label: 'Priority', help: 'How important the test case is.', synonyms: ['priority', 'severity', 'importance', 'criticality', 'priorite', 'criticite', 'severite', 'الأولوية'] },
  { key: 'type', label: 'Test type', help: 'e.g. Functional, Regression, Smoke.', synonyms: ['type', 'test type', 'testing type', 'category', 'test category', 'type de test', 'categorie', 'نوع الاختبار', 'النوع'] },
  { key: 'polarity', label: 'Positive / negative', help: 'Whether the case checks the normal path or an error path.', synonyms: ['polarity', 'positive negative', 'positive/negative', 'scenario type', 'case type', 'nature'] },
  { key: 'module', label: 'Module', help: 'Area of the app, e.g. Login, Top-up.', synonyms: ['module', 'feature', 'component', 'area', 'functional area', 'epic', 'fonctionnalite', 'domaine', 'الوحدة', 'الميزة', 'الخدمة'] },
  { key: 'subModule', label: 'Sub-module', help: 'Smaller area inside the module.', synonyms: ['sub module', 'submodule', 'sub-module', 'sub feature', 'sub area', 'section', 'sous module', 'sous fonctionnalite', 'الوحدة الفرعية'] },
  { key: 'application', label: 'Application', help: 'Which app the case is for.', synonyms: ['application', 'app', 'app name', 'product', 'system'] },
  { key: 'platform', label: 'Platform', help: 'Android, iOS or both.', synonyms: ['platform', 'os', 'device', 'device type', 'mobile os', 'plateforme', 'المنصة'] },
  { key: 'automationStatus', label: 'Automation status (from your sheet)', help: 'If your sheet already tracks whether a case is automated.', synonyms: ['automation status', 'automated', 'automation', 'is automated', 'automatable'] },
  { key: 'actual', label: 'Actual result (ignored)', help: 'Results from manual runs. Kept but not used.', synonyms: ['actual', 'actual result', 'actual results', 'status', 'result', 'execution status', 'remarks', 'comments', 'comment', 'resultat obtenu', 'statut', 'commentaire', 'commentaires', 'remarques', 'النتيجة الفعلية', 'الحالة', 'ملاحظات'] },
];
const FIELD_KEYS = FIELDS.map((f) => f.key);
const MULTI_ROW_FIELDS = ['steps', 'expected', 'testData', 'preconditions'];

// accents are removed, not the letters ("Étapes" -> "etapes"), and Arabic letters are kept (MAA-007)
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[_\-/.:()]+/g, ' ')
  .replace(/[^a-z0-9#\u0600-\u06ff ]+/g, '').replace(/\s+/g, ' ').trim();
const SYN = FIELDS.flatMap((f) => f.synonyms.map((s) => ({ field: f.key, syn: norm(s) })));

function scoreHeader(h) {
  const n = norm(h); if (!n) return [];
  const out = [];
  for (const { field, syn } of SYN) {
    let score = 0;
    if (n === syn) score = 1;
    else if (syn.length >= 4 && (` ${n} `).includes(` ${syn} `)) score = 0.6 + 0.3 * (syn.length / n.length);
    if (score) out.push({ field, score });
  }
  const best = {}; out.forEach((o) => { if (!best[o.field] || best[o.field] < o.score) best[o.field] = o.score; });
  return Object.entries(best).map(([field, score]) => ({ field, score })).sort((a, b) => b.score - a.score);
}

/** Header row = the row (among the first 25) whose cells best match known column names. */
function detectHeaderRow(rows) {
  let best = { index: 0, score: 0 };
  rows.slice(0, 25).forEach((r, i) => {
    const s = r.reduce((acc, c) => acc + ((scoreHeader(c)[0] || {}).score || 0), 0);
    if (s > best.score + 0.01) best = { index: i, score: s };
  });
  return best.score >= 1.5 ? best.index : rows.findIndex((r) => r.filter((c) => String(c).trim()).length >= 2);
}

/** Map columns to fields. Each field is used once, best match wins. Returns [{col, header, field, confidence}]. */
function autoMap(headers) {
  const cands = [];
  headers.forEach((h, col) => scoreHeader(h).forEach(({ field, score }) => cands.push({ col, field, score })));
  cands.sort((a, b) => b.score - a.score);
  const usedCol = new Set(); const usedField = new Set(); const map = headers.map((h, col) => ({ col, header: h, field: '', confidence: 0 }));
  for (const c of cands) {
    if (usedCol.has(c.col) || usedField.has(c.field)) continue;
    map[c.col].field = c.field; map[c.col].confidence = Math.round(c.score * 100) / 100;
    usedCol.add(c.col); usedField.add(c.field);
  }
  return map;
}

/** "1. Open app\n2) Tap Login\nStep 3: ..." -> ['Open app', 'Tap Login', ...] (the original text is kept separately). */
function splitSteps(text) {
  const lines = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1) {
    // on one line: "1. a 2. b", "Step 1: a Step 2: b", "a) a b) b" (MAA-018) — only when the numbering really repeats
    const RULES = [[/^step\s*1\b/i, /\s+(?=step\s*\d{1,2}\s*[:.)-]?\s)/i], [/^1\s*[.):]\s/, /\s+(?=\d{1,2}[.):]\s)/], [/^a\)\s/, /\s+(?=[a-h]\)\s)/]];
    for (const [starts, re] of RULES) {
      if (!starts.test(lines[0])) continue;   // the cell must start with the numbering ("Tap Step 1 of 2" is one step)
      const inline = lines[0].split(re);
      if (inline.length > 1) return inline.map(stripNumber).filter(Boolean);
    }
  }
  return lines.map(stripNumber).filter(Boolean);
}
const stripNumber = (l) => l.replace(/^step\s*\d{1,3}\s*[.):\-]?\s*|^\d{1,3}\s*[.):\-]\s*|^[a-h]\)\s*|^[-*•●▪]\s*/i, '').trim();

function hashFields(fields) {
  const keys = Object.keys(fields).sort();
  return crypto.createHash('sha1').update(JSON.stringify(keys.map((k) => [k, fields[k]]))).digest('hex').slice(0, 16);
}

/**
 * Build test cases from rows.
 * @param rows      string[][] (whole sheet)
 * @param headerRow index of the header row
 * @param mapping   [{col, header, field}] (field '' = not used; kept as "extra")
 * @returns {{cases, issues, stats}}
 */
function buildCases(rows, headerRow, mapping, source = {}) {
  const fieldCol = {}; mapping.forEach((m) => { if (m.field) fieldCol[m.field] = m.col; });
  const extraCols = mapping.filter((m) => !m.field && String(m.header || '').trim());
  const issues = []; const cases = []; let cur = null; let generatedIds = false;
  const get = (r, f) => (fieldCol[f] !== undefined ? String(r[fieldCol[f]] === undefined ? '' : r[fieldCol[f]]) : '');
  // an ID column that is empty on every row is treated like no ID column: the agent numbers the cases (MAA-012)
  const idColEmpty = fieldCol.id !== undefined && !rows.slice(headerRow + 1).some((r) => String((r || [])[fieldCol.id] === undefined ? '' : r[fieldCol.id]).trim());
  if (idColEmpty) issues.push({ level: 'warning', text: 'The test case ID column is empty on every row, so the agent gave each case an ID itself (sheet name + row number).' });
  const hasIdCol = fieldCol.id !== undefined && !idColEmpty;

  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i] || []; const rowNo = i + 1;                                   // 1-based like the spreadsheet
    if (!r.some((c) => String(c).trim())) continue;
    const id = get(r, 'id').trim(); const serial = get(r, 'serial').trim();
    const startsCase = hasIdCol ? !!id : !!(serial || get(r, 'title').trim() || get(r, 'description').trim());
    if (!startsCase) {
      const cont = MULTI_ROW_FIELDS.filter((f) => get(r, f).trim());
      if (cur && cont.length) {                                                   // continuation row (merged-cell style sheets)
        cont.forEach((f) => { cur.fields[f] = cur.fields[f] ? `${cur.fields[f]}\n${get(r, f)}` : get(r, f); });
        cur.source.rows[1] = rowNo; continue;
      }
      issues.push({ level: 'warning', row: rowNo, text: `Row ${rowNo} has no ${hasIdCol ? 'test case ID' : 'name or number'} and was skipped.` });
      continue;
    }
    const fields = {};
    for (const f of FIELD_KEYS) { const v = get(r, f); if (v !== '') fields[f] = v; }
    const extra = {}; extraCols.forEach((m) => { const v = String(r[m.col] === undefined ? '' : r[m.col]); if (v.trim()) extra[m.header] = v; });
    let caseId = id;
    if (!caseId) { caseId = serial ? `${source.sheet || 'Sheet'}-${serial}` : `${source.sheet || 'Sheet'}-row${rowNo}`; generatedIds = true; }
    cur = { id: caseId, idGenerated: !id, fields, extra, source: { file: source.file || '', sheet: source.sheet || '', rows: [rowNo, rowNo] } };
    cases.push(cur);
  }

  // duplicates: keep both, make the key unique, and tell the user
  const seen = {};
  for (const c of cases) {
    const k = c.id.toLowerCase();
    seen[k] = (seen[k] || 0) + 1;
    c.key = seen[k] === 1 ? c.id : `${c.id}#${seen[k]}`;
    if (seen[k] === 2) issues.push({ level: 'error', row: c.source.rows[0], text: `Test case ID "${c.id}" appears more than once. The copies are kept as ${c.id}#2, #3… — please fix the IDs in your file.` });
  }
  for (const c of cases) {
    c.steps = splitSteps(c.fields.steps);
    c.hash = hashFields({ ...c.fields, ...Object.fromEntries(Object.entries(c.extra).map(([k, v]) => [`extra:${k}`, v])) });
    if (!c.fields.steps && !c.fields.expected) issues.push({ level: 'warning', row: c.source.rows[0], text: `${c.id} has no steps and no expected result. It can be imported but not automated until those are filled in.` });
    else if (!c.fields.expected) issues.push({ level: 'info', row: c.source.rows[0], text: `${c.id} has no expected result. The agent will not invent one — it will ask you.` });
  }
  if (!hasIdCol) issues.unshift({ level: 'warning', text: `No test-case ID column was found${generatedIds ? '. IDs were made from the sheet name and serial/row number. If you later insert or reorder rows, re-import may treat cases as new' : ''}. Tip: pick the ID column in the mapping if your file has one.` });
  if (fieldCol.steps === undefined) issues.unshift({ level: 'error', text: 'No "Test steps" column is mapped. Choose which column contains the steps.' });
  const stats = { cases: cases.length, withSteps: cases.filter((c) => c.fields.steps).length, withExpected: cases.filter((c) => c.fields.expected).length, multiRow: cases.filter((c) => c.source.rows[1] > c.source.rows[0]).length };
  return { cases, issues, stats };
}

/** Prompt for Copilot to suggest mappings for columns the rules couldn't place. Only headers are sent. */
function mappingPrompt(headers) {
  return `You map spreadsheet column headers of a manual TEST CASE sheet to standard fields.
Fields: ${FIELDS.map((f) => `${f.key} (${f.label})`).join('; ')}.
Headers (index: name): ${headers.map((h, i) => `${i}: ${JSON.stringify(h)}`).join(', ')}.
Return ONLY JSON like {"0":"id","3":"steps"} using field keys above. Leave out headers that match no field. Use each field at most once.`;
}

function parseMappingAnswer(text, headerCount) {
  const m = /\{[\s\S]*\}/.exec(String(text || '')); if (!m) return {};
  let obj; try { obj = JSON.parse(m[0]); } catch { return {}; }
  const out = {}; const used = new Set();
  for (const [k, v] of Object.entries(obj)) {
    const col = Number(k);
    if (Number.isInteger(col) && col >= 0 && col < headerCount && FIELD_KEYS.includes(v) && !used.has(v)) { out[col] = v; used.add(v); }
  }
  return out;
}

module.exports = { FIELDS, FIELD_KEYS, detectHeaderRow, autoMap, buildCases, splitSteps, hashFields, scoreHeader, mappingPrompt, parseMappingAnswer, norm };
