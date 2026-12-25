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
  const clock = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Los_Angeles' });
  const ft = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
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
    posts: { columns: () => D.POST_COLUMNS, all: D.POST_COLUMNS, list: () => data.posts, rows: () => data.posts.slice().sort((a, b) => (b.date || b.due || '').localeCompare(a.date || a.due || '')), noun: 'post' },
  };
  const ORDER = ['signed', 'talks', 'lead', 'affiliate', 'paused', 'closed'];
  const rank = (d) => ORDER.indexOf(d.stage);

  function show(col, row) {
    const v = row[col.id];
    if (col.type === 'stage') return `<span class="stage ${esc(v)}">${esc((D.STAGES.find((s) => s.id === v) || { label: 'Pick a stage' }).label)}</span>`;
    if (col.type === 'money') return v === null || v === undefined ? '' : esc(C.formatMoney(v));
    if (col.type === 'count') return v === null || v === undefined ? '' : Number(v).toLocaleString('en-US');
    if (col.type === 'pstatus') { const st = D.postStatus(row); return `<span class="stage ${st === 'posted' ? 'signed' : st === 'ready' ? 'talks' : ''}">${esc(D.POST_STATUS.find((x) => x.id === st).label)}</span>`; }
    if (col.type === 'time') return esc(ft(v));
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
      if (c.type === 'link' && r[c.id]) return `<td data-col="${c.id}"><a class="open-link" href="${esc(r[c.id])}" target="_blank" rel="noopener noreferrer">Open post ↗</a></td>`; // changed from the full record
      const first = i === 0, late = ['checkIn', 'nextPayment', 'due'].includes(c.id) && r[c.id] && r[c.id] < today && !(c.id === 'due' && D.isPosted(r));
      return `<td data-col="${c.id}"${c.wide ? ' class="wide"' : ''}><button type="button" class="cell${['money', 'count'].includes(c.type) ? ' num' : ''}${first ? ' name' : ''}${late ? ' late' : ''}" ${first ? 'data-open' : 'data-edit'} aria-label="${esc(c.label)}: ${first ? 'open ' : 'edit '}${esc(first ? (sheet === 'deals' ? r.name : names()[r.dealId]) : '')}">${show(c, r)}${late ? ' (past)' : ''}</button></td>`;
    }).join('')}</tr>`).join('')}</tbody></table>`;
  }

  function field(col, row, attrs) {
    const v = row[col.id], val = col.type === 'money' ? (v === null || v === undefined ? '' : (v / 100).toFixed(2)) : v ?? '';
    const opts = (list) => list.map(([id, l]) => `<option value="${esc(id)}"${id === (v || '') ? ' selected' : ''}>${esc(l)}</option>`).join('');
    if (col.type === 'stage') return `<select ${attrs}>${opts(D.STAGES.map((s) => [s.id, s.label]))}</select>`;
    if (col.type === 'deal') return `<select ${attrs}>${opts([['', 'Pick a deal'], ...data.deals.map((d) => [d.id, d.name])])}</select>`;
    if (col.type === 'choice') return `<select ${attrs}>${opts([['', '—'], ...col.options.map((o) => [o, o]), ...(v && !col.options.includes(v) ? [[v, v]] : [])])}</select>`;
    if (col.type === 'pstatus') return `<select ${attrs}>${D.POST_STATUS.map((x) => `<option value="${x.id}"${x.id === D.postStatus(row) ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select>`;
    if (col.type === 'time') return `<input type="time" ${attrs} value="${esc(val)}">`;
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
    if (sheet === 'posts' && D.METRICS.includes(colId)) row.checked = value === null && !D.METRICS.some((k) => typeof row[k] === 'number') ? '' : C.todayPacific();
    if (sheet === 'posts' && colId === 'status') row.date = value === 'posted' ? row.date || C.todayPacific() : '';
    if (sheet === 'posts' && colId === 'date' && value) row.status = 'posted';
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
    if (el.select && el.tagName === 'INPUT' && !['date', 'time'].includes(el.type)) el.select();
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
    const S = SHEETS[sheet], saved = id ? S.list().find((x) => x.id === id) : {};
    if (!saved) return;
    const row = Object.assign({}, saved, preset);
    current = { sheet, id: id || null };
    $('#dlg-title').textContent = id ? (sheet === 'deals' ? row.name : 'Edit post') : (sheet === 'deals' ? 'Add deal' : 'Add post');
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
    if (current.sheet === 'posts' && out.status === 'posted' && !out.date) out.date = C.todayPacific();
    if (current.sheet === 'posts' && out.status !== 'posted') { out.date = ''; if (!out.due) errs.push('Pick a due date.'); }
    if (current.sheet === 'posts' && !out.dealId) errs.push('Pick a deal.');
    if (errs.length) { const ul = $('#form-errors'); ul.innerHTML = errs.map((x) => `<li>${esc(x)}</li>`).join(''); ul.hidden = false; ul.scrollIntoView({ block: 'nearest' }); return; }
    if (current.sheet === 'posts') { // new numbers are dated today unless he set the date himself
      const was = (current.id && data.posts.find((x) => x.id === current.id)) || {};
      if (D.METRICS.some((k) => typeof out[k] === 'number' && out[k] !== was[k]) && out.checked === (was.checked || '')) out.checked = C.todayPacific();
    }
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
  $('#add-post').addEventListener('click', () => { const s = data.deals.filter((d) => d.stage === 'signed'); openForm('posts', null, { status: 'planned', due: C.todayPacific(), counts: true, dealId: s.length === 1 ? s[0].id : '' }); });

  // ── Schedule ────────────────────────────────────────────────────────────
  function renderSchedule() {
    const g = D.schedule(data.posts, C.todayPacific(), clock()), nm = names();
    const card = (p) => `<div class="due"><span class="when">${p.due ? esc(fd(p.due)) : 'No date'}${p.dueTime ? `<br>${esc(ft(p.dueTime))}` : ''}</span>
      <span class="what"><strong>${esc(nm[p.dealId] || 'Deleted deal')}</strong> · ${esc([p.format || 'Post', p.platform].filter(Boolean).join(' on '))}${D.postStatus(p) === 'ready' ? ' <span class="stage talks">Ready to post</span>' : ''}${p.notes ? `<br><span class="muted">${esc(p.notes)}</span>` : ''}</span>
      <span class="actions"><button type="button" class="small" data-edit-post="${esc(p.id)}">Edit</button><button type="button" class="small primary" data-posted="${esc(p.id)}">Mark posted</button></span></div>`;
    const part = (title, list, cls) => (list.length ? `<h3 class="due-h ${cls || ''}">${title} (${list.length})</h3>${list.map(card).join('')}` : '');
    $('#schedule').innerHTML = part('Late', g.late, 'late') + part('Today', g.today) + part('Next 7 days', g.week) + part('Later', g.later) + part('No due date', g.undated)
      || '<div class="empty">Nothing scheduled. Use “Plan posts” to spread a deal’s posts over the month.</div>';
    const b = $('#late-badge'); b.hidden = !g.late.length; b.textContent = g.late.length; b.setAttribute('aria-label', g.late.length + ' late');
  }
  $('#schedule').addEventListener('click', (e) => {
    const p = e.target.closest('[data-posted]'), ed = e.target.closest('[data-edit-post]');
    if (ed) openForm('posts', ed.dataset.editPost);
    if (p) { openForm('posts', p.dataset.posted, { status: 'posted', date: C.todayPacific() }); const l = $('#fields [name=link]'); if (l) { l.scrollIntoView({ block: 'center' }); l.focus(); } }
  });
  // ── Results ─────────────────────────────────────────────────────────────
  const NUMS = [['views', 'Views'], ['reach', 'Reach'], ['likes', 'Likes'], ['comments', 'Replies'], ['shares', 'Reposts'], ['taps', 'Link taps']];
  let resDeal = '', resRange = 'this-month';
  function resPeriod() {
    const today = C.todayPacific();
    if (resRange === '90') return { from: C.addDays(today, -89), to: today, text: 'last 90 days' };
    const r = C.rangeFor(resRange, today);
    return { from: r.from, to: resRange === 'all' ? '2999-12-31' : r.to, text: resRange === 'all' ? 'all posts so far' : new Date(r.from + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  }
  function resData() { const p = resPeriod(); return { p, deal: data.deals.find((d) => d.id === resDeal), r: D.results(data.posts, resDeal, p.from, p.to) }; }
  function renderResults() {
    const box = $('#results');
    if (box.contains(document.activeElement) && document.activeElement.matches('input')) return; // he is typing numbers
    const withPosts = new Set(data.posts.filter(D.isPosted).map((p) => p.dealId)), list = data.deals.filter((d) => d.stage === 'signed' || withPosts.has(d.id)).sort((a, b) => rank(a) - rank(b));
    if (!list.some((d) => d.id === resDeal)) resDeal = list.length ? list[0].id : '';
    $('#res-deal').innerHTML = list.map((d) => `<option value="${esc(d.id)}"${d.id === resDeal ? ' selected' : ''}>${esc(d.name)}</option>`).join('');
    const { p, deal, r } = resData(), num = (v) => (v === null || v === undefined ? '–' : v.toLocaleString('en-US'));
    if (!deal) { box.innerHTML = '<div class="empty">Results show up here once a signed deal has posts marked as posted.</div>'; return; }
    const kpi = (l, v, sub) => `<div class="kpi"><div class="lbl">${l}</div><div class="val num">${v}</div><div class="sub">${sub}</div></div>`;
    box.innerHTML = `<div class="kpis">${kpi('Posts', r.list.length, esc(p.text))}${kpi('Views', num(r.totals.views), r.missing.length ? `<span class="xa-bad">${r.missing.length} without numbers</span>` : 'all posts counted')}${kpi('Likes', num(r.totals.likes), `${num(r.totals.shares)} reposts, ${num(r.totals.comments)} replies`)}${kpi('Link taps', num(r.totals.taps), r.noLink.length ? `<span class="xa-bad">${r.noLink.length} without a link</span>` : 'every post has its link')}</div>
      <div class="sheetbar" style="margin-top:14px"><button type="button" class="primary" id="make-recap"${r.list.length ? '' : ' disabled'}>Write sponsor update</button><span class="muted">Open each post, copy its numbers in, then write the update. 12.4K works too.</span></div>
      ${r.list.map((x) => `<div class="res" data-id="${esc(x.id)}"><div class="res-top"><span class="what"><strong>${esc(fd(x.date))}</strong> · ${esc([x.format || 'Post', x.platform].filter(Boolean).join(' on '))}${x.notes ? `<br><span class="muted">${esc(x.notes)}</span>` : ''}</span>
        <span class="muted">${x.checked ? 'Numbers as of ' + esc(fd(x.checked)) : 'No numbers yet'}</span>${x.link ? `<a class="btn" href="${esc(x.link)}" target="_blank" rel="noopener noreferrer">Open post ↗</a>` : ''}<button type="button" class="small" data-edit-post="${esc(x.id)}">${x.link ? 'Edit' : 'Add link'}</button></div>
        <div class="nums">${NUMS.map(([k, l]) => `<label>${l}<input inputmode="decimal" autocomplete="off" data-num="${k}" value="${typeof x[k] === 'number' ? x[k].toLocaleString('en-US') : ''}"></label>`).join('')}</div></div>`).join('') || '<div class="empty">No posts marked as posted in these dates.</div>'}`;
  }
  $('#res-deal').addEventListener('change', (e) => { resDeal = e.target.value; renderResults(); });
  $('#res-range').addEventListener('change', (e) => { resRange = e.target.value; renderResults(); });
  $('#results').addEventListener('change', (e) => {
    const i = e.target.closest('[data-num]');
    if (!i) return;
    const v = D.parseCell({ type: 'count' }, i.value, C);
    i.setCustomValidity(v === undefined ? 'Enter a number, like 1,200 or 12.4K' : '');
    if (v === undefined) { i.reportValidity(); return; }
    set('posts', i.closest('.res').dataset.id, i.dataset.num, v);
  });
  $('#results').addEventListener('focusout', () => setTimeout(() => { const box = $('#results'); if (!box.contains(document.activeElement) && !$('input:invalid', box) && !$('dialog[open]')) render(); }, 0));
  $('#results').addEventListener('click', (e) => {
    const ed = e.target.closest('[data-edit-post]');
    if (ed) { openForm('posts', ed.dataset.editPost); if (ed.textContent === 'Add link') $('#fields [name=link]').focus(); }
    if (e.target.closest('#make-recap')) {
      const { p, deal, r } = resData();
      $('#recap-text').value = D.recap(deal, r, p.text, fd);
      $('#recap-note').textContent = r.missing.length ? `${r.missing.length} post${r.missing.length === 1 ? ' has' : 's have'} no view count yet. Edit anything below before you send it.` : 'Edit anything below before you send it. Nothing is sent from here.';
      $('#recap-state').textContent = ''; $('#dlg-recap').showModal();
    }
  });
  $('#recap-copy').addEventListener('click', async () => {
    const t = $('#recap-text');
    try { await navigator.clipboard.writeText(t.value); $('#recap-state').textContent = 'Copied'; }
    catch (e) { t.focus(); t.select(); $('#recap-state').textContent = document.execCommand('copy') ? 'Copied' : 'Text selected. Copy it now.'; }
  });

  const pf = $('#plan-form');
  function planState() {
    const deal = data.deals.find((d) => d.id === pf.deal.value), raw = pf.n.value.trim(), n = /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
    return { deal, n, dates: deal ? D.planDates(pf.month.value, n, C.todayPacific(), deal) : [] };
  }
  function planPreview() {
    const s = planState();
    $('#plan-preview').textContent = s.dates.length ? 'Due ' + s.dates.map(fd).join(', ') + '. You can move any of them after.' : s.n ? 'The contract dates leave no days in that month.' : 'Enter how many posts to plan.';
  }
  function planCount() { // what is still owed and not on the schedule
    const deal = data.deals.find((d) => d.id === pf.deal.value), m = pf.month.value;
    const have = data.posts.filter((p) => deal && p.dealId === deal.id && p.counts && ((D.isPosted(p) ? p.date : p.due) || '').slice(0, 7) === m).length;
    pf.n.value = deal && deal.required ? Math.max(0, deal.required - have) || '' : '';
    planPreview();
  }
  function openPlan(id) {
    const signed = data.deals.filter((d) => ['signed', 'talks', 'affiliate'].includes(d.stage)).sort((a, b) => rank(a) - rank(b)), mk = C.todayPacific().slice(0, 7), col = (k) => D.POST_COLUMNS.find((c) => c.id === k).options;
    pf.reset(); $('#plan-errors').hidden = true;
    pf.deal.innerHTML = signed.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
    if (id) pf.deal.value = id;
    pf.month.innerHTML = [0, 1, 2].map((i) => C.shiftMonth(mk, i)).map((m) => `<option value="${m}">${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}</option>`).join('');
    for (const k of ['platform', 'format']) pf[k].innerHTML = '<option value="">Decide later</option>' + col(k).map((o) => `<option>${esc(o)}</option>`).join('');
    planCount(); $('#dlg-plan').showModal();
  }
  $('#plan').addEventListener('click', () => openPlan());
  pf.deal.addEventListener('change', planCount); pf.month.addEventListener('change', planCount); pf.n.addEventListener('input', planPreview);
  pf.addEventListener('submit', (e) => {
    e.preventDefault();
    const s = planState();
    if (!s.dates.length) { const ul = $('#plan-errors'); ul.innerHTML = `<li>${s.deal ? 'Enter 1 to 99 posts, in a month the contract covers.' : 'Add a deal first.'}</li>`; ul.hidden = false; return; }
    const at = now();
    for (const due of s.dates) data.posts.push({ id: uid(), dealId: s.deal.id, status: 'planned', due, dueTime: pf.time.value, date: '', platform: pf.platform.value, format: pf.format.value, counts: true, link: '', notes: '', createdAt: at, updatedAt: at });
    save(); $('#dlg-plan').close(); render();
  });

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
      <td><strong>${esc(r.deal.name)}</strong></td><td>${r.need === null ? '<span class="muted">No number agreed yet</span>' : r.need === 0 ? 'No minimum' : `${r.done} of ${r.need}${r.left ? ` · ${r.left} left in ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}` : ' · done'}${r.left ? `<br><span class="${r.unplanned ? 'xa-bad' : 'muted'}">${r.unplanned ? `${r.unplanned} not scheduled yet` : 'all scheduled'}</span>` : ''}<span class="meter"><i style="width:${Math.min(100, (r.done / r.need) * 100)}%"></i></span>`}</td>
      <td class="r num">${r.extra}</td><td class="r num">${r.views.toLocaleString('en-US')}</td><td class="r num">${C.formatMoney(r.paid)}${r.deal.monthly ? `<br><span class="muted">of ${C.formatMoney(r.deal.monthly)}</span>` : ''}</td>
      <td class="${r.overdue ? 'xa-bad' : ''}">${r.deal.nextPayment ? esc(fd(r.deal.nextPayment)) + (r.overdue ? ' (past)' : '') : '<span class="muted">No date</span>'}</td><td class="r">${r.unplanned ? `<button type="button" class="small" data-plan="${esc(r.deal.id)}">Plan posts</button> ` : ''}<button type="button" class="small" data-pay="${esc(r.deal.id)}">Log payment</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No signed deals yet. Set a deal’s stage to Signed and it shows up here.</div>';
  }
  $('#month').addEventListener('click', (e) => { const b = e.target.closest('[data-pay]'); if (b) openPay(b.dataset.pay); const pl = e.target.closest('[data-plan]'); if (pl) openPlan(pl.dataset.plan); });

  function render() {
    renderTop(); renderSchedule(); renderResults();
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
  setInterval(() => { if (!editing && !$('dialog[open]')) renderSchedule(); }, 60000);
  render();
})();
