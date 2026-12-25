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
