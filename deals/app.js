// OC Scanner IntelHQ — Brand Deals page. Columns and math are in deals-core.js.
// Works on this browser's copy (KEY); income/hq-sync.js saves it to HQ's private database.
(function () {
  'use strict';
  const C = window.IncomeCore, D = window.DealsCore;
  const KEY = 'ocs-deals-v1', INCOME_KEY = 'ocs-income-v1';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fd = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return `${MON[m - 1]} ${d}${y === +C.todayPacific().slice(0, 4) ? '' : ', ' + y}`; };
  const now = () => new Date().toISOString();
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  const fail = (m) => { const el = $('#storage-error'); el.textContent = m; el.hidden = false; };

  function load() {
    try { const d = JSON.parse(localStorage.getItem(KEY) || '{}'); return { version: 1, deals: d.deals || [], posts: d.posts || [] }; }
    catch (e) { fail('Couldn’t read the deals saved on this device (' + e.message + '). Nothing has been changed.'); return { version: 1, deals: [], posts: [] }; }
  }
  let data = load(), allCols = false, showClosed = false, editing = null, stale = false;
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); window.HQSync.queue(); }
    catch (e) { fail('Couldn’t save on this device: ' + e.message); }
  }
  const incomeData = () => { try { return JSON.parse(localStorage.getItem(INCOME_KEY)) || {}; } catch (e) { return {}; } };
  const entries = () => (incomeData().entries || []).map(C.normalizeEntry);
  const names = () => Object.fromEntries(data.deals.map((d) => [d.id, d.name]));

  // ── Grid ────────────────────────────────────────────────────────────────
  const SHEETS = {
    deals: { columns: () => (allCols ? D.COLUMNS : D.COLUMNS.filter((c) => c.main)), all: D.COLUMNS, list: () => data.deals,
      rows: () => data.deals.filter((d) => showClosed || !['paused', 'closed'].includes(d.stage)).sort((a, b) => rank(a) - rank(b) || (a.name || '').localeCompare(b.name || '')), noun: 'deal' },
    posts: { columns: () => D.POST_COLUMNS, all: D.POST_COLUMNS, list: () => data.posts, rows: () => data.posts.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')), noun: 'post' },
  };
  const ORDER = ['signed', 'talks', 'lead', 'affiliate', 'paused', 'closed'];
  const rank = (d) => ORDER.indexOf(d.stage);

  function show(col, row) {
    const v = row[col.id];
    if (col.type === 'stage') return `<span class="stage ${esc(v)}">${esc((D.STAGES.find((s) => s.id === v) || { label: 'Pick a stage' }).label)}</span>`;
    if (col.type === 'money') return v === null || v === undefined ? '' : esc(C.formatMoney(v));
    if (col.type === 'count') return v === null || v === undefined ? '' : Number(v).toLocaleString('en-US');
    if (col.type === 'date') return esc(fd(v));
    if (col.type === 'deal') return esc(names()[v] || (v ? 'Deleted deal' : ''));
    if (col.type === 'link') return v ? `<span class="clip">${esc(v.replace(/^https?:\/\/(www\.)?/, ''))}</span>` : '';
    return `<span class="clip">${esc(v)}</span>`;
  }
  function grid(sheet) {
    const S = SHEETS[sheet], cols = S.columns(), rows = S.rows(), today = C.todayPacific();
    if (!rows.length) return `<div class="empty">${sheet === 'deals' ? 'No deals here yet. Use “+ Add deal” to start.' : 'No sponsored posts logged yet. Use “+ Log post” to add one.'}</div>`;
    return `<table><thead><tr>${cols.map((c) => `<th scope="col"${c.hint ? ` title="${esc(c.hint)}"` : ''}>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr data-id="${esc(r.id)}">${cols.map((c, i) => {
      if (c.type === 'check') return `<td data-col="${c.id}"><input type="checkbox" data-check ${r[c.id] ? 'checked' : ''} aria-label="${esc(c.label)}"></td>`;
      const first = i === 0, late = ['checkIn', 'nextPayment'].includes(c.id) && r[c.id] && r[c.id] < today;
      return `<td data-col="${c.id}"${c.wide ? ' class="wide"' : ''}><button type="button" class="cell${['money', 'count'].includes(c.type) ? ' num' : ''}${first ? ' name' : ''}${late ? ' late' : ''}" ${first ? 'data-open' : 'data-edit'} aria-label="${esc(c.label)}: ${first ? 'open ' : 'edit '}${esc(first ? (sheet === 'deals' ? r.name : fd(r.date)) : '')}">${show(c, r)}${late ? ' (past)' : ''}</button></td>`;
    }).join('')}</tr>`).join('')}</tbody></table>`;
  }

  function field(col, row, attrs) {
    const v = row[col.id], val = col.type === 'money' ? (v === null || v === undefined ? '' : (v / 100).toFixed(2)) : v ?? '';
    const opts = (list) => list.map(([id, l]) => `<option value="${esc(id)}"${id === (v || '') ? ' selected' : ''}>${esc(l)}</option>`).join('');
    if (col.type === 'stage') return `<select ${attrs}>${opts(D.STAGES.map((s) => [s.id, s.label]))}</select>`;
    if (col.type === 'deal') return `<select ${attrs}>${opts([['', 'Pick a deal'], ...data.deals.map((d) => [d.id, d.name])])}</select>`;
    if (col.type === 'choice') return `<select ${attrs}>${opts([['', '—'], ...col.options.map((o) => [o, o]), ...(v && !col.options.includes(v) ? [[v, v]] : [])])}</select>`;
    if (col.type === 'date') return `<input type="date" ${attrs} value="${esc(val)}">`;
    if (col.type === 'check') return `<input type="checkbox" ${attrs} ${v ? 'checked' : ''}>`;
    if (['money', 'count'].includes(col.type)) return `<input inputmode="decimal" autocomplete="off" ${attrs} value="${esc(val)}">`;
    if (col.wide) return `<textarea ${attrs} maxlength="4000">${esc(val)}</textarea>`;
    return `<input ${attrs} maxlength="4000" autocomplete="off" value="${esc(val)}">`;
  }

  function set(sheet, id, colId, value) {
    const row = SHEETS[sheet].list().find((x) => x.id === id);
    if (!row || row[colId] === value) return;
    const at = now();
    row[colId] = value; row.updatedAt = at;
    if (sheet === 'deals' && colId === 'status') row.statusAsOf = C.todayPacific();
    save();
  }
  function startEdit(sheet, td) {
    const id = td.closest('tr').dataset.id, col = SHEETS[sheet].all.find((c) => c.id === td.dataset.col);
    const row = SHEETS[sheet].list().find((x) => x.id === id);
    if (!row) return;
    editing = { sheet, id, col: col.id };
    td.innerHTML = field(col, row, `aria-label="${esc(col.label)}"`);
    const el = td.firstElementChild;
    el.focus();
    if (el.select && el.tagName === 'INPUT' && el.type !== 'date') el.select();
    let done = false;
    const finish = (keep, move) => {
      if (done) return;
      const v = keep ? D.parseCell(col, el.value, C) : null;
      if (keep && v === undefined) {
        td.classList.add('bad');
        el.setCustomValidity(col.type === 'link' ? 'Paste a full link starting with https://' : 'Enter a number');
        el.reportValidity(); el.setCustomValidity('');
        if (move === null) { done = true; editing = null; render(); fail(`${col.label} wasn’t changed: “${el.value}” isn’t valid there.`); }
        return;
      }
      done = true; editing = null;
      if (keep) { $('#storage-error').hidden = true; set(sheet, id, col.id, v); }
      render();
      const cells = $$(`#${sheet} tr[data-id="${CSS.escape(id)}"] td`), at = cells.findIndex((c) => c.dataset.col === col.id);
      const next = move === null ? null : cells[at + (move || 0)] || cells[at];
      const btn = next && $('button, input', next);
      if (btn) { btn.focus(); if (move && btn.matches('[data-edit]')) startEdit(sheet, next); }
    };
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(false, 0); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true, e.shiftKey ? -1 : 1); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true, 0); }
    });
    if (el.tagName === 'SELECT') el.addEventListener('change', () => finish(true, 0));
    el.addEventListener('blur', () => finish(true, null));
  }
  for (const sheet of ['deals', 'posts']) {
    $('#' + sheet).addEventListener('click', (e) => {
      const td = e.target.closest('td');
      if (!td) return;
      if (e.target.closest('[data-open]')) openForm(sheet, td.closest('tr').dataset.id);
      else if (e.target.closest('[data-edit]')) startEdit(sheet, td);
    });
    $('#' + sheet).addEventListener('change', (e) => {
      if (e.target.matches('[data-check]')) { const td = e.target.closest('td'); set(sheet, td.closest('tr').dataset.id, td.dataset.col, e.target.checked); renderTop(); }
    });
  }

  // ── Whole record ────────────────────────────────────────────────────────
  let current = null;
  function openForm(sheet, id, preset) {
    const S = SHEETS[sheet], row = id ? S.list().find((x) => x.id === id) : Object.assign({}, preset);
    if (!row) return;
    current = { sheet, id: id || null };
    $('#dlg-title').textContent = id ? (sheet === 'deals' ? row.name : 'Edit post') : (sheet === 'deals' ? 'Add deal' : 'Log post');
    $('#form-errors').hidden = true;
    $('#fields').innerHTML = S.all.map((c) => `<label${c.wide ? ' class="wide"' : ''}>${esc(c.label)}${field(c, row, `name="${c.id}"`)}${c.hint ? `<span class="hint">${esc(c.hint)}</span>` : ''}</label>`).join('')
      + (sheet === 'posts' && row.link ? `<p class="wide" style="margin:0"><a href="${esc(row.link)}" target="_blank" rel="noopener noreferrer">Open the post ↗</a></p>` : '');
    $('#del').hidden = !id; $('#del').textContent = 'Delete'; $('#del').dataset.armed = '';
    $('#dlg').showModal();
  }
  $('#form').addEventListener('submit', (e) => {
    e.preventDefault();
    const S = SHEETS[current.sheet], out = {}, errs = [];
    for (const c of S.all) {
      const el = e.target.elements[c.id], v = D.parseCell(c, c.type === 'check' ? el.checked : el.value, C);
      if (v === undefined) errs.push(`${c.label} isn’t valid.`); else out[c.id] = v;
    }
    if (current.sheet === 'deals' && !out.name) errs.push('Give the deal a name.');
    if (current.sheet === 'posts' && !out.date) errs.push('Pick a date.');
    if (current.sheet === 'posts' && !out.dealId) errs.push('Pick a deal.');
    if (errs.length) { const ul = $('#form-errors'); ul.innerHTML = errs.map((x) => `<li>${esc(x)}</li>`).join(''); ul.hidden = false; ul.scrollIntoView({ block: 'nearest' }); return; }
    const at = now(), list = S.list(), row = current.id && list.find((x) => x.id === current.id);
    if (row) { if (current.sheet === 'deals' && out.status !== (row.status || '') && out.statusAsOf === (row.statusAsOf || '')) out.statusAsOf = C.todayPacific(); Object.assign(row, out, { updatedAt: at }); }
    else list.push(Object.assign({ id: uid(), createdAt: at, updatedAt: at }, out));
    save(); $('#dlg').close(); render();
  });
  $('#del').addEventListener('click', (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; setTimeout(() => { b.dataset.armed = ''; b.textContent = 'Delete'; }, 4000); return; }
    const k = SHEETS[current.sheet] === SHEETS.deals ? 'deals' : 'posts';
    data[k] = data[k].filter((x) => x.id !== current.id);
    save(); $('#dlg').close(); render();
  });
  $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $$('dialog').forEach((d) => d.addEventListener('close', () => { if (stale) refresh(); }));
  $('#add-deal').addEventListener('click', () => openForm('deals', null, { stage: 'lead' }));
  $('#add-post').addEventListener('click', () => { const s = data.deals.filter((d) => d.stage === 'signed'); openForm('posts', null, { date: C.todayPacific(), counts: true, dealId: s.length === 1 ? s[0].id : '' }); });

  // ── Payment → Income ────────────────────────────────────────────────────
  let paying = null;
  function openPay(id) {
    paying = data.deals.find((d) => d.id === id);
    if (!paying) return;
    const f = $('#pay-form');
    f.reset(); $('#pay-errors').hidden = true;
    $('#pay-title').textContent = 'Log payment from ' + paying.name;
    f.date.value = C.todayPacific(); f.gross.value = paying.monthly ? (paying.monthly / 100).toFixed(2) : '';
    $('#dlg-pay').showModal();
  }
  $('#pay-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target, gross = C.parseAmount(f.gross.value), fee = f.fee.value.trim() ? C.parseAmount(f.fee.value) : 0, at = now(), id = uid();
    const entry = C.normalizeEntry({ id, date: f.date.value, source: 'sponsorship', kind: 'revenue', gross, fee: fee || 0, destination: f.destination.value, counterparty: paying.name.slice(0, 80), note: 'Logged from Brand Deals', fingerprint: 'manual|' + id, createdAt: at, updatedAt: at });
    const errs = fee === null ? ['Fees isn’t a number.'] : gross === null || gross <= 0 ? ['Enter the amount received.'] : C.validateEntry(entry);
    if (errs.length) { const ul = $('#pay-errors'); ul.innerHTML = errs.map((x) => `<li>${esc(x)}</li>`).join(''); ul.hidden = false; return; }
    try {
      const inc = Object.assign({ version: 1, entries: [], batches: [], history: [], destinations: [], mappings: {} }, JSON.parse(localStorage.getItem(INCOME_KEY) || '{}'));
      inc.entries.push(entry);
      inc.history.unshift({ at, action: 'add', text: `Sponsorship ${C.formatMoney(entry.net)} from ${paying.name} (Brand Deals)`, id });
      localStorage.setItem(INCOME_KEY, JSON.stringify(inc));
    } catch (err) { fail('Couldn’t add that to Income: ' + err.message); $('#dlg-pay').close(); return; }
    const deal = data.deals.find((d) => d.id === paying.id);
    if (deal && deal.nextPayment) { deal.nextPayment = D.addMonth(deal.nextPayment); deal.updatedAt = at; }
    save(); $('#dlg-pay').close(); render();
  });

  // ── Top cards, this month ───────────────────────────────────────────────
  function renderTop() {
    const today = C.todayPacific(), s = D.summary(data.deals, data.posts, entries(), today);
    const kpi = (l, v, sub) => `<div class="kpi"><div class="lbl">${l}</div><div class="val num">${v}</div><div class="sub">${sub}</div></div>`;
    $('#kpis').innerHTML = kpi('Signed per month', C.formatMoney(s.monthly, { whole: true }), `${s.signed} signed deal${s.signed === 1 ? '' : 's'}${s.noRate ? `, <span class="xa-bad">${s.noRate} with no rate entered</span>` : ''}`)
      + kpi('Open talks', s.open, 'leads and deals in talks')
      + kpi('Posts still owed', s.needTotal ? s.owed : '–', s.needTotal ? `of ${s.needTotal} this month` : s.noTerms ? 'set “Posts owed / month” on signed deals' : 'nothing owed this month')
      + kpi('Next follow-up', s.next ? esc(fd(s.next.checkIn)) : '–', s.next ? `${esc(s.next.name)}${s.late ? ` <span class="xa-bad">(${s.late} past due)</span>` : ''}` : 'add a “Follow up on” date');
    const rows = D.monthRows(data.deals, data.posts, entries(), today);
    $('#month-title').textContent = new Date(today + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    $('#month').innerHTML = rows.length ? `<table class="tbl"><thead><tr><th>Deal</th><th>Posts</th><th class="r">Extra posts</th><th class="r">Views</th><th class="r">Paid</th><th>Next payment</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr>
      <td><strong>${esc(r.deal.name)}</strong></td><td>${r.need === null ? '<span class="muted">No number agreed yet</span>' : r.need === 0 ? 'No minimum' : `${r.done} of ${r.need}${r.left ? ` · ${r.left} left in ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}` : ' · done'}<span class="meter"><i style="width:${Math.min(100, (r.done / r.need) * 100)}%"></i></span>`}</td>
      <td class="r num">${r.extra}</td><td class="r num">${r.views.toLocaleString('en-US')}</td><td class="r num">${C.formatMoney(r.paid)}${r.deal.monthly ? `<br><span class="muted">of ${C.formatMoney(r.deal.monthly)}</span>` : ''}</td>
      <td class="${r.overdue ? 'xa-bad' : ''}">${r.deal.nextPayment ? esc(fd(r.deal.nextPayment)) + (r.overdue ? ' (past)' : '') : '<span class="muted">No date</span>'}</td><td class="r"><button type="button" class="small" data-pay="${esc(r.deal.id)}">Log payment</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No signed deals yet. Set a deal’s stage to Signed and it shows up here.</div>';
  }
  $('#month').addEventListener('click', (e) => { const b = e.target.closest('[data-pay]'); if (b) openPay(b.dataset.pay); });

  function render() {
    renderTop();
    if (editing) return;
    for (const s of ['deals', 'posts']) { const el = $('#' + s), x = el.scrollLeft, y = el.scrollTop; el.innerHTML = grid(s); el.scrollLeft = x; el.scrollTop = y; }
    $('#all-cols').setAttribute('aria-pressed', String(allCols)); $('#show-closed').setAttribute('aria-pressed', String(showClosed));
  }
  // Another device or tab changed something. Wait if he is in the middle of an edit.
  function refresh() {
    if (editing || $('dialog[open]')) { stale = true; data = load(); return; }
    stale = false; data = load(); render();
  }
  $$('.views [role=tab]').forEach((b) => b.addEventListener('click', () => {
    $$('.views [role=tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    $$('section[role=tabpanel]').forEach((s) => { s.hidden = s.id !== 'view-' + b.dataset.view; });
  }));
  $('#all-cols').addEventListener('click', () => { allCols = !allCols; render(); });
  $('#show-closed').addEventListener('click', () => { showClosed = !showClosed; render(); });
  $('#export').addEventListener('click', () => {
    const posts = $('.views [aria-selected=true]').dataset.view === 'posts', S = SHEETS[posts ? 'posts' : 'deals'];
    const url = URL.createObjectURL(new Blob([D.toCSV(S.all, posts ? S.rows() : data.deals, C.csvCell, names())], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `ocscanner-${posts ? 'sponsored-posts' : 'brand-deals'}-${C.todayPacific()}.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) refresh();
    if (e.key === INCOME_KEY) renderTop();
    if (e.key === 'ocs-theme') { if (e.newValue === 'light') document.documentElement.setAttribute('data-theme', 'light'); else document.documentElement.removeAttribute('data-theme'); }
  });
  render();
})();
