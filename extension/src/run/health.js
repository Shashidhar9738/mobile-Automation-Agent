'use strict';
/**
 * 0.10.30: the health of a client's automation, from its run records (newest first, as RunStore.list gives them):
 *   trend      pass rate of the last runs against the runs before them
 *   causes     why tests failed lately, the most common cause first (failure groups of each run)
 *   slowest    the tests that take longest on average
 *   languages  the latest result per app language (runs with -Dapp.language)
 *   problems   runs hurt by the network / tunnel, and logins the framework stopped
 * Only finished runs count; automatic re-runs are left out of the rates (they repeat a few tests of a run).
 */
const done = (r) => r && r.status !== 'running' && r.totals && r.totals.total > 0;
const rate = (runs) => {
  const t = runs.reduce((a, r) => ({ passed: a.passed + (r.totals.passed || 0), total: a.total + (r.totals.total || 0) }), { passed: 0, total: 0 });
  return t.total ? Math.round((t.passed / t.total) * 100) : null;
};

function health(runs, { window = 10 } = {}) {
  const all = (runs || []).filter(done);
  const main = all.filter((r) => !r.retryOf);
  const now = main.slice(0, window); const before = main.slice(window, window * 2);
  const trend = { now: rate(now), before: rate(before), runs: now.length };
  trend.change = trend.now !== null && trend.before !== null ? trend.now - trend.before : null;

  const causes = new Map();
  for (const r of all.slice(0, window)) {
    for (const g of r.failureGroups || []) {
      const k = g.key || g.title;
      const c = causes.get(k) || { title: g.title, kind: g.kind, hint: g.hint, tests: 0, runs: 0 };
      c.tests += (g.tests || []).length || 1; c.runs++; causes.set(k, c);
    }
  }

  const times = new Map();
  for (const r of all.slice(0, window)) {
    for (const t of r.tests || []) {
      if (!(t.durationMs > 0) || t.status === 'SKIP') continue;
      const k = `${String(t.className || '').split('.').pop()}.${t.method}`;
      const x = times.get(k) || { test: k, total: 0, n: 0 }; x.total += t.durationMs; x.n++; times.set(k, x);
    }
  }
  const slowest = [...times.values()].map((x) => ({ test: x.test, avgMs: Math.round(x.total / x.n), runs: x.n })).sort((a, b) => b.avgMs - a.avgMs).slice(0, 5);

  const languages = {};
  for (const r of main) {
    const lang = r.language || (r.props && r.props['app.language']);
    if (!lang || lang === '*' || languages[lang]) continue;
    languages[lang] = { lang, at: r.startedAt, status: r.status, passed: r.totals.passed || 0, total: r.totals.total || 0, rate: rate([r]), id: r.id };
  }

  const recent = (runs || []).slice(0, window);
  const problems = {
    network: recent.filter((r) => r.networkProblem).length,
    tunnelLost: recent.filter((r) => r.tunnelLost).length,
    loginStopped: (recent.find((r) => r.loginStopped) || {}).loginStopped || null,
    unstable: [...new Set(recent.flatMap((r) => r.unstable || []))].slice(0, 10),
  };
  const durations = main.slice(0, window).map((r) => r.durationMs).filter((d) => d > 0);
  const avgRunMs = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null;
  return { trend, causes: [...causes.values()].sort((a, b) => b.tests - a.tests).slice(0, 6), slowest, languages: Object.values(languages), problems, avgRunMs };
}

module.exports = { health };
