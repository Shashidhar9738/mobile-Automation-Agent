'use strict';
/**
 * LocatorForge connector (chunk C08: connection check).
 * LocatorForge is the existing locator-extraction service (FastAPI). It reads app builds (APK/IPA)
 * offline and produces locators + Java page objects. Upload/export are added in chunk C13.
 */

const EXPECTED = ['/api/upload', '/api/search', '/api/export/{session_id}', '/api/export/{session_id}/csv', '/api/merge/upload', '/api/merge/export/{session_id}'];

function friendlyError(url, e) {
  const code = (e && (e.cause && e.cause.code)) || (e && e.code) || '';
  if (e && e.name === 'AbortError') return `LocatorForge at ${url} did not answer within a few seconds. If it is on the office network, check that you are connected (VPN).`;
  if (/ECONNREFUSED/.test(code)) return `Nothing is running at ${url}. The LocatorForge service may be stopped — ask the team that runs it.`;
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `The address ${url} could not be found. Check it is typed correctly.`;
  if (/EHOSTUNREACH|ENETUNREACH|ETIMEDOUT/.test(code)) return `Can't reach ${url}. Are you connected to the office network or VPN?`;
  return `Could not connect to LocatorForge at ${url}: ${(e && e.message) || e}`;
}

/**
 * @returns {Promise<{ok:boolean, url:string, title?:string, version?:string, endpoints?:string[], missing?:string[], message:string}>}
 */
async function checkLocatorForge(url, { timeoutMs = 8000, fetchImpl = globalThis.fetch } = {}) {
  const base = String(url || '').trim().replace(/#.*$/, '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return { ok: false, url: base, message: 'Please enter an address starting with http:// or https://' };
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/openapi.json`, { signal: ctl.signal });
    if (!res.ok) return { ok: false, url: base, message: `LocatorForge answered with HTTP ${res.status}. The address may be wrong.` };
    const spec = await res.json();
    const endpoints = Object.keys(spec.paths || {});
    const missing = EXPECTED.filter((p) => !endpoints.includes(p));
    const ok = missing.length === 0;
    return {
      ok, url: base, title: spec.info && spec.info.title, version: spec.info && spec.info.version, endpoints, missing,
      message: ok ? `Connected to ${spec.info && spec.info.title} ${spec.info && spec.info.version} — all ${EXPECTED.length} expected functions are available.`
        : `Connected, but ${missing.length} expected function(s) are missing: ${missing.join(', ')}. LocatorForge may have changed.`,
    };
  } catch (e) {
    return { ok: false, url: base, message: friendlyError(base, e) };
  } finally { clearTimeout(timer); }
}

// ---------------------------------------------------------------- upload / export / import (chunk C13)

const fs = require('fs');
const path = require('path');
const baseUrl = (url) => String(url || '').trim().replace(/#.*$/, '').replace(/\/+$/, '');

async function lfFetch(url, init, timeoutMs, fetchImpl = globalThis.fetch) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctl.signal });
    if (!res.ok) {
      let detail = ''; try { detail = (await res.json()).detail; } catch { /* not json */ }
      throw new Error(`LocatorForge refused the request (HTTP ${res.status})${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
    }
    return res;
  } catch (e) {
    if (e.message && e.message.startsWith('LocatorForge refused')) throw e;
    throw new Error(friendlyError(url, e));
  } finally { clearTimeout(timer); }
}

/** Upload an app build. mode: 'sdui' (server-driven JSON screens) or 'native' (layouts / .strings). */
async function uploadBuild(url, filePath, mode = 'native', opts = {}) {
  const buf = fs.readFileSync(filePath);
  const form = new FormData();
  form.append('file', new Blob([buf]), path.basename(filePath));
  form.append('mode', mode);
  const res = await lfFetch(`${baseUrl(url)}/api/upload`, { method: 'POST', body: form }, opts.timeoutMs || 10 * 60000, opts.fetchImpl);
  return res.json();     // { session_id, app_type, filename, screen_count, element_count }
}

async function exportCsv(url, sessionId, opts = {}) {
  const res = await lfFetch(`${baseUrl(url)}/api/export/${encodeURIComponent(sessionId)}/csv`, {}, opts.timeoutMs || 120000, opts.fetchImpl);
  return res.text();
}

const SHORT_TAG_XPATH = /^\/\/([A-Za-z_][\w]*)\[/;
/**
 * Turn LocatorForge CSV rows (screen,name,strategy,value,platform,annotation) into locator-repository entries.
 * - "accessibility" -> accessibilityId
 * - XPaths with short class names (//TextView[...]) never match on Appium/UiAutomator2, which uses full class
 *   names, so they are rewritten to //*[...] and marked as adjusted.
 */
function rowsToLocators(csvRows, humanizeFn) {
  const [header, ...rows] = csvRows;
  const col = (n) => header.indexOf(n);
  const out = []; let adjusted = 0;
  for (const r of rows) {
    const strategyRaw = String(r[col('strategy')] || '').trim().toLowerCase();
    let value = String(r[col('value')] || '').trim();
    if (!value) continue;
    let strategy = { accessibility: 'accessibilityId', accessibilityid: 'accessibilityId', id: 'id', xpath: 'xpath', name: 'name', predicate: 'iosPredicate', classchain: 'iosClassChain' }[strategyRaw] || strategyRaw;
    let note = '';
    const m = SHORT_TAG_XPATH.exec(value);
    if (strategy === 'xpath' && m && !m[1].includes('.') && !m[1].startsWith('XCUIElementType')) { value = value.replace(SHORT_TAG_XPATH, '//*['); note = 'xpath adjusted'; adjusted++; }
    const platform = /ios/i.test(r[col('platform')] || '') ? 'ios' : /android/i.test(r[col('platform')] || '') ? 'android' : 'both';
    const screen = humanizeFn(String(r[col('screen')] || 'App'));
    const name = /[\s&]/.test(r[col('name')] || '') ? String(r[col('name')]).trim() : humanizeFn(String(r[col('name')] || value));
    out.push({ screen, name, strategy, value, platform, note });
  }
  return { locators: out, adjusted };
}

module.exports = { checkLocatorForge, EXPECTED, uploadBuild, exportCsv, rowsToLocators };
