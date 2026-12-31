'use strict';
/**
 * 0.10.29: the LambdaTest video of a cloud run, next to each failed test. The account may be shared by a whole
 * company, so only this person's sessions (username) inside the run's time window are used; a failed test gets the
 * session that started last before the test started.
 */
const { request } = require('../core/http');

const API = 'https://mobile-api.lambdatest.com/mobile-automation/api/v1';

/** This user's LambdaTest app sessions that started between from and to (ms). */
async function sessionsFor({ username, key, from, to, limit = 100 }) {
  const auth = { Authorization: `Basic ${Buffer.from(`${username}:${key}`).toString('base64')}` };
  const r = await request('GET', `${API}/sessions?limit=${limit}&username=${encodeURIComponent(username)}`, { headers: auth, timeoutMs: 20000 });
  if (r.status !== 200 || !r.json || !Array.isArray(r.json.data)) return [];
  return r.json.data
    .filter((s) => s.username === username)
    .map((s) => ({ id: s.session_id, at: Date.parse(s.create_timestamp), device: `${s.device || ''} ${s.version || ''}`.trim(), status: s.status_ind, video: s.video_url || null, name: s.name || '' }))
    .filter((s) => s.at >= from - 60000 && s.at <= to + 5000)
    .sort((a, b) => a.at - b.at);
}

/** Put the video link on each failed test (and the list on the run). Returns how many tests got one. */
function attach(run, sessions) {
  if (!sessions.length) return 0;
  run.cloudSessions = sessions.map(({ id, at, device, video }) => ({ id, at: new Date(at).toISOString(), device, video }));
  let n = 0;
  for (const t of (run.tests || []).filter((x) => x.status === 'FAIL')) {
    // TestNG writes "2026-12-22T18:15:12 IST": the zone name cannot be parsed, and the time is this computer's own
    const start = Date.parse(String(t.startedAt || '').replace(/\s+[A-Za-z]{2,5}$/, '')) || null;
    const s = start ? sessions.filter((x) => x.at <= start + 15000).pop() : (sessions.length === 1 ? sessions[0] : null);
    if (s && s.video) { t.video = s.video; n++; }
  }
  return n;
}

module.exports = { sessionsFor, attach, API };
