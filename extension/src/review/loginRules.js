'use strict';
// Reviewer rule: a NEGATIVE login test (wrong PIN / wrong number) written with the team's login block
//
//   if (!afterLogin) { login(user, GenerateRandomValue.getRandomPinValue(4)); } else { ReloginWithPin(Pin); }
//
// types the wrong value only when the app is logged out. When an earlier test left the app logged in, the else
// branch re-logs in with the saved (RIGHT) PIN: the test logs in, and its "error message" check can never pass — or it
// passes for the wrong reason. Found in a team login test (TC_02, TC_03), 8 Dec 2026.
//
// The correction keeps the team's structure:
//   - wrong PIN    -> the same wrong PIN in both branches (one local variable)
//   - wrong number -> the full login every time (a PIN-only re-login never types the number), when the project's
//                     login method handles an app that is already logged in; otherwise only advice is given

const WRONG = /random|invalid|wrong|incorrect|\bbad\b|unregistered|blocked/i;
const BLOCK = /if\s*\(\s*!\s*(\w+)\s*\)\s*\{\s*(\w+)\s*\(([^;{}]*)\)\s*;\s*\}\s*else\s*\{\s*(\w+)\s*\(([^;{}]*)\)\s*;\s*\}/g;

/** Split call arguments at top-level commas. */
function args(s) {
  const out = []; let d = 0; let q = null; let cur = '';
  for (const ch of String(s)) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') d++;
    if (ch === ')' || ch === ']' || ch === '}') d--;
    if (ch === ',' && d === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Does the project's login method cope with an app that is already logged in (switch account / PIN screen)? */
function loginHandlesSession(callee, projectFiles) {
  const def = new RegExp(`\\b(?:public|private|protected|static)[\\w\\s<>]*\\s${callee}\\s*\\(\\s*String\\b[^)]*\\)\\s*\\{`);
  for (const f of projectFiles || []) {
    const src = String(f.content || ''); const m = def.exec(src); if (!m) continue;
    const body = src.slice(m.index, m.index + 3000);
    if (/anotherAccount|AnotherAccount|enterPinToLogin|alreadyLogged|isLoggedIn|afterLogin/.test(body)) return true;
  }
  return false;
}

/**
 * Negative login blocks in one Java source.
 * @returns [{ line, method, kind: 'pin'|'number', text, fix, correction: { old, new } | null }]
 */
function negativeLogins(src, o = {}) {
  const s = String(src); const out = [];
  for (const m of s.matchAll(BLOCK)) {
    const [whole, flag, first, a1, second, a2] = m;
    if (!/log_?in/i.test(first) || /relog|logout/i.test(first)) continue;
    if (!/relog|pin/i.test(second)) continue;
    const list = args(a1); const wrongAt = list.map((x, i) => (WRONG.test(x) ? i : -1)).filter((i) => i >= 0);
    if (!wrongAt.length) continue;
    const reArgs = args(a2);
    const lineNo = s.slice(0, m.index).split('\n').length;
    // the line must not be commented out
    const lineText = s.split('\n')[lineNo - 1] || '';
    if (/^\s*(\/\/|\*)/.test(lineText)) continue;
    const before = s.slice(0, m.index); const mm = [...before.matchAll(/\bvoid\s+(\w+)\s*\(/g)].pop(); const method = mm ? mm[1] : '';
    const pinIdx = wrongAt.find((i) => i > 0); const pinExpr = pinIdx !== undefined ? list[pinIdx] : null;
    if (pinExpr && reArgs.length === 1 && reArgs[0] === pinExpr) continue;    // already the same wrong value
    const numberTest = wrongAt.includes(0) || /mobile|number|msisdn|user(name)?\b|account/i.test(method.replace(/pin/ig, ''));
    const indent = (/^([ \t]*)/.exec(lineText) || ['', ''])[1];
    const eol = /\r\n/.test(s) ? '\r\n' : '\n';   // keep the file's own line endings (team files are often CRLF)
    let correction = null; let fix;
    if (!numberTest && pinExpr) {
      const used = new Set([...s.matchAll(/\bwrongPin(\d*)\b/g)].map((x) => x[0]));
      let v = 'wrongPin'; for (let n = 2; used.has(v); n++) v = `wrongPin${n}`;
      const callArgs = list.map((x, i) => (i === pinIdx ? v : x)).join(', ');
      correction = { old: whole, new: [
        `String ${v} = ${pinExpr};   // one wrong PIN, typed whether the app is logged in or not`,
        `${indent}if (!${flag}) {`, `${indent}    ${first}(${callArgs});`, `${indent}} else {`, `${indent}    ${second}(${v});`, `${indent}}`].join(eol) };
      fix = `Type the same wrong PIN in both branches: String ${v} = ${pinExpr}; then ${first}(…, ${v}) and ${second}(${v}).`;
    } else if (numberTest && loginHandlesSession(first, o.projectFiles)) {
      correction = { old: whole, new: `${first}(${list.join(', ')});   // the full login every time: ${first}() also handles an app that is already logged in, and a PIN-only re-login would never type the ${wrongAt.includes(0) ? 'wrong value' : 'number'}` };
      fix = `Call ${first}(${list.join(', ')}) without the if/else: ${second}() only types a PIN, so this test never tries the wrong number when the app is logged in.`;
    } else {
      fix = `${second}() only types a PIN, so when the app is logged in this test never tries the wrong value. Log out first (or use the full login) so the wrong value is typed every time.`;
    }
    out.push({ line: lineNo, method, kind: numberTest ? 'number' : 'pin',
      text: `${method || 'This test'}: the wrong ${numberTest ? 'number' : 'PIN'} is only typed when the app is logged out. When an earlier test left it logged in, ${second}(${a2.trim()}) logs in with the saved RIGHT PIN — the test logs in and its error check cannot pass (or passes for the wrong reason).`,
      fix, correction });
  }
  return out;
}

/** Apply one correction to the source; null when the text is no longer there exactly once. */
function applyCorrection(src, c) {
  const s = String(src); const at = s.indexOf(c.old);
  if (at < 0 || s.indexOf(c.old, at + 1) >= 0) return null;
  return s.slice(0, at) + c.new + s.slice(at + c.old.length);
}

module.exports = { negativeLogins, applyCorrection, args };
