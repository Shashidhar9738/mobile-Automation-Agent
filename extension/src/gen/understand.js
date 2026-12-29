'use strict';
/**
 * Test-case understanding (chunks C22, C23).
 * Turns a whole test case (preconditions, steps, test data, expected results) into a structured plan.
 * Every step and check is labelled:
 *   explicit           – clearly written in the test case
 *   interpreted        – worked out by rules or Copilot from the wording (shown for review)
 *   needs-confirmation – the agent will not guess; a person must answer the question
 * Values are NEVER invented: they come from the step text, the Test data column, or the user's answer.
 */

const CATEGORY = { EXPLICIT: 'explicit', INTERPRETED: 'interpreted', CONFIRM: 'needs-confirmation' };
const SECRET_WORDS = /\b(pin|password|passcode|otp|one[- ]time|cvv|secret|token)\b/i;

/** "User: SY1\nAmount: 500; PIN = from test data" -> { user: 'SY1', amount: '500', pin: null } (null = not given) */
function parseTestData(text) {
  const out = {};
  for (const part of String(text || '').split(/\n|;/)) {
    const m = /^\s*([^:=]{1,40}?)\s*[:=]\s*(.*?)\s*$/.exec(part);
    if (!m) continue;
    const key = dataKey(m[1]); if (!key) continue;
    const v = m[2].replace(/^["'](.*)["']$/, '$1');
    out[key] = !v || /^(from test data|tbd|tba|n\/?a|todo|to be (provided|confirmed)|any|valid|-)$/i.test(v) ? null : v;
  }
  return out;
}
/** 0.10.28: a step's wording, for reusing an answer across test cases ("2. Confirm with PIN." = "confirm with pin"). */
const normStep = (t) => String(t || '').toLowerCase().replace(/^\s*\d+[.)]\s*/, '').replace(/[^a-z0-9&>]+/g, ' ').trim();
const dataKey = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// 0.10.27: a step done by someone else or on another phone ("Admin approves", "Payer clicks Approve", "Device 2: ...")
const ACTOR = /^(?:\d+[.)]\s*)?(admin(?:istrator)?|back ?office|maker|checker|another (?:customer|user)|other (?:customer|user)|second (?:customer|user)|new customer|receiver|payer|payee|requester|referrer|chairperson|(?:approved )?member|device\s*\d+)\b\s*:?/i;
const OTHER_PHONE = /\b(?:on|from|with) (?:device\s*[2-9]|another (?:device|phone)|second (?:device|phone))\b/i;
// 0.10.27: verbs that can start the last part of a path ("Send money > enter amount")
const VERB_START = /^(?:tap|click|press|hit|select|choose|touch|enter|type|input|fill|key in|open|verify|check|validate|observe|scroll|swipe|wait|go|navigate|leave|keep|set|search|confirm|submit|save|add|edit|update|delete|remove|upload|download|share|apply|allow|approve|reject|log ?in|log ?out|sign ?in|sign ?out|create|invite|join|withdraw|perform|repeat|try|enable|disable|turn|tick|untick|uncheck|change|view)\b/i;

/** Split "Leave amount empty and tap Next" / "Enter PIN, then tap Confirm" into separate actions. */
function splitCompound(step) {
  const raw = String(step);
  if (ACTOR.test(raw) || OTHER_PHONE.test(raw)) return [raw.trim()];
  // 0.10.28: "Select India from the Country dropdown" = open the dropdown, then pick the option
  const dd = /^\s*(?:\d+[.)]\s*)?(?:select|choose|pick)\s+["“']?(.+?)["”']?\s+(?:from|in)\s+(?:the\s+)?(.+?)\s+(?:dropdown|drop-down|list|picker|spinner)\s*[.!]*$/i.exec(raw);
  if (dd && dd[1].split(/\s+/).length <= 5) return [`Tap ${dd[2].trim()}`, `Tap ${dd[1].trim()}`];
  // 0.10.27: "Settings > Change PIN" / "Send money > enter amount" = tap each screen on the path, then the last part
  if (/\s>\s/.test(raw)) {
    const segs = raw.replace(/^\s*(?:\d+[.)]\s*)?/, '').split(/\s+>\s+/).map((x) => x.trim().replace(/^(?:go to|navigate to|open)\s+/i, '')).filter(Boolean);
    if (segs.length > 1) {
      const last = segs.pop();
      // "Change PIN" / "Delete my profile" are usually menu labels: an action the agent cannot read is tapped when it is short
      const known = VERB_START.test(last) && splitCompound(last).every((p) => parseAction(p, {}).action !== 'unknown');
      const label = !known && !/,|\band\b|\s\/\s/i.test(last) && last.replace(/[.!]+$/, '').split(/\s+/).length <= 4;
      return [...segs.map((x) => `Tap ${x}`), ...(known || !label ? splitCompound(VERB_START.test(last) || !label ? last : `Tap ${last}`) : [`Tap ${last.replace(/[.!]+$/, '')}`])];
    }
  }
  return raw.split(/\s*(?:,\s*then\s+|;\s*|\s+and then\s+|\s+then\s+|\s+and\s+(?=(?:tap|click|press|enter|type|select|choose|open|verify|check|scroll|swipe|wait|go|navigate|leave)\b))/i)
    .map((s) => s.trim()).filter(Boolean)
    // "Enter mobile number and PIN" = two fields: one typing step each (each field gets its own value and element)
    .flatMap((s) => {
      const m = /^((?:\d+[.)]\s*)?(?:enter|type|input|fill in|fill))\s+(?:the\s+)?(.+?)\s*(?:,\s*|\s+and\s+)(?:the\s+)?([^,]+?)\.?$/i.exec(s);
      if (!m || /\b(?:in|into|on)\b/i.test(m[3]) || m[2].split(/\s+/).length > 6 || m[3].split(/\s+/).length > 4) return [s];
      return [`${m[1]} ${m[2]}`, `${m[1]} ${m[3]}`];
    });
}

const FILLER = /^(on|the|a|an|to|into|in)\s+/i;
const TRAIL = /\s+(button|btn|link|tab|icon|option|menu item|menu|field|box|textbox|text box|input|checkbox|toggle|switch)$/i;
function cleanTarget(t) {
  let s = String(t || '').trim().replace(/[.!]+$/, '').replace(/^["'](.*)["']$/, '$1');
  for (let i = 0; i < 3; i++) s = s.replace(FILLER, '');
  const kind = (TRAIL.exec(s) || [])[1];
  s = s.replace(TRAIL, '').trim();
  return { name: s, kindHint: kind ? kind.toLowerCase() : null };
}
const quoted = (s) => { const m = /["“'‘]([^"”'’]+)["”'’]/.exec(s); return m ? m[1] : null; };

/**
 * 0.10.27: why a target is too vague to find one element on the screen (null = clear enough).
 * The agent asks instead of guessing: a guessed target makes a script that taps the wrong thing or fails.
 */
const PRONOUN = /^(?:it|this|that|them|these|those|here|there|same|the same|above|below|one|all|everything|something|anything)$/i;
const GENERIC = /^(?:button|btn|option|options|field|fields|link|links|icon|icons|item|items|element|elements|tab|tabs|menu|screen|page|record|entry|row|value|values|detail|details|data|info|information|it)$/i;
const VAGUE_ADJ = /^(?:required|respective|appropriate|relevant|corresponding|desired|particular|necessary|mandatory|any|some|all|each|every|other|another|same|given|above|below|following|mentioned)\b/i;
function vagueTarget(name) {
  const n = String(name || '').trim();
  if (!n) return 'it does not say which element';
  if (PRONOUN.test(n)) return `"${n}" does not say which element`;
  if (GENERIC.test(n)) return `"${n}" does not say which one: give its label as the app shows it`;
  if (VAGUE_ADJ.test(n)) return `"${n}" does not name one element: give its label as the app shows it`;
  if (/,|\s\/\s|[A-Za-z]\/[A-Za-z]|\band\s+(?:observe|verify|check|see|enter|type|select|confirm|download|share|open|search|tap|click|submit|save|re-?log ?in|log ?in|log ?out|sign ?in|try)\b/i.test(n)) return 'it holds several actions or choices in one step';
  if (n.split(/\s+/).length > 6) return 'it is too long to be one button or label';
  return null;
}
/** "Tap Login (top right) on the home screen" -> "Login": where an element is, is not part of its name. */
const stripPlace = (t) => String(t || '').replace(/\s*\([^)]*\)/g, ' ').replace(/\s+(?:again|once more)\s*[.!]*$/i, '')
  .replace(/\s+(?:(?:which|that)\s+is\s+)?(?:available|present|displayed|shown|located|given|visible)?\s*(?:on|in|at|from|under)\s+(?:the\s+)?(?:[\w&'-]+\s+){0,3}(?:screen|page|section|dashboard|popup|pop-up|dialog|bottom sheet|header|footer|toolbar)\s*[.!]*$/i, '')
  .replace(/\s+/g, ' ').trim();
const unclear = (s, why) => ({ action: 'unknown', text: s, unclear: why, category: CATEGORY.CONFIRM,
  question: `This step is not clear enough to automate: "${s}" (${why}). Write exactly what to do, one action at a time, with the label shown in the app, e.g. "Tap Send money, then tap Confirm".` });

/**
 * Understand one action sentence.
 * @returns {{action, target?, kindHint?, value?, valueFrom?, category, note?}}
 */
function parseAction(text, data) {
  let s = String(text).trim().replace(/^\d+[.)]\s*/, '');
  let m;
  // 0.10.27: done by another person or on another phone: one test on one phone cannot do it, so say so plainly
  if ((m = ACTOR.exec(s)) || OTHER_PHONE.test(s)) {
    const who = m ? m[1] : 'another phone';
    return { action: 'unknown', text: s, unclear: 'other-actor', category: CATEGORY.CONFIRM,
      question: `"${s}" involves ${/phone|device/i.test(who) ? who.toLowerCase() : `another person (${who})`}. One test runs on one phone as one user, so it cannot do another person's or another phone's part. If this phone does it, write what to tap (e.g. "Tap Approve"). Otherwise answer "skip", automate the other part as its own test case, or mark this case as cannot be automated.` };
  }
  // 0.10.27: "User taps Login" / "Clicks on Reject" = "Tap Login" / "Click on Reject"
  s = s.replace(/^(?:the\s+)?(?:user|customer|tester)\s+(?:should\s+|will\s+|can\s+|must\s+)?/i, '')
    .replace(/^(taps|clicks|presses|selects|chooses|touches|enters|types|opens|navigates|scrolls|swipes|waits|verifies|checks|searches|observes|leaves)\b/i,
      (v) => ({ touches: 'touch', presses: 'press', searches: 'search', verifies: 'verify' }[v.toLowerCase()] || v.slice(0, -1)));
  // 0.10.28: more everyday phrasings, mapped onto actions the generators already write
  if ((m = /^(?:search|look)\s+for\s+["“']?(.+?)["”']?\s*[.!]*$/i.exec(s))) {
    return { action: 'type', target: 'Search', kindHint: 'field', dataKey: 'search', value: m[1].trim(), valueFrom: 'step', category: CATEGORY.INTERPRETED,
      note: `Types "${m[1].trim()}" into the Search field. If the app needs a tap on a search icon first, add "Tap Search" before it.` };
  }
  if ((m = /^(?:swipe|scroll)\s+(?:through\s+)?(?:the\s+)?(?:banners?|carousel|slides?|offers?)(?:\s+(left|right))?\s*[.!]*$/i.exec(s))) {
    const dir = (m[1] || 'left').toLowerCase();
    return { action: 'swipe', value: dir, category: CATEGORY.INTERPRETED, note: `Swipes ${dir} once on the screen (the banner area is not known; record the step for an exact swipe).` };
  }
  if (/^(?:pull\s+(?:down\s+)?to\s+refresh|refresh(?:\s+the)?(?:\s+(?:screen|page|home|list))?)\s*[.!]*$/i.test(s)) {
    return { action: 'swipe', value: 'down', category: CATEGORY.INTERPRETED, note: 'Pull to refresh = the finger moves down from the top of the list.' };
  }
  if ((m = /^(?:select|choose|pick)\s+["“']?(.+?)["”']?\s+(?:from|in)\s+(?:the\s+)?(.+?)\s+(?:dropdown|drop-down|list|picker|spinner)\s*[.!]*$/i.exec(s))) {
    // one step = two taps; splitCompound cannot split it, so the generators get a 'tap' with a note to add the first tap
    return { action: 'unknown', text: s, category: CATEGORY.CONFIRM, unclear: 'dropdown',
      question: `"${s}" is two taps. Answer "Tap ${cleanTarget(m[2]).name}, then tap ${m[1].trim()}" (or correct the labels as the app shows them).` };
  }
  if (/^(?:enter\s+)?(?:accept|agree(?:\s+to)?|tick|check)\s+(?:the\s+)?(?:t\s*&\s*c|t&cs?|terms(?:\s+(?:and|&)\s+conditions)?|terms of (?:use|service)|privacy policy)\b/i.test(s)) {
    return { action: 'check', target: 'Terms and conditions', value: 'on', category: CATEGORY.INTERPRETED, note: 'Ticks the terms checkbox. If the app has a button (e.g. "Accept"), answer "Tap Accept" instead.' };
  }
  if (/^(?:log\s*out|logout|sign\s*out)\s*[.!]*$/i.test(s)) {
    return { action: 'tap', target: 'Logout', category: CATEGORY.INTERPRETED, note: 'Taps "Logout". If it is inside a menu, write the path, e.g. "Hamburger menu > Logout".' };
  }
  if (/^(launch|open|start|run|relaunch)\s+(the\s+)?(?:[\w&'-]+\s+){0,3}?(app|application)\b/i.test(s)) return { action: 'launch', category: CATEGORY.EXPLICIT, note: 'Done automatically before each test.' };
  if ((m = /^(?:log ?in|login|sign ?in)\b(.*)$/i.exec(s))) {
    return { action: 'login', category: CATEGORY.INTERPRETED, detail: m[1].trim(), note: 'Login is several actions (enter user, enter PIN/password, tap Log in). They are generated from the login screen.' };
  }
  if ((m = /^(?:leave|keep)\s+(?:the\s+)?(.+?)\s+(?:field\s+)?(?:empty|blank)$/i.exec(s))) {
    const t = cleanTarget(m[1]);
    return { action: 'clear', target: t.name, kindHint: 'field', category: CATEGORY.EXPLICIT };
  }
  if ((m = /^(?:enter|type|input|fill(?:\s+in)?|key\s+in|provide|insert|write)\s+(.+?)\s+(?:in|into|on|for|in the|into the)\s+(?:the\s+)?(.+)$/i.exec(s))) {
    const t = cleanTarget(m[2]);
    return valueStep(t.name, m[1], data, s);
  }
  if ((m = /^(?:enter|type|input|fill(?:\s+in)?|key\s+in|provide|insert|write)\s+(?:the\s+|a\s+|an\s+)?(.+?)\s+(?:as|with|=|:)\s+["“']?(.+?)["”']?$/i.exec(s))) {
    // "Enter Amount as 500", "Enter mobile number with 0612345678"
    return valueStep(cleanTarget(m[1]).name, `"${m[2]}"`, data, s);
  }
  if ((m = /^(?:enter|type|input|fill(?:\s+in)?|key\s+in|provide|insert|write)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i.exec(s))) {
    // "Enter amount 500", "Enter valid PIN", "Enter PIN"
    const ADJ = /^(valid|invalid|correct|incorrect|wrong|new)\s+/i;
    const adjective = ADJ.exec(m[1]);
    const rest = m[1].replace(ADJ, '');
    const lit = quoted(rest) || (/^(.+?)\s+(-?\d[\d.,]*)$/.exec(rest) || [])[2];
    const name = lit ? rest.replace(/["“'‘][^"”'’]+["”'’]/, '').replace(/\s+-?\d[\d.,]*$/, '').trim() : rest;
    return valueStep(cleanTarget(name).name, lit ? `"${lit}"` : name, data, s, adjective);
  }
  if (/^(?:go|navigate|move)\s+(?:back|to the previous screen)$/i.test(s) || /^(?:press|tap|click)\s+(?:the\s+)?(?:device\s+|system\s+|phone\s+)?back(\s+button|\s+key)?$/i.test(s)) {
    return { action: 'back', category: CATEGORY.EXPLICIT };
  }
  // The keyboard's Enter key (what the recorder writes as "Press Enter"); "Tap Done" stays a tap on a button.
  if (/^(?:press|hit)\s+(?:the\s+)?(?:keyboard\s+)?(?:enter|return)(?:\s+key)?$/i.test(s) || /^(?:press|tap|hit)\s+(?:the\s+)?(?:keyboard\s+)?(?:enter|return|done|search|go)\s+key$/i.test(s)) {
    return { action: 'enterKey', category: CATEGORY.EXPLICIT };
  }
  if ((m = /^(?:tap|click|press|hit|select|choose|touch|open)\s+(?:on\s+)?(.+)$/i.exec(s))) {
    const t = cleanTarget(stripPlace(m[1]));
    const why = vagueTarget(t.name);
    if (why) return unclear(s, why);
    return { action: 'tap', target: t.name, kindHint: t.kindHint, category: CATEGORY.EXPLICIT };
  }
  if ((m = /^(?:go|navigate|move)\s+(?:back|to the previous screen)$/i.exec(s)) || /^(?:press|tap)\s+(?:the\s+)?(?:device\s+)?back(\s+button)?$/i.test(s)) {
    return { action: 'back', category: CATEGORY.EXPLICIT };
  }
  if ((m = /^(?:go|navigate|move)\s+to\s+(.+)$/i.exec(s))) {
    const t = cleanTarget(m[1]);
    return { action: 'tap', target: t.name, category: CATEGORY.INTERPRETED, note: `"Go to ${t.name}" is read as tapping "${t.name}". If the path has more taps, add them.` };
  }
  if ((m = /^(?:scroll|swipe)\s+(?:down\s+|up\s+)?(?:to|until)\s+(.+?)(?:\s+is\s+(?:visible|displayed|shown))?$/i.exec(s))) {
    return { action: 'scrollTo', target: cleanTarget(m[1]).name, category: CATEGORY.EXPLICIT };
  }
  if ((m = /^swipe\s+(up|down|left|right)\b/i.exec(s))) {
    return { action: 'swipe', value: m[1].toLowerCase(), category: CATEGORY.EXPLICIT };
  }
  if ((m = /^scroll\s+(up|down|left|right)\b/i.exec(s))) {
    const dir = m[1].toLowerCase(); const finger = { up: 'down', down: 'up', left: 'right', right: 'left' }[dir];
    return { action: 'swipe', value: finger, category: CATEGORY.EXPLICIT, note: `Scrolling ${dir} = the finger moves ${finger}.` };
  }
  if ((m = /^(?:wait)\s+(?:for|until)\s+(?:the\s+)?(.+?)(?:\s+(?:to\s+)?(?:appear|is displayed|is shown|is visible|loads?))?$/i.exec(s))) {
    const t = cleanTarget(stripPlace(m[1])).name;
    const why = vagueTarget(t) || (t.split(/\s+/).length > 3 && /\b(?:with|without|having|after|before)\b/i.test(t) ? 'it describes a situation, not something shown on the screen' : null);
    if (why) return unclear(s, why);
    return { action: 'waitFor', target: t, category: CATEGORY.EXPLICIT };
  }
  // 0.10.27: "Check notifications and history" means LOOK at them; only a checkbox / switch / consent is ticked
  if (/^check\s/i.test(s) && !/\b(?:check ?box|tick ?box|switch|toggle|radio|terms|t&c|conditions|consent|agree|accept|remember|keep me|i am|i have|policy|subscribe|newsletter|opt[ -]?in)\b/i.test(s)) {
    const rest = s.replace(/^check\s+(that\s+)?/i, '').replace(/[.!]+$/, '');
    const p = parseCheck(rest);
    if (p.action !== 'verifyOutcome') return { ...p, fromStep: true };
    // "Check the Full Name field" = that one element is there; "Check notifications and history" is too vague
    const t = cleanTarget(stripPlace(rest)).name;
    const why = vagueTarget(t) || (/\band\b/i.test(t) || t.split(/\s+/).length > 4 ? 'it names several things or no exact element' : null);
    if (why) return { ...p, unclear: why, fromStep: true,
      question: `This check is not clear enough to automate: "${s}" (${why}). Name the exact text or element the app shows, one per line.` };
    return { action: 'verifyVisible', target: t, category: CATEGORY.INTERPRETED, expected: `${t} is displayed`, fromStep: true,
      note: `"${s}" is read as: "${t}" is shown on the screen.` };
  }
  if ((m = /^(?:check|tick|enable|turn on)\s+(?:the\s+)?(.+?)(?:\s+checkbox|\s+switch|\s+toggle)?$/i.exec(s))) {
    return { action: 'check', target: cleanTarget(m[1]).name, value: 'on', category: CATEGORY.EXPLICIT };
  }
  if ((m = /^(?:uncheck|untick|disable|turn off)\s+(?:the\s+)?(.+?)(?:\s+checkbox|\s+switch|\s+toggle)?$/i.exec(s))) {
    return { action: 'check', target: cleanTarget(m[1]).name, value: 'off', category: CATEGORY.EXPLICIT };
  }
  // D59: steps that need no action ("Leave the mobile number and PIN empty") and the answer "nothing" / "skip"
  if (/^(?:leave|keep)\s+.+\s+(?:empty|blank|unchanged|as it is|as is)[.!]*$/i.test(s) || /^(?:do nothing|nothing|no action|none|skip(?: this step)?)[.!]*$/i.test(s)) {
    return { action: 'none', category: CATEGORY.EXPLICIT, note: 'Nothing to do on the device for this step.' };
  }
  if (/^(verify|check|validate|ensure|confirm|assert|observe|see)\b/i.test(s)) return { ...parseCheck(s.replace(/^\w+\s+(that\s+)?/i, '')), fromStep: true };
  return { action: 'unknown', text: s, category: CATEGORY.CONFIRM, question: `What should the test do for: "${s}"?` };
}

// words that describe a value instead of being one ("Enter amount in the field")
const DESCRIPTIVE = /^(?:value|values|amount|name|number|details?|data|text|pin|password|passcode|otp|code|email|it|them|this|that|something|anything|valid|invalid|correct|wrong|required|registered|username|user)$/i;
/** Field names that mean the test case's own Mobile number / PIN / Amount (exact, after dataKey). */
const CASE_ALIASES = {
  mobile_number: ['mobile_number', 'mobile', 'mobile_no', 'mobile_num', 'msisdn', 'phone', 'phone_number', 'phone_no', 'username', 'user_name', 'registered_mobile_number', 'your_mobile_number'],
  pin: ['pin', 'mpin', 'm_pin', 'pin_code', 'pin_number', 'login_pin', 'your_pin', '4_digit_pin', 'passcode', 'password'],
  amount: ['amount', 'amt', 'transfer_amount', 'transaction_amount', 'top_up_amount', 'topup_amount', 'recharge_amount', 'payment_amount', 'bill_amount'],
};
const CASE_LABEL = { mobile_number: 'mobile number', pin: 'PIN', amount: 'amount' };
function caseValue(data, key, adjective) {
  const own = data && data[CASE_DATA]; if (!own) return null;
  if (adjective && !/^(valid|correct)$/i.test(adjective[1])) return null;
  for (const [name, aliases] of Object.entries(CASE_ALIASES)) if (own[name] && aliases.includes(key)) return { name, value: own[name] };
  return null;
}
const CASE_DATA = Symbol('caseData');

function valueStep(target, rawValue, data, original, adjective) {
  const key = dataKey(target);
  const lit = quoted(rawValue) || (/^-?\d[\d.,]*$/.test(String(rawValue).trim()) ? String(rawValue).trim() : null);
  const secret = SECRET_WORDS.test(target) || SECRET_WORDS.test(original);
  const step = { action: 'type', target, kindHint: 'field', dataKey: key };
  // 0.10.26: the test case's own Mobile number / PIN / Amount (typed on the Test cases page). Only for the same field
  // (never "receiver mobile number"), and never for "invalid / wrong / new PIN", which are other values.
  const own = caseValue(data, key, adjective);
  if (own && (secret || lit === null)) {
    return { ...step, dataKey: own.name, value: own.value, valueFrom: `this test case's ${CASE_LABEL[own.name]}`, category: CATEGORY.EXPLICIT, ...(secret ? { plainSecret: !/^env:/.test(own.value) } : {}) };
  }
  if (lit !== null) {
    if (secret) return { ...step, value: null, valueFrom: 'confirm', category: CATEGORY.CONFIRM, question: `"${target}" looks secret, so it is never written into code. Give an environment variable name (e.g. env:ACME_QA_PIN).` };
    return { ...step, value: lit, valueFrom: 'step', category: CATEGORY.EXPLICIT };
  }
  // D57: "Enter abcd in the mobile number field" — one unquoted word in the value position is the value itself (typed
  // as written, marked "please check"); before, it fell through to the saved login and the test typed the real user
  const token = String(rawValue).trim().replace(/[.!,;:]+$/, '');
  const targetWords = String(target).toLowerCase().replace(/[.!,;:]+/g, '').split(/\s+/);
  if (/^[^\s"'“”‘’]+$/.test(token) && !DESCRIPTIVE.test(token) && !targetWords.includes(token.toLowerCase())) {
    if (secret) return { ...step, value: null, valueFrom: 'confirm', category: CATEGORY.CONFIRM, question: `"${target}" looks secret, so it is never written into code. Give an environment variable name (e.g. env:ACME_QA_PIN).` };
    return { ...step, value: token, valueFrom: 'step', category: CATEGORY.INTERPRETED, note: `Types "${token}" exactly as written in the step.` };
  }
  const fromData = findData(data, key);
  if (fromData && fromData.value) {
    if (secret && !/^env:/.test(fromData.value)) return { ...step, value: null, valueFrom: 'confirm', category: CATEGORY.CONFIRM, question: `The test data has a literal value for "${target}". Secrets must be references: give an environment variable name (e.g. env:ACME_QA_PIN).` };
    return { ...step, value: fromData.value, valueFrom: `test data "${fromData.key}"`, category: CATEGORY.EXPLICIT };
  }
  const adj = adjective ? adjective[1].toLowerCase() : null;
  return { ...step, value: null, valueFrom: 'confirm', category: CATEGORY.CONFIRM, adjective: adj,
    question: secret ? `Which ${adj ? `${adj} ` : ''}${target} should be used? Secrets are given as an environment variable name (e.g. env:ACME_QA_PIN).`
      : `What ${adj ? `${adj} ` : ''}value should be entered in "${target}"? It is not in the step or the test data.` };
}

function findData(data, key) {
  if (!data) return null;
  if (key in data) return { key, value: data[key] };
  // closest name first: a saved name inside the field's words ("mobile_number" for "mobile_number_222xxxxxx"),
  // longest such name; only then a saved name that contains the field's words, shortest first
  const names = Object.keys(data);
  const k = names.filter((x) => x && key.includes(x)).sort((a, b) => b.length - a.length)[0]
    || names.filter((x) => x.includes(key)).sort((a, b) => a.length - b.length)[0];
  return k ? { key: k, value: data[k] } : null;
}

/** Understand one expected-result sentence. */
function parseCheck(text) {
  const s = String(text).trim().replace(/^\d+[.)]\s*/, '').replace(/[.!]+$/, '');
  let m;
  const q = quoted(s);
  if ((m = /^(?:the\s+)?(.+?)\s+(?:is|are|should be|must be|gets?)\s+(enabled|disabled|active|inactive|greyed out|grayed out)$/i.exec(s))) {
    const on = /^(enabled|active)$/i.test(m[2]);
    return { action: 'verifyEnabled', target: cleanTarget(m[1]).name, value: on, category: CATEGORY.EXPLICIT, expected: s };
  }
  if (q && /\b(message|text|error|title|label|toast|shows?|displays?|says?|reads?)\b/i.test(s)) {
    return { action: 'verifyText', value: q, category: CATEGORY.EXPLICIT, expected: s };
  }
  if ((m = /^(?:the\s+)?(.+?)\s+(?:screen|page|popup|pop-up|dialog)\s+(?:is|should be|gets?)\s+(?:displayed|shown|opened|visible|loaded)$/i.exec(s))) {
    return { action: 'verifyScreen', target: cleanTarget(m[1]).name, category: CATEGORY.INTERPRETED, expected: s,
      note: `Checked by finding the title or a typical element of the "${cleanTarget(m[1]).name}" screen.` };
  }
  if ((m = /^(?:the\s+)?(.+?)\s+(?:message|text|toast|notification)\s+(?:is|are|should be|must be|gets?)\s+(?:displayed|shown|visible|present|seen)$/i.exec(s))) {
    const v = m[1].trim();
    // D56: "an invalid mobile number message", "a proper error message", "User stays … and a … message" describe a
    // KIND of message (or hold two checks): its exact wording is not in the test case, so ask instead of inventing it
    if (/^(?:an?|some|any|proper|appropriate|relevant|corresponding|suitable|valid)\s/i.test(v) || /\b(?:stays?|remains?|is|are|should|and)\b/i.test(v)) {
      return { action: 'verifyOutcome', category: CATEGORY.CONFIRM, expected: s,
        question: `Which exact message should the test look for ("${s}")? Type the text as the app shows it — the agent does not invent it.` };
    }
    return { action: 'verifyText', value: v, category: CATEGORY.EXPLICIT, expected: s };
  }
  if ((m = /^(?:the\s+)?(.+?)\s+(?:is|are|should be|must be|gets?)\s+(?:displayed|shown|visible|present|seen)$/i.exec(s))) {
    const t = cleanTarget(stripPlace(m[1])).name; const why = vagueTarget(t);
    if (why) return { action: 'verifyOutcome', category: CATEGORY.CONFIRM, expected: s, unclear: why,
      question: `This check is not clear enough to automate: "${s}" (${why}). Name the exact text or element the app shows, e.g. "Transaction successful" is displayed.` };
    return { action: 'verifyVisible', target: t, category: CATEGORY.EXPLICIT, expected: s };
  }
  if ((m = /^(?:the\s+)?(.+?)\s+(?:is|are|should be)\s+(?:not displayed|not shown|hidden|not visible|gone|dismissed|closed)$/i.exec(s))) {
    const t = cleanTarget(stripPlace(m[1])).name; const why = vagueTarget(t);
    if (why) return { action: 'verifyOutcome', category: CATEGORY.CONFIRM, expected: s, unclear: why,
      question: `This check is not clear enough to automate: "${s}" (${why}). Name the exact text or element that should be gone.` };
    return { action: 'verifyGone', target: t, category: CATEGORY.EXPLICIT, expected: s };
  }
  if ((m = /^(?:the\s+)?(.+?)\s+(?:is|are)\s+(accepted|successful|completed|saved|updated)$/i.exec(s))) {
    return { action: 'verifyOutcome', target: cleanTarget(m[1]).name, category: CATEGORY.CONFIRM, expected: s,
      question: `How can the app show that "${s}"? Name the message or screen element that proves it (the agent will not invent the check).` };
  }
  return { action: 'verifyOutcome', category: CATEGORY.CONFIRM, expected: s,
    question: `How should the test check: "${s}"? Name the message or element that proves it.` };
}

/** An answer to "how should this be checked?": a check sentence is understood; anything else is the exact text to find. */
function checkFromAnswer(ans) {
  const p = parseCheck(ans);
  const target = p.action === 'verifyOutcome' ? { action: 'verifyText', value: ans.replace(/^["'](.*)["']$/, '$1'), target: undefined } : { action: p.action, target: p.target, value: p.value };
  return { ...target, category: CATEGORY.EXPLICIT, answered: ans };
}

/** Find login credentials: test data first, then the client's saved answer, then this case's answer. */
const USER_KEYS = ['username', 'user_name', 'mobile_number', 'mobile', 'msisdn', 'phone', 'phone_number', 'login', 'user_id', 'email', 'user'];
const SECRET_KEYS = ['pin', 'password', 'passcode', 'mpin'];
function loginCredentials(data, answers) {
  const pick = (keys) => keys.map((k) => data[k]).find((v) => v);
  const fromData = { user: pick(USER_KEYS) || null, secret: pick(SECRET_KEYS) || null };
  const a = answers.case.login || answers.client.login || {};
  const user = a.user || null;
  const secret = a.secret || null;
  return { user, secret, hint: fromData };
}

/** A field that clearly asks for the login user or PIN takes the client's saved login; never for "invalid"/"wrong"/other-person values. */
const USER_FIELD = /\b(mobile(\s+number)?|msisdn|phone(\s+number)?|user\s*(name|id)?|username|login(\s+id)?|email)\b/i;
function savedLoginValue(item, login) {
  if (!login || !login.user || !/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(login.secret || '')) return null;
  if (item.adjective && item.adjective !== 'valid' && item.adjective !== 'correct') return null;
  if (/\b(new|other|another|different|beneficiary|recipient|receiver|payee|merchant|agent|invalid|wrong|unregistered|incorrect|old|confirm)\b/i.test(item.text)) return null;
  if (/\b(otp|one[- ]time|cvv|token)\b/i.test(item.target)) return null;
  if (/\b(pin|password|passcode|mpin)\b/i.test(item.target)) return { value: login.secret, from: 'saved login PIN/password' };
  if (USER_FIELD.test(item.target)) return { value: login.user, from: 'saved login user' };
  return null;
}

/**
 * Understand a whole test case.
 * @param tc      stored case: { key, id, fields: {title, description, preconditions, steps, testData, expected}, steps: [] }
 * @param answers { case: { [questionId]: answer }, client: { login: {user, secret}, ... } } — answers given by people
 * Questions carry an id, so an answer can be saved and applied the next time the case is analysed.
 */
function analyzeCase(tc, answers = {}, opts = {}) {
  const A = { case: answers.case || {}, client: answers.client || {} };
  const f = tc.fields || {};
  // the client's test data (Test cases page) is used by every case; the case's own test data wins, an empty/TBD value falls back
  const own = parseTestData(f.testData); const shared = {};
  for (const [k, v] of Object.entries(opts.clientData || {})) { const dk = dataKey(k); if (dk && v != null && String(v).trim()) shared[dk] = String(v).trim(); }
  const data = { ...shared };
  for (const [k, v] of Object.entries(own)) if (v != null || !(k in data)) data[k] = v;
  if (tc.data && Object.keys(tc.data).length) data[CASE_DATA] = { ...tc.data };   // 0.10.26: wins over both
  const questions = [];
  const ask = (qid, kind, text, scope = 'case') => { if (!questions.some((q) => q.qid === qid)) questions.push({ qid, kind, text, scope }); };

  // steps
  const steps = []; let n = 0;
  // 0.10.17 (D89): steps recorded in the Screen analyzer are used instead of the sheet's steps
  const recorded = Array.isArray(A.case.recorded) && A.case.recorded.length ? A.case.recorded : null;
  for (const raw of (recorded || (tc.steps && tc.steps.length ? tc.steps : String(f.steps || '').split(/\n+/).filter(Boolean)))) {
    n++;
    const parts = splitCompound(raw);
    parts.forEach((p, i) => {
      const id = `${n}${parts.length > 1 ? `.${i + 1}` : ''}`;
      let item = { n, sub: parts.length > 1 ? i + 1 : 0, id, text: p, original: raw, ...parseAction(p, data) };
      if (item.action === 'unknown') {
        // 0.10.28: an answer given for the same step wording in another test case of this client is reused
        const own = A.case[`step:${id}`]; const shared = !own && ((A.client || {}).steps || {})[normStep(p)];
        const ans = own || shared;
        if (shared) item.reusedAnswer = true;
        // 0.10.24: an answer can be several actions ("Tap Language, then tap English"): one step each
        const many = ans ? splitCompound(ans).map((a) => ({ a, p: parseAction(a, data) })) : [];
        if (many.length > 1 && many.every((x) => x.p.action !== 'unknown')) {
          many.forEach((x, k) => steps.push({ ...item, ...x.p, id: `${id}-${k + 1}`, text: x.a, answered: ans, category: CATEGORY.EXPLICIT }));
          return;
        }
        if (ans) item = { ...item, ...parseAction(ans, data), answered: ans };
        if (item.action === 'unknown') { ask(`step:${id}`, 'step', item.question); item.category = CATEGORY.CONFIRM; }
        else item.category = CATEGORY.EXPLICIT;
      } else if (item.action === 'type' && item.category === CATEGORY.CONFIRM) {
        const qid = `value:${item.dataKey}`;
        const ans = A.case[qid] || A.client[qid];
        const secret = SECRET_WORDS.test(item.target);
        const saved = !ans && savedLoginValue(item, A.client.login);
        if (ans && (!secret || /^env:[A-Za-z_][A-Za-z0-9_]*$/.test(ans))) Object.assign(item, { value: ans, valueFrom: 'your answer', category: CATEGORY.EXPLICIT, answered: ans });
        else if (saved) Object.assign(item, { value: saved.value, valueFrom: saved.from, category: CATEGORY.INTERPRETED, note: `Uses the saved login (${saved.from}). Answer this step to use another value.` });
        else ask(qid, secret ? 'secret' : 'value', item.question, secret ? 'client' : 'case');
      } else if (item.action === 'verifyOutcome') {
        const ownCheck = A.case[`check:step${id}`]; const sharedCheck = !ownCheck && ((A.client || {}).steps || {})[normStep(p)];   // 0.10.28
        const ans = ownCheck || sharedCheck;
        if (sharedCheck) item.reusedAnswer = true;
        // a step read as a check can really be an action ("Confirm Logout." = tap the confirm button): an answer
        // like "Tap Yes" turns it back into that action
        const asAction = ans && /^(tap|click|press|select|choose|enter|type|swipe|scroll)\b/i.test(ans.trim()) ? parseAction(ans, data) : null;
        if (asAction && asAction.action !== 'unknown') Object.assign(item, asAction, { category: CATEGORY.EXPLICIT, answered: ans });
        else if (ans) Object.assign(item, checkFromAnswer(ans));
        else ask(`check:step${id}`, 'check', item.question);
      }
      if (item.reusedAnswer && !item.note) item.note = 'Answered in another test case of this client (same step wording). Answer here to change it for this test case only.';
      steps.push(item);
    });
  }

  // expected results
  const lines = String(f.expected || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const checks = lines.map((l, i) => {
    const c = { i, text: l, ...parseCheck(l) };
    if (c.category === CATEGORY.CONFIRM) {
      const ans = A.case[`check:${i}`];
      if (ans) return { ...c, ...checkFromAnswer(ans) };
      ask(`check:${i}`, 'check', c.question);
    }
    return c;
  });
  if (!checks.length) {
    const ans = A.case.expected;
    if (ans) checks.push({ i: 0, text: ans, ...parseCheck(ans), category: CATEGORY.EXPLICIT, answered: ans, fromAnswer: true });
    else ask('expected', 'check', 'This test case has no expected result. What should the test check at the end? (The agent never invents expected results.)');
  }

  // preconditions + login
  // one line: the generators put this text in a "//" comment, where a second line would become (broken) code
  const pre = String(f.preconditions || '').trim().replace(/\s*\r?\n\s*/g, ' ');
  const stepLogin = steps.some((s) => s.action === 'login');
  const preconditions = [];
  if (pre) {
    // "User is on the (main) Login screen" means NOT logged in; "on the Partial Login screen" needs a login first
    const onLoginScreen = /\bon\s+(?:the\s+)?(?:main\s+)?log ?in\s+(?:screen|page)\b/i.test(pre) && !/logged\s*-?\s*in|signed in|authenticated/i.test(pre);
    const isLogin = !onLoginScreen && /log(ged)?\s*-?\s*in|signed in|authenticated/i.test(pre);
    preconditions.push(isLogin && !stepLogin ? { text: pre, action: 'login', category: CATEGORY.INTERPRETED }
      : { text: pre, action: 'note', category: CATEGORY.INTERPRETED, note: isLogin ? 'Login happens in the steps.' : 'Kept as a comment: the agent does not prepare accounts or data on servers.' });
  }
  const needsLogin = stepLogin || preconditions.some((p) => p.action === 'login');
  let login = null;
  if (needsLogin) {
    login = loginCredentials(data, A);
    // an existing framework that already has its own login (learned house style) needs no credentials from us
    const ok = !!opts.frameworkLogin || (login.user && login.secret && /^env:[A-Za-z_][A-Za-z0-9_]*$/.test(login.secret));
    if (opts.frameworkLogin) login.byFramework = opts.frameworkLogin;
    if (!ok) {
      const hints = [login.hint.user && `test data says user "${login.hint.user}"`, login.hint.secret && 'the test data has a PIN/password value (secrets must be environment variables)'].filter(Boolean).join('; ');
      ask('login', 'login', `Which user should log in, and which environment variable holds the PIN/password?${hints ? ` (${hints})` : ''} Your answer can be reused for all test cases of this client.`, 'client');
    }
    for (const x of [...preconditions, ...steps]) if (x.action === 'login') x.category = ok ? CATEGORY.INTERPRETED : CATEGORY.CONFIRM;
  }

  const items = [...preconditions, ...steps, ...checks];
  const counts = { explicit: 0, interpreted: 0, 'needs-confirmation': 0 };
  items.forEach((x) => { counts[x.category] = (counts[x.category] || 0) + 1; });
  const targets = [...new Set(items.filter((x) => x.target).map((x) => x.target))];
  return { key: tc.key, id: tc.id, recordedSteps: recorded ? recorded.length : 0, title: f.title || f.description || '', description: f.description || '', module: f.module || '', priority: f.priority || '', type: f.type || '', data, login,
    preconditions, steps, checks, questions, counts, targets, ready: questions.length === 0 };
}

module.exports = { normStep, analyzeCase, parseAction, parseCheck, parseTestData, splitCompound, cleanTarget, CATEGORY, dataKey };
