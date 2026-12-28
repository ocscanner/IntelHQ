// OC Scanner IntelHQ — Growth view math: followers and views by month, next to income. Tested in income/test/.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GrowthCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PLATFORMS = [
    { id: 'x', label: 'X', views: 'Views (impressions)', sources: ['x_ads', 'x_subs', 'x_money'] },
    { id: 'ig', label: 'Instagram', views: 'Views' },
    { id: 'fb', label: 'Facebook', views: 'Views' },
    { id: 'web', label: 'Website', followers: 'Email subscribers', views: 'Visits' },
  ];
  const pad = (n) => String(n).padStart(2, '0');
  function parseCount(v) { // "77,334", "12.4M", "850k" → whole number; '' → null; anything else → undefined
    const s = String(v === null || v === undefined ? '' : v).trim().replace(/[,\s]/g, '');
    if (!s) return null;
    const m = /^(\d+(?:\.\d+)?)([kmb]?)$/i.exec(s);
    if (!m) return undefined;
    const n = Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()] || 1));
    return n <= 1e12 ? n : undefined;
  }
  // Views for a month from the X analytics import, only when every day of the month is there.
  function xMonthViews(days, month) {
    const [y, m] = month.split('-').map(Number), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    let total = 0;
    for (let d = 1; d <= n; d++) {
      const x = days && days[`${month}-${pad(d)}`], v = x && x.all && x.all.impressions;
      if (typeof v !== 'number') return null;
      total += v;
    }
    return total;
  }
  // 12 rows for a year. income: cents by month for this platform's own sources (null when it has none).
  function yearRows(months, year, platform, entries, xDays) {
    const p = PLATFORMS.find((x) => x.id === platform);
    let prev = (months[`${year - 1}-12`] || {})[platform + 'Followers'];
    return Array.from({ length: 12 }, (_, i) => {
      const month = `${year}-${pad(i + 1)}`, rec = months[month] || {};
      const followers = rec[platform + 'Followers'] ?? null;
      const typed = rec[platform + 'Views'] ?? null;
      const imported = platform === 'x' && typed === null ? xMonthViews(xDays, month) : null;
      const views = typed ?? imported;
      const rev = entries.filter((e) => e.kind === 'revenue' && e.date.slice(0, 7) === month);
      const sum = (l) => l.reduce((t, e) => t + e.net, 0);
      const own = p.sources ? sum(rev.filter((e) => p.sources.includes(e.source))) : null;
      const row = { month, followers, typed, imported, views, gained: followers !== null && prev !== null && prev !== undefined ? followers - prev : null,
        income: own, allIncome: sum(rev), perK: own && views ? own / 100 / (views / 1000) : null };
      if (followers !== null) prev = followers;
      return row;
    });
  }
  function yearTotals(rows, startFollowers) {
    const known = rows.filter((r) => r.followers !== null), last = known.length ? known[known.length - 1] : null;
    const start = startFollowers ?? (known.length > 1 ? known[0].followers : null);
    const paired = rows.filter((r) => r.income && r.views); // only months that have both, so gaps don't skew the rate
    const views = paired.reduce((t, r) => t + r.views, 0);
    return { followers: last ? last.followers : null, asOf: last ? last.month : null, gained: last && start !== null ? last.followers - start : null,
      views: rows.reduce((t, r) => t + (r.views || 0), 0), allIncome: rows.reduce((t, r) => t + r.allIncome, 0),
      perK: views ? paired.reduce((t, r) => t + r.income, 0) / 100 / (views / 1000) : null, pairedMonths: paired.length };
  }
  // Milestones live in one record next to the months (id below), so they save to HQ the same way.
  // items: { t:'followers', n, d } a count and the day it was reached · { t:'goal', n, y } · { t:'first', d, text }
  const MILESTONES = 'x-milestones';
  const dayNo = (iso) => Date.parse(iso + 'T00:00:00Z') / 864e5;
  function milestones(rec, year) {
    const items = ((rec && rec.items) || []).filter((x) => x && typeof x === 'object');
    const marks = items.filter((x) => x.t === 'followers' && x.n > 0 && x.d).sort((a, b) => a.n - b.n)
      .map((x, i, l) => ({ item: x, n: x.n, d: x.d, days: i ? dayNo(x.d) - dayNo(l[i - 1].d) : null, step: i ? x.n - l[i - 1].n : null }));
    const top = marks.length ? marks[marks.length - 1] : null;
    const goals = items.filter((x) => x.t === 'goal' && x.y === year).sort((a, b) => a.n - b.n)
      .map((x) => { const hit = marks.find((m) => m.n >= x.n); return { item: x, n: x.n, reached: hit ? hit.d : null, left: hit ? 0 : x.n - (top ? top.n : 0) }; });
    const inYear = (x) => x.d.slice(0, 4) === String(year);
    return { top, goals, marks: marks.filter(inYear).reverse(),
      firsts: items.filter((x) => x.t === 'first' && x.d && inYear(x)).sort((a, b) => b.d.localeCompare(a.d)).map((x) => ({ item: x, d: x.d, text: x.text })) };
  }
  return { MILESTONES, milestones, PLATFORMS, parseCount, xMonthViews, yearRows, yearTotals };
});
