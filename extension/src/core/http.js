'use strict';
/**
 * One HTTPS/HTTP JSON helper for the whole extension (C43).
 * Trusts Node's bundled roots PLUS the operating system's certificate store, so calls work behind
 * company SSL inspection whose root CA is installed in Windows. Certificate checks are
 * never switched off.
 */
const http = require('http');
const https = require('https');
const tls = require('tls');

let agent = null;
function systemCaCerts() {
  let sys = [];
  try { if (typeof tls.getCACertificates === 'function') sys = tls.getCACertificates('system'); } catch { sys = []; }
  return [...tls.rootCertificates, ...sys];
}
function httpsAgent() {
  if (!agent) agent = new https.Agent({ ca: systemCaCerts(), keepAlive: true });
  return agent;
}

/** A dropped connection (office proxy, Wi-Fi) - worth one more try for a request that changes nothing. */
const isTransient = (e) => /ECONNRESET|ETIMEDOUT|EPIPE|ECONNABORTED|socket hang up/i.test(`${e && e.code} ${e && e.message}`);

/**
 * @returns {Promise<{status:number, body:string, json:any}>}
 * GET requests are retried twice on a dropped connection; other methods never (a tap must not happen twice).
 */
async function request(method, url, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await requestOnce(method, url, opts); } catch (e) {
      if (String(method).toUpperCase() !== 'GET' || attempt >= 2 || !isTransient(e) || (opts.signal && opts.signal.aborted)) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}

function requestOnce(method, url, { headers = {}, body = null, timeoutMs = 60000, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = body == null ? null : (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const lib = u.protocol === 'http:' ? http : https;
    const h = { Accept: 'application/json', ...headers };
    if (data != null) { h['Content-Type'] = h['Content-Type'] || 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    if (u.username) h.Authorization = h.Authorization || 'Basic ' + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
    const r = lib.request({ protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method, headers: h,
      timeout: timeoutMs, ...(lib === https ? { agent: httpsAgent() } : {}) }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const s = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(s); } catch { json = null; } resolve({ status: res.statusCode, body: s, json }); });
    });
    r.on('timeout', () => r.destroy(new Error(`No answer from ${u.hostname} within ${Math.round(timeoutMs / 1000)} s.`)));
    r.on('error', reject);
    if (signal) { if (signal.aborted) r.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })); else signal.addEventListener('abort', () => r.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }); }
    if (data != null) r.write(data);
    r.end();
  });
}

/** true when the server's certificate chain could not be built (server sent no intermediate, or unknown CA). */
function isChainError(e) {
  return /UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|SELF_SIGNED_CERT_IN_CHAIN|unable to verify the first certificate|unable to get local issuer/i
    .test(`${e && e.code} ${e && e.message}`);
}

/**
 * fetch()-compatible wrapper over request(), so code written for fetch also trusts the system certificates.
 * Supports string, Buffer and FormData bodies (FormData is encoded as multipart by the platform's Response).
 */
async function httpFetch(url, init = {}) {
  const headers = { ...(init.headers || {}) };
  let body = init.body == null ? null : init.body;
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const enc = new Response(body);
    headers['Content-Type'] = enc.headers.get('content-type');
    body = Buffer.from(await enc.arrayBuffer());
  }
  const r = await request(init.method || 'GET', url, { headers, body, signal: init.signal, timeoutMs: init.timeoutMs || 15 * 60000 });
  return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => JSON.parse(r.body), text: async () => r.body };
}

/**
 * Download a file (binary) trusting the Windows certificates (office SSL inspection), following redirects,
 * reporting progress (0-100). On Windows, if Node cannot get through (proxy, blocked TLS), Windows' own downloader
 * (PowerShell, which uses the system proxy and certificates) is tried once. Errors say what happened, not "fetch failed".
 */
async function downloadFile(url, { onProgress, timeoutMs = 20 * 60000, redirects = 5, fallback = process.platform === 'win32' } = {}) {
  try { return await downloadOnce(url, { onProgress, timeoutMs, redirects }); } catch (e) {
    if (!fallback || /HTTP 4\d\d/.test(e.message)) throw e;
    try { return await downloadWithWindows(url, timeoutMs); } catch (e2) {
      throw new Error(`Could not download ${url}: ${e.message}. Windows' own downloader also failed: ${e2.message}. The office network may block it: try another network (for example a phone hotspot), or ask IT to allow ${new URL(url).hostname}.`);
    }
  }
}

function downloadOnce(url, { onProgress, timeoutMs, redirects }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const lib = u.protocol === 'http:' ? http : https;
    const r = lib.get({ protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, timeout: timeoutMs,
      headers: { 'User-Agent': 'mobile-automation-agent' }, ...(lib === https ? { agent: httpsAgent() } : {}) }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error('too many redirects'));
        return resolve(downloadOnce(new URL(res.headers.location, url).toString(), { onProgress, timeoutMs, redirects: redirects - 1 }));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const total = Number(res.headers['content-length']) || 0; const chunks = []; let got = 0; let last = -1;
      res.on('data', (c) => { chunks.push(c); got += c.length; const p = total ? Math.round((got / total) * 100) : -1; if (onProgress && p !== last && p >= 0) { last = p; onProgress(p); } });
      res.on('end', () => (total && got < total ? reject(new Error(`the connection closed after ${Math.round(got / 1048576)} of ${Math.round(total / 1048576)} MB`)) : resolve(Buffer.concat(chunks))));
      res.on('error', reject);
    });
    r.on('timeout', () => r.destroy(new Error(`no answer from ${u.hostname} within ${Math.round(timeoutMs / 1000)} s`)));
    r.on('error', (e) => reject(new Error(isChainError(e) ? `the certificate of ${u.hostname} is not trusted on this computer (office SSL inspection)` : (e.code || e.message))));
  });
}

function downloadWithWindows(url, timeoutMs) {
  const os = require('os'); const fs = require('fs'); const path = require('path'); const { execFile } = require('child_process');
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'maa-dl-')), 'file');
  const ps = `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri $env:MAA_URL -OutFile $env:MAA_OUT`;
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, MAA_URL: url, MAA_OUT: out }, timeout: timeoutMs, windowsHide: true }, (err, so, se) => {
      try {
        if (err) return reject(new Error(String(se || err.message).split(/\r?\n/).find((l) => l.trim()) || 'failed'));
        resolve(fs.readFileSync(out));
      } finally { fs.rmSync(path.dirname(out), { recursive: true, force: true }); }
    });
  });
}

module.exports = { request, httpFetch, isChainError, systemCaCerts, downloadFile };
