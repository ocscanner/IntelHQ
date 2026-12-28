const test = require('node:test'), assert = require('node:assert/strict');
const G = require('../growth-core.js');
test('counts can be typed the way X shows them', () => {
  assert.equal(G.parseCount('77,334'), 77334); assert.equal(G.parseCount('12.4M'), 12400000); assert.equal(G.parseCount('850k'), 850000);
  assert.equal(G.parseCount(''), null); assert.equal(G.parseCount('abc'), undefined); assert.equal(G.parseCount('-5'), undefined);
});
test('year rows: change from last December, imported views only for full months, rate only from paired months', () => {
  const days = {}; for (let d = 1; d <= 28; d++) days[`2026-02-${String(d).padStart(2, '0')}`] = { all: { impressions: 1000 } };
  days['2026-03-01'] = { all: { impressions: 5 } };
  const months = { '2025-12': { xFollowers: 100 }, '2026-01': { xFollowers: 150, xViews: 100000 } };
  const entries = [{ kind: 'revenue', source: 'x_ads', date: '2026-01-02', net: 1000 }, { kind: 'revenue', source: 'x_ads', date: '2026-04-02', net: 9999 }, { kind: 'expense', source: 'x_ads', date: '2026-01-02', net: 5 }, { kind: 'revenue', source: 'kofi', date: '2026-01-02', net: 7 }];
  const r = G.yearRows(months, 2026, 'x', entries, days);
  assert.equal(r[0].gained, 50); assert.equal(r[0].income, 1000); assert.equal(r[0].allIncome, 1007); assert.equal(r[1].views, 28000); assert.equal(r[2].views, null);
  const t = G.yearTotals(r, 100);
  assert.deepEqual([t.followers, t.gained, t.views, t.pairedMonths, t.perK], [150, 50, 128000, 1, 0.1]);
});
test('milestones: goals find the day they were reached, marks show the days between, other years stay out', () => {
  const rec = { items: [{ t: 'followers', n: 2000, d: '2026-01-11' }, { t: 'followers', n: 1000, d: '2025-12-31' }, { t: 'goal', n: 1500, y: 2026 }, { t: 'goal', n: 3000, y: 2026 }, { t: 'goal', n: 900, y: 2025 }, { t: 'first', d: '2026-02-01', text: 'x' }] };
  const m = G.milestones(rec, 2026);
  assert.deepEqual(m.goals.map((g) => [g.n, g.reached, g.left]), [[1500, '2026-01-11', 0], [3000, null, 1000]]);
  assert.deepEqual(m.marks.map((x) => [x.n, x.days, x.step]), [[2000, 11, 1000]]);
  assert.equal(m.firsts.length, 1); assert.deepEqual(G.milestones(undefined, 2026).marks, []);
});
