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
    { id: 'dealId', label: 'Deal', type: 'deal' }, { id: 'status', label: 'Status', type: 'pstatus' },
    { id: 'due', label: 'Due', type: 'date' }, { id: 'dueTime', label: 'Time', type: 'time' }, { id: 'date', label: 'Posted on', type: 'date' },
    { id: 'platform', label: 'Platform', type: 'choice', options: ['X', 'Instagram', 'Facebook', 'Website', 'Other'] },
    { id: 'format', label: 'Format', type: 'choice', options: ['Post', 'Reel', 'Collab Reel', 'Collab post', 'Story', 'Video', 'Screenshot', 'Quote post', 'Embed', 'Repost or share', 'Article'] },
    { id: 'counts', label: 'Counts toward owed', type: 'check' }, { id: 'link', label: 'Link', type: 'link' },
    { id: 'views', label: 'Views (impressions)', type: 'count' }, { id: 'reach', label: 'Reach', type: 'count' }, { id: 'likes', label: 'Likes', type: 'count' },
    { id: 'comments', label: 'Replies or comments', type: 'count' }, { id: 'shares', label: 'Reposts or shares', type: 'count' }, { id: 'taps', label: 'Link taps', type: 'count' }, { id: 'checked', label: 'Numbers as of', type: 'date' },
    { id: 'notes', label: 'Plan or notes', wide: true }, { id: 'pinnedFrom', label: 'Pinned from', type: 'date' }, { id: 'pinnedUntil', label: 'Pinned until', type: 'date' },
    { id: 'highlight', label: 'In Highlight', type: 'check' }, { id: 'other', label: 'Other metrics' },
  ];
  const POST_STATUS = [{ id: 'planned', label: 'Planned' }, { id: 'ready', label: 'Ready to post' }, { id: 'posted', label: 'Posted' }];
  // Posts logged before due dates existed have no status: a date means it went out.
  const postStatus = (p) => p.status || (p.date ? 'posted' : 'planned');
  const isPosted = (p) => postStatus(p) === 'posted';
  const pad = (n) => String(n).padStart(2, '0');
  const isDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); if (!m) return false; const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3])); return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3]; };

  // What was typed → what is stored. undefined = not valid for this column.
  function parseCell(col, raw, IncomeCore) {
    const s = String(raw === null || raw === undefined ? '' : raw).trim();
    if (col.type === 'check') return raw === true;
    if (!s) return col.type === 'money' || col.type === 'count' ? null : '';
    if (col.type === 'money') { const c = IncomeCore.parseAmount(s); return c === null || c < 0 ? undefined : c; }
    if (col.type === 'count') { // 1,200 or 12.4K or 1.2M, the way the apps show them
      const m = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(s.replace(/[,\s]/g, '')), n = m ? Math.round(m[1] * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1) * 100) / 100 : NaN;
      return Number.isInteger(n) ? n : undefined;
    }
    if (col.type === 'date') return isDate(s) ? s : undefined;
    if (col.type === 'stage') return STAGES.some((x) => x.id === s) ? s : undefined;
    if (col.type === 'pstatus') return POST_STATUS.some((x) => x.id === s) ? s : undefined;
    if (col.type === 'time') return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : undefined;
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
      const mine = posts.filter((p) => p.dealId === d.id && isPosted(p) && (p.date || '').slice(0, 7) === mk);
      const planned = posts.filter((p) => p.dealId === d.id && !isPosted(p) && p.counts && (p.due || '').slice(0, 7) === mk).length;
      const done = mine.filter((p) => p.counts).length, need = d.required ?? null;
      const paid = entries.filter((e) => e.kind === 'revenue' && e.source === 'sponsorship' && e.date.slice(0, 7) === mk && e.counterparty.toLowerCase() === (d.name || '').toLowerCase()).reduce((t, e) => t + e.net, 0);
      const left = need === null ? null : Math.max(0, need - done);
      return { deal: d, need, done, extra: mine.length - done, left, planned, unplanned: left === null ? 0 : Math.max(0, left - planned), daysLeft, paid,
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
  const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
  // Posts not out yet, in the order they are due. time: 'HH:MM' now, so a 9 AM post is late at 9:01, not at midnight.
  function schedule(posts, today, time) {
    const list = posts.filter((p) => !isPosted(p)).sort((a, b) => ((a.due || '9999') + (a.dueTime || '99')).localeCompare((b.due || '9999') + (b.dueTime || '99')));
    const late = (p) => p.due && (p.due < today || (p.due === today && p.dueTime && p.dueTime < time));
    const week = addDays(today, 7), g = { late: [], today: [], week: [], later: [], undated: [] };
    for (const p of list) (!p.due ? g.undated : late(p) ? g.late : p.due === today ? g.today : p.due <= week ? g.week : g.later).push(p);
    return g;
  }
  // n due dates spread evenly over a month, never in the past, inside the contract dates.
  function planDates(month, n, today, deal) {
    const [y, m] = month.split('-').map(Number), last = `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
    let from = `${month}-01`, to = last;
    if (from < today) from = today;
    if (deal && deal.start && deal.start > from) from = deal.start;
    if (deal && deal.end && deal.end < to) to = deal.end;
    if (from > to || !(n > 0)) return [];
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
    return Array.from({ length: n }, (_, i) => addDays(from, Math.floor(((i + 0.5) * days) / n)));
  }
  // What the Briefing should say about sponsors right now.
  function reminders(deals, posts, entries, today, time) {
    const live = new Set(deals.filter((d) => !['paused', 'closed'].includes(d.stage)).map((d) => d.id)), name = Object.fromEntries(deals.map((d) => [d.id, d.name]));
    const s = schedule(posts.filter((p) => live.has(p.dealId)), today, time), out = [];
    const what = (p) => [name[p.dealId], p.format || 'post', p.platform && 'on ' + p.platform].filter(Boolean).join(' ');
    if (s.late.length) out.push({ key: 'late', tone: 'red', count: s.late.length, title: `${s.late.length} sponsor post${s.late.length === 1 ? ' is' : 's are'} late`, detail: s.late.slice(0, 3).map(what).join(', '), ids: s.late.map((p) => p.id) });
    if (s.today.length) out.push({ key: 'today', tone: 'amber', count: s.today.length, title: `${s.today.length} sponsor post${s.today.length === 1 ? '' : 's'} due today`, detail: s.today.slice(0, 3).map(what).join(', '), ids: s.today.map((p) => p.id) });
    for (const r of monthRows(deals, posts, entries, today)) {
      if (r.unplanned && r.daysLeft <= 14) out.push({ key: 'plan:' + r.deal.id, tone: 'amber', count: 0, title: `${r.deal.name}: ${r.unplanned} owed post${r.unplanned === 1 ? ' has' : 's have'} no due date`, detail: `${r.left} left this month with ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'} to go`, ids: [] });
      if (r.overdue) out.push({ key: 'pay:' + r.deal.id, tone: 'amber', count: 0, title: `${r.deal.name}: payment is past due`, detail: 'Log it in Brand Deals when it arrives', ids: [r.deal.nextPayment] });
    }
    const f = deals.filter((d) => live.has(d.id) && d.checkIn && d.checkIn <= today);
    if (f.length) out.push({ key: 'follow', tone: 'amber', count: 0, title: `Follow up with ${f.slice(0, 2).map((d) => d.name).join(' and ')}${f.length > 2 ? ` and ${f.length - 2} more` : ''}`, detail: f[0].nextStep || '', ids: f.map((d) => d.id + d.checkIn) });
    return out;
  }
  // ── Results ─────────────────────────────────────────────────────────────
  const METRICS = ['views', 'reach', 'likes', 'comments', 'shares', 'taps'];
  const has = (v) => typeof v === 'number';
  function results(posts, dealId, from, to) {
    const list = posts.filter((p) => isPosted(p) && p.dealId === dealId && p.date >= from && p.date <= to).sort((a, b) => b.date.localeCompare(a.date));
    const totals = Object.fromEntries(METRICS.map((k) => { const l = list.filter((p) => has(p[k])); return [k, l.length ? l.reduce((t, p) => t + p[k], 0) : null]; }));
    return { list, totals, missing: list.filter((p) => !has(p.views)), noLink: list.filter((p) => !p.link), top: list.filter((p) => has(p.views)).sort((a, b) => b.views - a.views)[0] || null };
  }
  // A sponsor update from the numbers entered, and nothing else: a post without numbers says so.
  function recap(deal, r, period, showDate) {
    const n = (v) => v.toLocaleString('en-US'), one = (v, a, b) => `${n(v)} ${v === 1 ? a : b}`, t = r.totals;
    const bits = (p) => [has(p.views) && one(p.views, 'view', 'views'), has(p.reach) && n(p.reach) + ' reached', has(p.likes) && one(p.likes, 'like', 'likes'), has(p.comments) && one(p.comments, 'comment', 'comments'), has(p.shares) && one(p.shares, 'share', 'shares'), has(p.taps) && one(p.taps, 'link tap', 'link taps')].filter(Boolean).join(', ');
    const what = (p) => [p.format || 'Post', p.platform].filter(Boolean).join(' on '), all = bits(t), measured = r.list.length - r.missing.length;
    const asOf = r.list.map((p) => p.checked || '').filter(Boolean).sort()[0];
    return [`Hi ${deal.name} team,`, '', `Here’s how your OC Scanner posts are doing (${period}).`, '',
      `Posts published: ${r.list.length}`, ...(all ? [`Total${measured < r.list.length ? ` for the ${one(measured, 'post', 'posts')} measured so far` : ''}: ${all}`] : []),
      ...(r.top && measured > 1 ? [`Top post: ${what(r.top)}, ${showDate(r.top.date)}, ${one(r.top.views, 'view', 'views')}`] : []), '',
      ...r.list.flatMap((p) => [`${showDate(p.date)}: ${what(p)}. ${bits(p) || 'Numbers to follow'}`, ...(p.link ? [p.link] : [])]), '',
      ...(asOf ? [`Numbers as of ${showDate(asOf)}.`, ''] : []), 'Let us know if you’d like to see more of anything here.', '', 'OC Scanner Admin Team'].join('\n');
  }
  function toCSV(columns, rows, csvCell, names) {
    const val = (c, r) => { const v = r[c.id]; return c.type === 'money' ? (v === null || v === undefined ? '' : (v / 100).toFixed(2)) : c.type === 'check' ? (v ? 'yes' : 'no') : c.type === 'stage' ? (STAGES.find((s) => s.id === v) || { label: '' }).label : c.type === 'deal' ? (names[v] || '') : c.type === 'pstatus' ? (POST_STATUS.find((x) => x.id === postStatus(r)) || { label: '' }).label : v; };
    return [columns.map((c) => csvCell(c.label)).join(','), ...rows.map((r) => columns.map((c) => csvCell(val(c, r))).join(','))].join('\r\n') + '\r\n';
  }
  return { STAGES, COLUMNS, POST_COLUMNS, POST_STATUS, postStatus, isPosted, schedule, planDates, reminders, METRICS, results, recap, parseCell, addMonth, monthRows, summary, toCSV };
});
