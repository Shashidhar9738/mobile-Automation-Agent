'use strict';
/**
 * 0.10.29 App Lab: language check. Reads every screen of a recording (or a single capture) and flags what a user of the
 * app's language would trip over:
 *   untranslated   text in another language than the app's (e.g. English left in the Spanish app)
 *   mixed          one text mixing two languages
 *   placeholder    developer text: %s, {0}, null, undefined, NaN, string keys like home_title_label, "TODO", lorem ipsum
 *   cut            text cut off ("Transferenc…", or longer than its box)
 *   format         numbers / money written the other language's way (1,234.50 in a Spanish app), mixed currency signs
 * Works on recordings, so it needs no phone. The language is given (es, en, fr, pt, ar) or found from the screens.
 */
const SCR = require('./screen');

const WORDS = {
  en: 'the and you your for with from to of in on is are be this that please enter select send money balance home account transfer payment pay amount history settings profile help cancel back next continue confirm submit save done ok yes no close login log sign password forgot change new my all view details search notifications language receive request buy withdraw deposit card bank phone number name date time success failed error try again welcome hello',
  es: 'el la los las de del y en un una por para con su sus es son al que se mi tu este esta por favor introduzca ingrese seleccione enviar dinero saldo inicio cuenta transferencia pago pagar monto importe historial ajustes configuracion perfil ayuda cancelar atras siguiente continuar confirmar guardar listo aceptar si cerrar iniciar sesion contrasena olvido cambiar nuevo mis todos ver detalles buscar notificaciones idioma recibir solicitar comprar retirar depositar tarjeta banco telefono numero nombre fecha hora exito fallido error intentar otra vez bienvenido hola',
  fr: 'le la les de des du et en un une pour avec sur est sont au que se mon ton ce cette veuillez saisir selectionner envoyer argent solde accueil compte transfert paiement payer montant historique parametres profil aide annuler retour suivant continuer confirmer enregistrer valider oui non fermer connexion mot passe oublie changer nouveau mes tous voir details rechercher notifications langue recevoir demander acheter retirer deposer carte banque telephone numero nom date heure succes echec erreur reessayer bienvenue bonjour',
  pt: 'o a os as de do da e em um uma por para com seu sua e sao ao que se meu este esta por favor insira selecione enviar dinheiro saldo inicio conta transferencia pagamento pagar valor historico configuracoes perfil ajuda cancelar voltar proximo continuar confirmar salvar pronto sim nao fechar entrar senha esqueceu alterar novo meus todos ver detalhes pesquisar notificacoes idioma receber solicitar comprar sacar depositar cartao banco telefone numero nome data hora sucesso falhou erro tentar novamente bem-vindo ola',
};
const DICT = Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, new Set(v.split(/\s+/))]));
const SHARED = new Set(['error', 'ok', 'no', 'total', 'menu', 'email', 'internet', 'online', 'app', 'pin', 'otp', 'id', 'sms', 'qr', 'wifi', 'banco', 'normal', 'general', 'final', 'local', 'hotel', 'radio', 'taxi', 'video', 'web', 'mobile', 'cash', 'agente', 'agent', 'a', 'e', 'o', 'de', 'la', 'en', 'se', 'son', 'date', 'nombre', 'continuar', 'continue']);
const NAMES = { en: 'English', es: 'Spanish', fr: 'French', pt: 'Portuguese', ar: 'Arabic' };

const words = (t) => SCR.norm(t).replace(/[^a-z؀-ۿ\s'-]/g, ' ').split(/\s+/).filter((w) => w.length >= 2 || /^[ay]$/.test(w));

/** The language a text is most likely in, with its share of known words. { lang, score, counts } or null when unclear. */
function guess(text) {
  const t = String(text || '');
  if (/[؀-ۿ]/.test(t)) return { lang: 'ar', score: 1, counts: { ar: 1 } };
  const ws = words(t).filter((w) => !SHARED.has(w));
  if (!ws.length) return null;
  const counts = {};
  for (const [lang, set] of Object.entries(DICT)) counts[lang] = ws.filter((w) => set.has(w)).length;
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (!best[0][1] || best[0][1] === (best[1] || [])[1]) return null;
  return { lang: best[0][0], score: best[0][1] / ws.length, counts };
}

const PLACEHOLDER = [
  [/%(\d\$)?[sd@f]|\{\d+\}|\{\{\s*\w+\s*\}\}|\$\{\w+\}/, 'a fill-in mark that was never filled in'],
  [/^(null|undefined|nan|none|nil|\[object object\]|true|false)$/i, 'a raw program value'],
  [/\b(null|undefined|NaN)\b/, 'a raw program value inside the text'],
  [/^[a-z]+(_[a-z0-9]+){2,}$/, 'a translation key instead of the text'],
  [/\b(lorem ipsum|todo|fixme|placeholder|test string|xxx+)\b/i, 'placeholder text'],
];

/** Number / money format against the language: Spanish, French, Portuguese write 1.234,50; English 1,234.50. */
function formatProblem(text, lang) {
  const t = String(text);
  const comma = ['es', 'fr', 'pt'].includes(lang);
  if (comma && /\b\d{1,3}(,\d{3})+\.\d{1,2}\b/.test(t)) return 'the number uses English separators (1,234.50); this language writes 1.234,50';
  if (lang === 'en' && /\b\d{1,3}(\.\d{3})+,\d{1,2}\b/.test(t)) return 'the number uses continental separators (1.234,50); English writes 1,234.50';
  return null;
}

/** Is a text probably longer than its box (single line, measured roughly: average letter ≈ 0.55 × line height)? */
function looksCut(n) {
  const t = n.text || '';
  // only what the screen itself shows is trusted: the app shortened the text with "…" (box sizes are not reliable)
  if (/\S(…|\.\.\.)$/.test(t) && t.length > 4 && !/^(loading|cargando|please wait|espere)/i.test(t)) return 'the text ends with "…": the app shortened it to fit';
  return null;
}

/**
 * Check screens.
 * @param screens [{ name, xml }]
 * @param o.lang  the app's language; found from the screens when not given
 * @returns { lang, langName, found: bool, findings:[{screen, kind, text, why, bounds}], counts, screens }
 */
function audit(screens, { lang = '', appPackage = '' } = {}) {
  // only the app's own texts: the status bar, notifications and the keyboard belong to other apps
  const raw = screens.map((s) => ({ ...s, nodes: SCR.nodes(s.xml) }));
  let pkg = appPackage;
  if (pkg && !raw.some((s) => s.nodes.some((n) => n.pkg === pkg))) pkg = '';   // screens of another build id (e.g. a .uat app)
  if (!pkg) {
    const t = {}; for (const s of raw) for (const n of s.nodes) if (n.pkg && n.text) t[n.pkg] = (t[n.pkg] || 0) + 1;
    pkg = (Object.entries(t).filter(([p]) => !/systemui|inputmethod|launcher|^android$/.test(p)).sort((a, b) => b[1] - a[1])[0] || [''])[0];
  }
  const all = raw.map((s) => ({ ...s, nodes: pkg ? s.nodes.filter((n) => !n.pkg || n.pkg === pkg) : s.nodes }));
  let L = String(lang || '').toLowerCase().slice(0, 2);
  const found = !L;
  if (!L) {
    const tally = {};
    for (const s of all) for (const n of s.nodes) { const g = guess(n.text); if (g && g.score >= 0.5) tally[g.lang] = (tally[g.lang] || 0) + 1; }
    L = (Object.entries(tally).sort((a, b) => b[1] - a[1])[0] || ['en'])[0];
  }
  const findings = []; const seen = new Set();
  const add = (screen, kind, text, why, n) => { const k = `${kind}|${text}`; if (seen.has(k)) { const f = findings.find((x) => x.key === k); if (f && !f.screens.includes(screen)) f.screens.push(screen); return; } seen.add(k); findings.push({ key: k, screen, screens: [screen], kind, text, why, bounds: n && n.bounds }); };
  const currencies = new Set();
  for (const s of all) {
    for (const n of s.nodes) {
      if (!n.visible) continue;
      const t = (n.text || '').trim(); if (!t) continue;
      for (const [re, why] of PLACEHOLDER) if (re.test(t)) { add(s.name, 'placeholder', t, `Looks like ${why}.`, n); break; }
      if (/^[\d\s.,:/+%()-]+$/.test(t) || t.length < 3 || /^[A-Z]{2,5}$/.test(t)) continue;
      const g = guess(t);
      if (g && g.lang !== L && g.score >= 0.5 && words(t).filter((w) => !SHARED.has(w)).length >= 1 && !(L === 'ar' && /[؀-ۿ]/.test(t))) add(s.name, 'untranslated', t, `${NAMES[g.lang] || g.lang} text in the ${NAMES[L] || L} app.`, n);
      else if (g && L !== 'ar' && g.counts && g.counts[L] >= 2 && Object.entries(g.counts).some(([k, v]) => k !== L && v >= 2 && !words(t).filter((w) => DICT[k].has(w)).every((w) => DICT[L].has(w)))) add(s.name, 'mixed', t, `Mixes ${NAMES[L]} with ${NAMES[Object.entries(g.counts).find(([k, v]) => k !== L && v >= 2)[0]]}.`, n);
      const cut = looksCut(n); if (cut) add(s.name, 'cut', t, `Looks cut off: ${cut}.`, n);
      const f = formatProblem(t, L); if (f) add(s.name, 'format', t, `Number format: ${f}.`, n);
      for (const m of t.matchAll(/(XAF|FCFA|CFA|USD|EUR|\$|€|£)/g)) currencies.add(m[1]);
    }
  }
  if (currencies.size > 1) add('(all screens)', 'format', [...currencies].join(' / '), `Several currency signs are used for money: ${[...currencies].join(', ')}. Check that the app uses one consistently.`, null);
  const counts = findings.reduce((a, f) => ({ ...a, [f.kind]: (a[f.kind] || 0) + 1 }), {});
  return { lang: L, langName: NAMES[L] || L, found, findings: findings.map(({ key, ...f }) => f), counts, screens: all.length };
}

module.exports = { audit, guess, looksCut, formatProblem, PLACEHOLDER, NAMES };
