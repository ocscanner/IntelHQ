// OC Scanner IntelHQ — Brand Deals: columns and math, kept apart from the page so it can be tested.
// Columns follow Christian's "OC Scanner brand deal tracker" sheet. Money is in whole cents.
// No deal data belongs in this repository (it is public): deals live in HQ's private database.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DealsCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const STAGES = [
    { id: 'lead', label: 'Lead' }, { id: 'talks', label: 'In talks' }, { id: 'signed', label: 'Signed' },
    { id: 'affiliate', label: 'Affiliate' }, { id: 'paused', label: 'Paused' }, { id: 'closed', label: 'Closed' },
  ];
  // main: shown before "All columns" is on. type: text (default), money, count, date, stage
  const COLUMNS = [
    { id: 'name', label: 'Deal', main: true }, { id: 'stage', label: 'Stage', type: 'stage', main: true },
    { id: 'nextStep', label: 'Next step', main: true, wide: true }, { id: 'checkIn', label: 'Follow up on', type: 'date', main: true },
    { id: 'monthly', label: 'Agreed $ / month', type: 'money', main: true }, { id: 'nextPayment', label: 'Next payment due', type: 'date', main: true },
    { id: 'required', label: 'Posts owed / month', type: 'count', main: true, hint: 'Blank = not agreed yet, 0 = no minimum' },
    { id: 'offeredPay', label: 'Offered pay', main: true }, { id: 'platforms', label: 'Platforms', main: true },
    { id: 'status', label: 'Status', main: true, wide: true }, { id: 'statusAsOf', label: 'Status as of', type: 'date' },
    { id: 'asked', label: 'What they asked for', wide: true }, { id: 'offered', label: 'What they offered', wide: true },
    { id: 'secondhand', label: 'Secondhand info' }, { id: 'counter', label: 'My draft counter (unsent)', wide: true },
    { id: 'deliverables', label: 'Agreed deliverables', wide: true }, { id: 'metrics', label: 'Required metrics' },
    { id: 'agreedPay', label: 'Agreed pay terms' }, { id: 'billing', label: 'Billing frequency' }, { id: 'paymentDue', label: 'Payment terms', wide: true },
    { id: 'paidHow', label: 'How I get paid', hint: 'A nickname, never an account number' }, { id: 'invoiceContact', label: 'Invoice contact' }, { id: 'vendor', label: 'Vendor setup' },
    { id: 'exclAsked', label: 'Exclusivity asked or offered', wide: true }, { id: 'exclAgreed', label: 'Exclusivity agreed', wide: true },
    { id: 'disclosure', label: 'Tags and disclosure', wide: true }, { id: 'extras', label: 'Extras that don’t count', wide: true },
    { id: 'start', label: 'Contract start', type: 'date' }, { id: 'end', label: 'Contract end', type: 'date' }, { id: 'exit', label: 'Exit terms' },
    { id: 'deadlines', label: 'Campaign deadlines' }, { id: 'flags', label: 'Flags', wide: true }, { id: 'where', label: 'Where talks happen' }, { id: 'notes', label: 'Notes', wide: true },
  ];
  const POST_COLUMNS = [
    { id: 'date', label: 'Date', type: 'date' }, { id: 'dealId', label: 'Deal', type: 'deal' },
    { id: 'platform', label: 'Platform', type: 'choice', options: ['X', 'Instagram', 'Facebook', 'Website', 'Other'] },
    { id: 'format', label: 'Format', type: 'choice', options: ['Post', 'Reel', 'Collab Reel', 'Collab post', 'Story', 'Video', 'Screenshot', 'Quote post', 'Embed', 'Repost or share', 'Article'] },
    { id: 'counts', label: 'Counts toward owed', type: 'check' }, { id: 'link', label: 'Link', type: 'link' },
    { id: 'views', label: 'Views', type: 'count' }, { id: 'reach', label: 'Reach', type: 'count' }, { id: 'taps', label: 'Link taps', type: 'count' },
    { id: 'notes', label: 'Notes', wide: true }, { id: 'pinnedFrom', label: 'Pinned from', type: 'date' }, { id: 'pinnedUntil', label: 'Pinned until', type: 'date' },
    { id: 'highlight', label: 'In Highlight', type: 'check' }, { id: 'other', label: 'Other metrics' },
  ];
  const pad = (n) => String(n).padStart(2, '0');
  const isDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); if (!m) return false; const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3])); return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3]; };

  // What was typed → what is stored. undefined = not valid for this column.
  function parseCell(col, raw, IncomeCore) {
    const s = String(raw === null || raw === undefined ? '' : raw).trim();
    if (col.type === 'check') return raw === true;
    if (!s) return col.type === 'money' || col.type === 'count' ? null : '';
    if (col.type === 'money') { const c = IncomeCore.parseAmount(s); return c === null || c < 0 ? undefined : c; }
    if (col.type === 'count') { const n = Number(s.replace(/,/g, '')); return Number.isInteger(n) && n >= 0 ? n : undefined; }
    if (col.type === 'date') return isDate(s) ? s : undefined;
    if (col.type === 'stage') return STAGES.some((x) => x.id === s) ? s : undefined;
    if (col.type === 'link') return /^https?:\/\/\S+$/i.test(s) ? s : undefined;
    return s.slice(0, 4000);
  }

  function addMonth(iso, day) { // Jan 31 → Feb 28 → Mar 31 when the usual day is given
    const [y, m, d] = iso.split('-').map(Number), last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const t = new Date(Date.UTC(y, m, Math.min(day || d, last)));
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }

  // This month for each signed deal: posts done and left, and what has been paid (from Income).
  function monthRows(deals, posts, entries, today) {
    const mk = today.slice(0, 7), [y, m] = mk.split('-').map(Number);
    const daysLeft = new Date(Date.UTC(y, m, 0)).getUTCDate() - Number(today.slice(8)) + 1;
    return deals.filter((d) => d.stage === 'signed').map((d) => {
      const mine = posts.filter((p) => p.dealId === d.id && (p.date || '').slice(0, 7) === mk);
      const done = mine.filter((p) => p.counts).length, need = d.required ?? null;
      const paid = entries.filter((e) => e.kind === 'revenue' && e.source === 'sponsorship' && e.date.slice(0, 7) === mk && e.counterparty.toLowerCase() === (d.name || '').toLowerCase()).reduce((t, e) => t + e.net, 0);
      return { deal: d, need, done, extra: mine.length - done, left: need === null ? null : Math.max(0, need - done), daysLeft, paid,
        views: mine.reduce((t, p) => t + (p.views || 0), 0), overdue: !!(d.nextPayment && d.nextPayment < today) };
    });
  }
  function summary(deals, posts, entries, today) {
    const rows = monthRows(deals, posts, entries, today), signed = deals.filter((d) => d.stage === 'signed');
    const open = deals.filter((d) => ['lead', 'talks'].includes(d.stage));
    const follow = deals.filter((d) => d.checkIn && !['closed', 'paused'].includes(d.stage)).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
    return { signed: signed.length, monthly: signed.reduce((t, d) => t + (d.monthly || 0), 0), noRate: signed.filter((d) => d.monthly === null || d.monthly === undefined).length,
      open: open.length, owed: rows.reduce((t, r) => t + (r.left || 0), 0), needTotal: rows.reduce((t, r) => t + (r.need || 0), 0), noTerms: rows.filter((r) => r.need === null).length,
      paid: rows.reduce((t, r) => t + r.paid, 0), overdue: rows.filter((r) => r.overdue).length, next: follow[0] || null, late: follow.filter((d) => d.checkIn < today).length };
  }
  function toCSV(columns, rows, csvCell, names) {
    const val = (c, r) => { const v = r[c.id]; return c.type === 'money' ? (v === null || v === undefined ? '' : (v / 100).toFixed(2)) : c.type === 'check' ? (v ? 'yes' : 'no') : c.type === 'stage' ? (STAGES.find((s) => s.id === v) || { label: '' }).label : c.type === 'deal' ? (names[v] || '') : v; };
    return [columns.map((c) => csvCell(c.label)).join(','), ...rows.map((r) => columns.map((c) => csvCell(val(c, r))).join(','))].join('\r\n') + '\r\n';
  }
  return { STAGES, COLUMNS, POST_COLUMNS, parseCell, addMonth, monthRows, summary, toCSV };
});
