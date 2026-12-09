'use strict';
/**
 * One-time codes (OTP) from a test environment's OTP hook (C43).
 * Many UAT servers expose a QA-only endpoint that returns the last OTP sent to a test number, e.g.
 *   https://uat.example.com/fetch/otp/{mobile}  ->  {"status":"SUCCESS","otp":"123456"}   (secret-scan: ignore — example)
 * Config per client:  { url: "https://…/{mobile}", field: "otp" }   (field = dot path in the JSON answer)
 * The code is returned to the caller only; it is never logged or written to disk.
 */
const { execFile } = require('child_process');
const { request, isChainError } = require('../core/http');

function validateConfig(cfg) {
  if (!cfg || !cfg.url) throw new Error('No OTP link is set for this client. Add it under Client settings → Login → OTP link.');
  let u; try { u = new URL(String(cfg.url).replace('{mobile}', '0')); } catch { throw new Error('The OTP link is not a valid web address.'); }
  if (u.protocol !== 'https:') throw new Error('The OTP link must start with https://');
  if (!String(cfg.url).includes('{mobile}')) throw new Error('The OTP link must contain {mobile} where the phone number goes, e.g. https://uat.example.com/fetch/otp/{mobile}');
  return { url: String(cfg.url), field: String(cfg.field || 'otp') };
}

function pick(obj, dotPath) {
  return dotPath.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Windows fallback: PowerShell builds the certificate chain the way the browser does (fetches a missing intermediate). */
function viaPowerShell(url, { exec = execFile } = {}) {
  return new Promise((resolve, reject) => {
    const ps = '$ProgressPreference="SilentlyContinue"; Invoke-RestMethod -Uri $env:MAA_OTP_URL -TimeoutSec 30 | ConvertTo-Json -Depth 5 -Compress';
    exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, MAA_OTP_URL: url }, timeout: 45000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`The OTP link did not answer: ${String(stderr || err.message).split('\n')[0]}`));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('The OTP link did not return JSON.')); }
      });
  });
}

/**
 * @returns {Promise<string>} the code (digits)
 */
async function fetchOtp(cfg, mobile, { http = request, exec = execFile, platform = process.platform } = {}) {
  const c = validateConfig(cfg);
  if (!/^\+?\d{6,15}$/.test(String(mobile || ''))) throw new Error('The login mobile number is missing or not a number, so the OTP cannot be fetched.');
  const url = c.url.replace('{mobile}', encodeURIComponent(mobile));
  let json;
  try {
    const r = await http('GET', url, { timeoutMs: 30000 });
    if (r.status !== 200) throw new Error(`The OTP link answered with HTTP ${r.status}.`);
    json = r.json;
  } catch (e) {
    if (!(isChainError(e) && platform === 'win32')) throw e;
    json = await viaPowerShell(url, { exec });
  }
  if (!json) throw new Error('The OTP link did not return JSON.');
  if (json.status && !/^(success|ok|200)$/i.test(String(json.status))) throw new Error(`The OTP link said "${json.status}" (no code for this number yet?).`);
  const code = pick(json, c.field);
  if (!/^\d{4,8}$/.test(String(code == null ? '' : code))) throw new Error(`The OTP link's answer has no code in "${c.field}".`);
  return String(code);
}

module.exports = { fetchOtp, validateConfig };
