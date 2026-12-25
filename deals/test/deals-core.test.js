// Made-up data only: this repository is public.
const test = require('node:test'), assert = require('node:assert/strict');
const D = require('../deals-core.js'), C = require('../../income/income-core.js');
const deals = [{ id: 'a', name: 'Acme', stage: 'signed', monthly: 50000, required: 6, nextPayment: '2026-01-05' }, { id: 'b', name: 'Beta', stage: 'talks', checkIn: '2026-01-08' }, { id: 'c', name: 'Gone', stage: 'closed', monthly: 99, checkIn: '2025-01-01' }];
const posts = [{ dealId: 'a', date: '2026-01-02', counts: true, views: 10 }, { dealId: 'a', date: '2026-01-03', counts: false, views: 5 }, { dealId: 'a', date: '2025-12-30', counts: true }];
const entries = [C.normalizeEntry({ id: '1', date: '2026-01-04', source: 'sponsorship', kind: 'revenue', net: 50000, counterparty: 'acme' }), C.normalizeEntry({ id: '2', date: '2026-01-04', source: 'kofi', kind: 'revenue', net: 7 })];
test('this month: only counted posts reduce what is owed, and payments come from Income', () => {
  const [r] = D.monthRows(deals, posts, entries, '2026-01-10');
  assert.deepEqual([r.need, r.done, r.left, r.extra, r.paid, r.views, r.daysLeft, r.overdue], [6, 1, 5, 1, 50000, 15, 22, true]);
  assert.equal(D.monthRows([{ ...deals[0], required: null }], posts, [], '2026-01-10')[0].left, null);
});
test('summary leaves closed deals out', () => {
  const s = D.summary(deals, posts, entries, '2026-01-10');
  assert.deepEqual([s.signed, s.monthly, s.open, s.owed, s.next.name, s.late], [1, 50000, 1, 5, 'Beta', 1]);
});
test('cells are checked by type', () => {
  const p = (type, v) => D.parseCell({ type }, v, C);
  assert.equal(p('money', '$1,250.50'), 125050); assert.equal(p('money', ''), null); assert.equal(p('money', 'lots'), undefined);
  assert.equal(p('count', '1,200'), 1200); assert.equal(p('count', '0'), 0); assert.equal(p('count', '-1'), undefined);
  assert.equal(p('date', '2026-02-30'), undefined); assert.equal(p('link', 'javascript:alert(1)'), undefined); assert.equal(p('link', 'https://x.com/a'), 'https://x.com/a');
});
test('payment dates move a month without skipping short ones', () => {
  assert.equal(D.addMonth('2026-01-31'), '2026-02-28'); assert.equal(D.addMonth('2026-12-15'), '2027-01-15');
});
test('CSV cells cannot run as formulas', () => assert.match(D.toCSV(D.COLUMNS, [{ name: '=1+1', monthly: 500 }], C.csvCell, {}), /\r\n'=1\+1,.*5\.00/));

test('schedule: a timed post is late once its time passes, an untimed one the next day', () => {
  const p = [{ id: '1', status: 'planned', due: '2026-01-10', dueTime: '09:00' }, { id: '2', status: 'ready', due: '2026-01-10' }, { id: '3', status: 'planned', due: '2026-01-09' }, { id: '4', status: 'posted', due: '2026-01-01', date: '2026-01-01' }, { id: '5', status: 'planned', due: '2026-01-17' }, { id: '6', status: 'planned', due: '2026-01-18' }, { id: '7', date: '2025-01-01' }];
  const ids = (t) => Object.fromEntries(Object.entries(D.schedule(p, '2026-01-10', t)).map(([k, v]) => [k, v.map((x) => x.id).join()]));
  assert.deepEqual(ids('09:00'), { late: '3', today: '1,2', week: '5', later: '6', undated: '' });
  assert.equal(ids('09:01').late, '3,1');
});
test('planning spreads posts out, never in the past or outside the contract', () => {
  assert.deepEqual(D.planDates('2026-02', 4, '2026-01-10', {}), ['2026-02-04', '2026-02-11', '2026-02-18', '2026-02-25']);
  assert.ok(D.planDates('2026-01', 6, '2026-01-28', {}).every((d) => d >= '2026-01-28' && d <= '2026-01-31'));
  assert.deepEqual(D.planDates('2026-01', 2, '2026-01-01', { end: '2025-12-31' }), []); assert.deepEqual(D.planDates('2026-01', 0, '2026-01-01', {}), []);
});
test('planned posts do not count as done, and reminders cover late, today, unplanned, payment and follow-up', () => {
  const plan = [...posts, { id: 'l', dealId: 'a', status: 'planned', due: '2026-01-19', counts: true, format: 'Reel', platform: 'X' }, { id: 't', dealId: 'a', status: 'planned', due: '2026-01-20', counts: true }, { id: 'g', dealId: 'c', status: 'planned', due: '2026-01-01' }];
  const [r] = D.monthRows(deals, plan, [], '2026-01-20'); assert.deepEqual([r.done, r.left, r.planned, r.unplanned], [1, 5, 2, 3]);
  const m = D.reminders(deals, plan, [], '2026-01-20', '12:00');
  assert.deepEqual(m.map((x) => x.key), ['late', 'today', 'plan:a', 'pay:a', 'follow']); assert.equal(m[0].title, '1 sponsor post is late'); assert.equal(m[0].detail, 'Acme Reel on X');
});

test('results add up only what was entered, and the update never invents a number', () => {
  const p = [{ dealId: 'a', status: 'posted', date: '2026-01-02', platform: 'X', format: 'Video', views: 12400, likes: 1, link: 'https://x.com/1', checked: '2026-01-09' }, { dealId: 'a', status: 'posted', date: '2026-01-05', platform: 'Instagram' }, { dealId: 'a', status: 'posted', date: '2025-12-31', views: 9 }, { dealId: 'b', status: 'posted', date: '2026-01-02', views: 5 }, { dealId: 'a', status: 'planned', due: '2026-01-06' }];
  const r = D.results(p, 'a', '2026-01-01', '2026-01-31');
  assert.deepEqual([r.list.length, r.totals.views, r.totals.taps, r.missing.length, r.noLink.length], [2, 12400, null, 1, 1]);
  const t = D.recap(deals[0], r, 'January 2026', (d) => d);
  assert.match(t, /Posts published: 2/); assert.match(t, /Total for the 1 post measured so far: 12,400 views, 1 like\n/); assert.match(t, /Numbers to follow/); assert.match(t, /https:\/\/x\.com\/1/); assert.doesNotMatch(t, /null|undefined|link tap/);
  assert.equal(D.parseCell({ type: 'count' }, '12.4K', C), 12400); assert.equal(D.parseCell({ type: 'count' }, '1.5', C), undefined);
});
