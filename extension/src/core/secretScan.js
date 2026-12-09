'use strict';
/**
 * Secret scan (checklist E: "no hardcoded secrets anywhere").
 * Looks through the project's own text files for things that look like real credentials:
 * private keys, cloud/GitHub/Slack tokens, and password/key settings that hold a literal value
 * instead of an "env:NAME" reference. Command line: `npm run scan-secrets` (scripts/scan-secrets.js). Also used when copying a framework (generator/frameworkClone.js).
 * Exit code 1 when something is found. A line can be excused with the comment `secret-scan: ignore`.
 */
const fs = require('fs');
const path = require('path');

const SKIP_DIRS = /^(\.git|node_modules|target|build|out|\.idea|\.vscode-test)$/;
const TEXT = /\.(js|ts|json|java|kt|xml|properties|ya?ml|md|txt|csv|env|ini|cfg|conf|gradle|sh|ps1|html|css)$/i;
const RULES = [
  { name: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Anthropic/OpenAI key', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}\b/ },
];
// Settings files: a secret-looking key with a literal value (env:NAME, ${VAR} and <placeholders> are fine).
const KEY = String.raw`[\w.-]*(?:password|passwd|secret|pin|otp|access[_.-]?key|api[_.-]?key|auth[_.-]?token|client[_.-]?secret)`;
const CONFIG_FILE = /\.(properties|ya?ml|env|ini|cfg|conf|json)$/i;
const NOT_SECRET = /^(true|false|null|none|nil|undefined|required|optional|changeme|xxxx+|\*+)$/i;
const CONFIG_RULE = { name: 'literal secret in settings', ok: (m) => NOT_SECRET.test(m[1]),
  re: new RegExp(String.raw`^\s*"?${KEY}"?\s*[:=]\s*"?(?!env:|\$\{|<|\s*$|"\s*,?$)([^\s",#]{4,})`, 'i') };
// Code: a secret-looking name assigned a quoted literal (assignment, or an object/JSON key), e.g. a PIN constant
const CODE_RULE = { name: 'literal secret in code', ok: (m) => NOT_SECRET.test(m[1]),
  re: new RegExp(String.raw`(?:\b\w*(?:password|passwd|secret|pin|otp|access_?key|api_?key|auth_?token|client_?secret)\s*=|(?:^|[{,(])\s*["']?(?:password|passwd|secret|pin|otp|accessKey|apiKey|authToken|clientSecret)["']?\s*:)\s*["'](?!env:|\$\{|<)([^"'\s]{4,})["']`, 'i') };
// XML settings (e.g. Maven settings.xml): <password>literal</password>
const XML_RULE = { name: 'literal secret in XML', ok: (m) => NOT_SECRET.test(m[1]),
  re: /<(?:password|passphrase|secret|accessKey|apiKey|token)>(?!\$\{|env:)([^<\s]{4,})<\//i };

function scan(root) {
  const findings = [];
  const walk = (dir) => {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) walk(p); continue; }
      if (!TEXT.test(e.name)) continue;
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (st.size > 2 * 1024 * 1024) continue;
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (/secret-scan:\s*ignore/.test(line)) return;
        for (const r of [...RULES, CONFIG_FILE.test(e.name) ? CONFIG_RULE : /\.xml$/i.test(e.name) ? XML_RULE : CODE_RULE]) {
          const m = r.re.exec(line);
          if (m && !(r.ok && r.ok(m, line))) findings.push({ file: path.relative(root, p).split(path.sep).join('/'), line: i + 1, rule: r.name, text: line.trim().slice(0, 160) });
        }
      });
    }
  };
  walk(root);
  return findings;
}

module.exports = { scan, RULES, CONFIG_RULE, CODE_RULE, XML_RULE, KEY };
