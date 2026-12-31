'use strict';
/**
 * 0.10.29 App Lab: network lab. Plays one test case's steps several times on the same phone, each time with a different
 * network problem, and says how the app coped:
 *   normal     the reference run
 *   drop       the network goes off just before step N for some seconds, then comes back (a lost connection mid-flow)
 *   offline    the network goes off before step N and stays off (what does the app tell the user?)
 *   flaky      the network goes off for a few seconds every few steps
 *   slow       (local emulator only) a slow mobile network: EDGE / 3G speed and delay
 * Network switching: LambdaTest's session API (offline/online, checked on a real device), the local emulator through adb.
 */
const { request } = require('../core/http');
const SCR = require('./screen');

const NET_WORDS = /no internet|internet connection|connection (lost|error|failed|problem)|network|offline|sin conexi[oó]n|conexi[oó]n|sin internet|red no disponible|retry|try again|reintentar|intentar de nuevo/i;
const GENERIC = /something went wrong|algo sali[oó] mal|unknown error|error desconocido|unexpected error/i;

/**
 * A network switch for one session. { offline(on:boolean), slow(profile)|null, name }
 * @param o.provider 'lambdatest' | 'local'
 */
function controller({ provider, sessionId, username, key, adb, device, run, http = request }) {
  if (provider === 'lambdatest') {
    const auth = `Basic ${Buffer.from(`${username}:${key}`).toString('base64')}`;
    return {
      name: 'LambdaTest',
      async offline(on) {
        const r = await http('POST', `https://mobile-api.lambdatest.com/mobile-automation/api/v1/sessions/${sessionId}/update_network`, { headers: { Authorization: auth }, body: { mode: on ? 'offline' : 'online' }, timeoutMs: 60000 });
        const said = (r.json && (r.json.response || r.json.message)) || '';
        if (r.status >= 400 || !/success/i.test(said)) throw new Error(`LambdaTest did not switch the network ${on ? 'off' : 'on'}: ${said || `HTTP ${r.status}`}`);
      },
      slow: null,
    };
  }
  if (provider === 'local') {
    const sh = (args) => run(adb, ['-s', device, ...args], { timeout: 30000 });
    return {
      name: 'this computer\'s emulator',
      async offline(on) { await sh(['shell', 'svc', 'wifi', on ? 'disable' : 'enable']); await sh(['shell', 'svc', 'data', on ? 'disable' : 'enable']); },
      // the emulator console: network speed + delay (gsm, edge, umts, full)
      slow: /^emulator-/.test(device || '') ? async (profile) => { await sh(['emu', 'network', 'speed', profile]); await sh(['emu', 'network', 'delay', profile === 'full' ? 'none' : profile]); } : null,
    };
  }
  return null;
}

/** The scenarios to try for a flow of n steps (the drop goes where the flow is busiest: the middle tap after typing). */
function scenarios(steps, { dropAt = null, seconds = 10, slow = false } = {}) {
  const taps = steps.map((s, i) => (s.action === 'tap' ? i : -1)).filter((i) => i > 0);
  const at = dropAt !== null && dropAt !== undefined ? Number(dropAt) : (taps[Math.floor(taps.length / 2)] !== undefined ? taps[Math.floor(taps.length / 2)] : Math.floor(steps.length / 2));
  const out = [
    { id: 'normal', title: 'Normal network', explain: 'The reference run.' },
    { id: 'drop', title: `Network lost for ${seconds} s at step ${at + 1}`, explain: `Just before "${(steps[at] || {}).text || ''}" the network goes off for ${seconds} seconds, then comes back.`, at, seconds },
    { id: 'offline', title: `No network from step ${at + 1}`, explain: `The network goes off before "${(steps[at] || {}).text || ''}" and stays off: what does the app tell the user?`, at },
    { id: 'flaky', title: 'Unstable network', explain: 'The network goes off for 4 seconds before every second step.', every: 2, seconds: 4 },
  ];
  if (slow) out.push({ id: 'slow-edge', title: 'Slow network (EDGE)', explain: 'A slow 2.5G mobile network (emulator only).', profile: 'edge' }, { id: 'slow-umts', title: 'Average 3G network', explain: 'A 3G mobile network (emulator only).', profile: 'umts' });
  return out;
}

/**
 * How the app coped in one scenario, in plain words.
 * @param sc   the scenario
 * @param run  player result for it; base = the normal run's result (for timings)
 * @returns { grade: 'good'|'warn'|'bad', verdict, details:[text] }
 */
function judge(sc, run, base) {
  const steps = run.steps || []; const d = [];
  const sys = steps.find((s) => s.system); const left = steps.find((s) => s.left && !s.leftByBack);
  const stuck = steps.find((s) => s.stillBusy);
  const said = steps.filter((s) => s.appSaid).map((s) => s.appSaid);
  const lastXml = run.lastXml || '';
  const words = SCR.texts(lastXml).join(' | ');
  const clear = said.some((x) => NET_WORDS.test(x)) || NET_WORDS.test(words);
  const generic = said.some((x) => GENERIC.test(x));
  const finished = run.stoppedAt < 0;
  if (sc.id === 'normal') {
    if (!finished) return { grade: 'bad', verdict: `The flow does not pass even on a normal network: ${run.reason}`, details: ['Fix this first: the other results compare against a working run.'] };
    return { grade: 'good', verdict: `Passed in ${Math.round(steps.reduce((a, s) => a + (s.ms || 0), 0) / 1000)} s.`, details: [] };
  }
  if (sys) return { grade: 'bad', verdict: sys.system.kind === 'crash' ? `The app CRASHED: "${sys.system.message}".` : `The app FROZE: "${sys.system.message}".`, details: [`At step ${sys.i + 1} (${sys.text}).`] };
  if (left) return { grade: 'bad', verdict: 'The app closed by itself.', details: [`At step ${left.i + 1} (${left.text}).`] };
  if (stuck) d.push(`Step ${stuck.i + 1} kept a loading spinner for ${Math.round(stuck.settleMs / 1000)} s without telling the user anything.`);
  if (generic && !clear) d.push(`The app said "${said.find((x) => GENERIC.test(x))}" — a general error; it does not tell the user the network is the problem.`);
  if (clear) d.push('The app told the user about the connection problem.');
  if (sc.id === 'offline') {
    if (clear && !stuck) return { grade: 'good', verdict: 'Handled: the app clearly says there is no connection.', details: d };
    if (stuck) return { grade: 'bad', verdict: 'Endless loading with no network: the user is left waiting.', details: d };
    return { grade: 'warn', verdict: generic ? 'Only a general error is shown when the network is off.' : 'The app did not say anything about the missing network.', details: d };
  }
  if (finished) {
    const extra = base && base.steps ? steps.reduce((a, s) => a + (s.ms || 0), 0) - base.steps.reduce((a, s) => a + (s.ms || 0), 0) : null;
    if (sc.at !== undefined && run.finalAt !== undefined && run.finalAt === sc.at) d.push('The network went off right at a confirm/pay step: check the transaction history on the server for a DOUBLE transaction.');
    return { grade: stuck ? 'warn' : 'good', verdict: `Recovered: the flow finished${extra !== null && extra > 1000 ? ` (${Math.round(extra / 1000)} s slower than normal)` : ''}.`, details: d };
  }
  return { grade: clear ? 'warn' : 'bad', verdict: `The flow could not continue after the network came back: ${run.reason}`, details: d };
}

module.exports = { controller, scenarios, judge, NET_WORDS, GENERIC };
