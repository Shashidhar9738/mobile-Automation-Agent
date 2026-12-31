'use strict';
/**
 * Framework v9: the steps to change an app's language, found automatically in the client's captured screens and
 * stored in the project's config/*.properties (language.open / language.option.<name>), so a run can be started
 * in any of the app's languages (Run page: App language).
 *  - the language list: a screen that shows 2 or more language names (in their own spelling or in English)
 *  - the button that opens it: a tappable element called "language" / "idioma" / "langue" / "sprache"..., or a
 *    tappable element whose text is a language name (the current language, shown at the top of a login screen)
 * Nothing is guessed: no list on any screen = nothing stored. Lines already in a config file are never changed.
 */
const fs = require('fs');
const path = require('path');
const { nodes } = require('../lab/screen');

/** [native name, English name, other spellings...] */
const LANGUAGES = [
  ['English', 'English', 'Inglés', 'Ingles', 'Anglais', 'Englisch'],
  ['Español', 'Spanish', 'Espanol', 'Castellano', 'Espagnol'],
  ['Français', 'French', 'Francais', 'Francés', 'Frances'],
  ['Português', 'Portuguese', 'Portugues'],
  ['Deutsch', 'German', 'Alemán', 'Allemand'],
  ['Italiano', 'Italian', 'Italien'],
  ['Nederlands', 'Dutch'],
  ['العربية', 'Arabic', 'Arabe', 'عربي'],
  ['हिन्दी', 'Hindi'],
  ['Kiswahili', 'Swahili'],
  ['Türkçe', 'Turkish'],
  ['Русский', 'Russian'],
  ['中文', 'Chinese', '简体中文', '繁體中文'],
  ['日本語', 'Japanese'],
  ['한국어', 'Korean'],
  ['Bahasa Indonesia', 'Indonesian'],
  ['Bahasa Melayu', 'Malay'],
  ['ไทย', 'Thai'],
  ['Tiếng Việt', 'Vietnamese'],
  ['বাংলা', 'Bengali'],
  ['தமிழ்', 'Tamil'],
  ['తెలుగు', 'Telugu'],
  ['ಕನ್ನಡ', 'Kannada'],
  ['मराठी', 'Marathi'],
  ['اردو', 'Urdu'],
  ['فارسی', 'Persian', 'Farsi'],
  ['Polski', 'Polish'],
  ['Română', 'Romanian'],
  ['Ελληνικά', 'Greek'],
  ['Amharic', 'አማርኛ'],
  ['Hausa'], ['Yorùbá', 'Yoruba'], ['Igbo'], ['isiZulu', 'Zulu'], ['Afrikaans'], ['Wolof'], ['Lingála', 'Lingala'],
];
const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const BY_NAME = new Map();
LANGUAGES.forEach((names, i) => names.forEach((n) => BY_NAME.set(plain(n), i)));
/** Index of the language a text names (exactly the whole text), or -1. */
const langOf = (text) => (BY_NAME.has(plain(text)) ? BY_NAME.get(plain(text)) : -1);
/** The language an accessibility name / id names: "english label", "lang_french" -> its index, or -1. */
function accLang(acc) {
  const words = plain(acc).split(/[^a-zÀ-￿]+/).filter(Boolean);
  for (const w of words) { const i = langOf(w); if (i >= 0) return i; }
  return -1;
}
const OPENER = /\blang(uage|ue)?s?\b|idioma|sprache|lingua|taal|\blocale\b|selected language|choose language/i;

/** All captured screens (.xml) of a client: screens/, explore sessions, lab sessions, recordings. */
function screenFiles(clientDir) {
  const out = [];
  const walk = (d, depth) => {
    let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile() && /\.xml$/i.test(e.name)) out.push(p);
    }
  };
  for (const sub of ['screens', 'lab', 'recordings']) walk(path.join(clientDir, sub), 0);
  return out;
}

/** The locator spec AppLanguage reads (id:, accessibilityId:, text:). */

/**
 * Finds the language steps in screen sources. Returns null when no language list was captured, else
 * { open, options: { name: spec }, checks: {}, from: [files] }. Option names are the spelling shown in the list
 * (its own spelling preferred when the list shows both, e.g. "French" and "Français").
 */
function detect(sources) {
  let best = null;
  const openers = new Map();   // spec -> score
  for (const { xml, file } of sources) {
    let ns; try { ns = nodes(xml); } catch { continue; }
    const app = ns.filter((n) => n.visible !== false);
    // the list: texts that name a language, 2+ different languages on one screen
    const cands = [];   // { i, spec, rank, shape }
    for (const n of app) {
      if (OPENER.test(`${n.acc} ${n.id}`)) continue;   // the button that opens the list is not an entry of it
      if (/\bsub\b|subtitle|description/i.test(n.acc)) continue;   // "French" under "Français": the same entry
      // an accessibility name that names the language ("english label") stays the same in every app language:
      // the safest way to tap it (the visible text may itself be translated or misspelled, e.g. "ĺngles")
      const byAcc = accLang(n.acc);
      const byText = langOf(n.text);
      const i = byAcc >= 0 ? byAcc : byText;
      if (i < 0) continue;
      const rank = (byAcc >= 0 ? 4 : 0) + (byText >= 0 && plain(n.text) === plain(LANGUAGES[i][0]) ? 2 : 0) + (n.clickable ? 1 : 0);
      // the naming pattern ("* label"): the entries of one list are named alike, so the most common pattern wins
      const shape = byAcc >= 0 ? plain(n.acc).split(/\s+/).map((w) => (langOf(w) >= 0 ? '*' : w)).join(' ') : '';
      cands.push({ i, spec: byAcc >= 0 ? `accessibilityId:${n.acc}` : `text:${n.text}`, rank, shape });
    }
    const shapes = new Map();
    for (const c of cands) if (c.shape) shapes.set(c.shape, (shapes.get(c.shape) || new Set()).add(c.i));
    const common = [...shapes.entries()].sort((a, b) => b[1].size - a[1].size)[0];
    const found = new Map();   // language index -> best candidate
    for (const c of cands) {
      const r = c.rank + (common && common[1].size >= 2 && c.shape === common[0] ? 8 : 0);
      const cur = found.get(c.i);
      if (!cur || r > cur.r) found.set(c.i, { spec: c.spec, r });
    }
    if (found.size >= 2 && (!best || found.size > best.found.size)) best = { found, file };
    // the opener: a tappable element named "language", or a tappable element showing one language (not a list)
    for (const n of app) {
      if (!n.clickable) continue;   // a title like "Choose language" is not the button
      const named = OPENER.test(`${n.acc} ${n.id}`);
      const showsLang = n.clickable && langOf(n.text) >= 0 && found.size < 2;
      if (!named && !showsLang) continue;
      const spec = named ? (OPENER.test(n.acc) ? `accessibilityId:${n.acc}` : `id:${n.id}`) : null;
      if (spec) openers.set(spec, (openers.get(spec) || 0) + 2 + (n.clickable ? 1 : 0));
      else openers.set('@current', (openers.get('@current') || 0) + 1);
    }
  }
  if (!best) return null;
  const options = {};
  for (const [i, { spec }] of best.found) options[LANGUAGES[i][0]] = spec;
  let open = [...openers.entries()].filter(([k]) => k !== '@current').sort((a, b) => b[1] - a[1]).map(([k]) => k)[0];
  if (!open && openers.has('@current')) {
    // the button shows the current language: any of the list's names, tappable
    const names = [...best.found.keys()].flatMap((i) => LANGUAGES[i].slice(0, 2));
    const uniq = [...new Set(names)];
    open = `xpath://*[@clickable='true' and (${uniq.map((t) => `@text=${xq(t)}`).join(' or ')})]`;
  }
  if (!open) return null;
  return { open, options, checks: {}, from: best.file };
}

const xq = (v) => (v.includes("'") ? `concat('${v.split("'").join("', \"'\", '")}')` : `'${v}'`);
/** java.util.Properties escaping for a key/value written as UTF-8 (read with an UTF-8 reader by the framework). */
const propKey = (s) => String(s).replace(/([\\:= #!])/g, '\\$1');
const propVal = (s) => String(s).replace(/\\/g, '\\\\').replace(/^\s/, '\\ ');

/**
 * Writes the steps into every config/*.properties of an agent-made project that has none yet.
 * Returns { written: [files], skipped: [files that already have language steps] }.
 */
function store(root, steps) {
  const dir = path.join(root, 'src', 'test', 'resources', 'config');
  const res = { written: [], skipped: [] };
  let files = []; try { files = fs.readdirSync(dir).filter((f) => /\.properties$/i.test(f)); } catch { return res; }
  for (const f of files) {
    const p = path.join(dir, f);
    const t = fs.readFileSync(p, 'utf8');
    if (/^\s*language\.(open|option\.)/m.test(t)) { res.skipped.push(f); continue; }
    const nl = t.includes('\r\n') ? '\r\n' : '\n';
    const lines = [
      '',
      '# The app\'s language for a run (framework v9), found by the agent in the captured screens',
      `# (${path.basename(steps.from || 'screens')}). Choose it on the Run page (App language) or -Dapp.language=<name>.`,
      '# Before every test the app is switched on its first screen: tap language.open, then the language.',
      `language.open=${propVal(steps.open)}`,
      ...Object.entries(steps.options).map(([k, v]) => `language.option.${propKey(k)}=${propVal(v)}`),
      ...Object.entries(steps.checks || {}).map(([k, v]) => `language.check.${propKey(k)}=${propVal(v)}`),
    ];
    if (!/^\s*app\.language\s*[=:]/m.test(t)) lines.push('app.language=');
    fs.writeFileSync(p, t.replace(/\s*$/, '') + nl + lines.join(nl) + nl);
    res.written.push(f);
  }
  return res;
}

/** Finds and stores the steps for a client's project when it has none. null when nothing was found. */
function ensure(clientDir, root) {
  const files = screenFiles(clientDir);
  if (!files.length) return null;
  const steps = detect(files.map((file) => { try { return { file, xml: fs.readFileSync(file, 'utf8') }; } catch { return { file, xml: '' }; } }));
  if (!steps) return null;
  return { steps, ...store(root, steps) };
}

/** key=value lines of a .properties text (keys unescaped). */
function readProps(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*((?:\\.|[^=:\s\\])+)\s*[=:]\s*(.*)$/.exec(line);
    if (m && !/^\s*[#!]/.test(line)) out[m[1].replace(/\\(.)/g, '$1')] = m[2].replace(/\\\\/g, '\\').trim();
  }
  return out;
}

/**
 * Framework v10: after a run, the texts the framework saw change with a language switch
 * (target/app-language-learned.properties) become language.check.<name> lines of the config files that store the
 * language steps and have no check for that language yet. A person's lines are never changed.
 * Returns { checks: { name: spec }, files: [config files written] } or null when nothing was learned.
 */
function learn(root, { since = 0 } = {}) {
  const file = path.join(root, 'target', 'app-language-learned.properties');
  let text; try { if (fs.statSync(file).mtimeMs < since - 2000) return null; text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const learned = Object.fromEntries(Object.entries(readProps(text)).filter(([k, v]) => k.startsWith('language.check.') && /^text:\S/.test(v)));
  if (!Object.keys(learned).length) return null;
  const dir = path.join(root, 'src', 'test', 'resources', 'config');
  let files = []; try { files = fs.readdirSync(dir).filter((f) => /\.properties$/i.test(f)); } catch { return null; }
  const res = { checks: {}, files: [] };
  for (const f of files) {
    const p = path.join(dir, f);
    const t = fs.readFileSync(p, 'utf8');
    const has = readProps(t);
    if (!Object.keys(has).some((k) => k.startsWith('language.option.'))) continue;
    const add = [];
    for (const [k, v] of Object.entries(learned)) {
      const name = k.slice('language.check.'.length);
      // the same language written with or without accents counts as there
      if (Object.keys(has).some((h) => h.startsWith('language.check.') && plain(h.slice(15)) === plain(name))) continue;
      add.push(`language.check.${propKey(name)}=${propVal(v)}`); res.checks[name] = v;
    }
    if (!add.length) continue;
    const nl = t.includes('\r\n') ? '\r\n' : '\n';
    const lines = ['# What shows the app is in that language, learned by the framework when it switched the language in a run', ...add];
    fs.writeFileSync(p, t.replace(/\s*$/, '') + nl + lines.join(nl) + nl);
    res.files.push(f);
  }
  try { fs.unlinkSync(file); } catch { /* kept */ }
  return res.files.length ? res : null;
}

module.exports = { detect, store, ensure, learn, readProps, screenFiles, langOf, LANGUAGES };
