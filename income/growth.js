// OC Scanner IntelHQ — Growth view on the Income & Analytics page. Math in growth-core.js.
(function () {
  'use strict';
  const C = window.IncomeCore, G = window.GrowthCore;
  const KEY = 'ocs-growth-v1', PREF = 'ocs-growth-view';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const n0 = (v) => (v === null || v === undefined ? '–' : Math.round(v).toLocaleString('en-US'));
  const short = (v) => (v === null ? '–' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e4 ? Math.round(v / 1e3) + 'K' : n0(v));
  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
  const load = () => Object.assign({ version: 1, months: {} }, read(KEY, {}));
  let data = load();
  const thisYear = +C.todayPacific().slice(0, 4);
  let view = { platform: read(PREF, {}).platform || 'x', year: thisYear };
  if (!G.PLATFORMS.some((p) => p.id === view.platform)) view.platform = 'x';

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); if (window.HQSync) window.HQSync.queue(); }
    catch (e) { const el = $('#storage-error'); el.textContent = 'Couldn’t save on this device: ' + e.message; el.hidden = false; }
  }

  function chart(rows, p) {
    const W = Math.max(320, Math.min(1200, ($('#growth-body').clientWidth || 720) - 30)), H = 220, top = 24, bottom = 26;
    const maxV = Math.max(1, ...rows.map((r) => r.views || 0)), fs = rows.map((r) => r.followers).filter((v) => v !== null);
    const lo = fs.length ? Math.min(...fs) : 0, hi = fs.length ? Math.max(...fs) : 1, span = hi - lo || 1;
    const gap = W < 500 ? 5 : 10, bw = (W - gap * 11) / 12, base = H - bottom;
    const mid = (i) => i * (bw + gap) + bw / 2, fy = (v) => top + (1 - (v - lo) / span) * (base - top) * 0.55;
    const bars = rows.map((r, i) => {
      const h = Math.round(((r.views || 0) / maxV) * (base - top));
      return `<g><title>${MON[i]}: ${n0(r.views)} ${p.id === 'web' ? 'visits' : 'views'}, ${n0(r.followers)} followers</title><rect class="bar" opacity=".45" x="${(i * (bw + gap)).toFixed(1)}" y="${base - h}" width="${bw.toFixed(1)}" height="${h}" rx="3"></rect>
        <text x="${mid(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${W < 500 ? MON[i][0] : MON[i]}</text>${r.views && bw > 34 ? `<text class="val" x="${mid(i).toFixed(1)}" y="${base - h - 5}" text-anchor="middle">${short(r.views)}</text>` : ''}</g>`;
    }).join('');
    const pts = rows.map((r, i) => (r.followers === null ? null : [mid(i).toFixed(1), fy(r.followers).toFixed(1)])).filter(Boolean);
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(p.label)} by month">${bars}${pts.length > 1 ? `<polyline class="gr-line" points="${pts.map((x) => x.join(',')).join(' ')}"></polyline>` : ''}${pts.map((x) => `<circle class="gr-dot" cx="${x[0]}" cy="${x[1]}" r="4"></circle>`).join('')}</svg>`;
  }

  const day = (iso) => `${MON[+iso.slice(5, 7) - 1]} ${+iso.slice(8)}`;
  let addType = 'followers';
  function milestoneCard(y) {
    const m = G.milestones(data.months[G.MILESTONES], y), all = (data.months[G.MILESTONES] || {}).items || [];
    const del = (it, what) => `<button type="button" class="small gr-del" data-del="${all.indexOf(it)}" aria-label="Delete ${esc(what)}">✕</button>`;
    const none = (t) => `<p class="muted" style="margin:0">${t}</p>`;
    const list = (rows) => `<div class="gr-list"><table class="tbl"><tbody>${rows.join('')}</tbody></table></div>`;
    return `<div class="card" style="margin-top:12px"><h2>Goals and milestones · ${y}</h2><div class="gr-ms">
      <div><h3>Follower goals</h3>${m.goals.length ? list(m.goals.map((g) => `<tr><td class="num">${n0(g.n)}</td><td>${g.reached ? `<span class="up">Reached ${esc(day(g.reached))}${g.reached.slice(0, 4) === String(y) ? '' : ', ' + g.reached.slice(0, 4)}</span>` : `${n0(g.left)} to go from ${m.top ? n0(m.top.n) : '0'}`}</td><td class="r">${del(g.item, n0(g.n) + ' goal')}</td></tr>`)) : none('No goals for this year.')}</div>
      <div><h3>Follower marks</h3>${m.marks.length ? list(m.marks.map((x) => `<tr><td class="num">${n0(x.n)}</td><td>${esc(day(x.d))}${x.days === null ? '' : `<br><span class="muted">${x.days === 0 ? 'same day as' : x.days + ' day' + (x.days === 1 ? '' : 's') + ' after'} ${n0(x.n - x.step)}</span>`}</td><td class="r">${del(x.item, n0(x.n) + ' mark')}</td></tr>`)) : none('No marks in this year.')}</div>
      <div><h3>Firsts</h3>${m.firsts.length ? list(m.firsts.map((x) => `<tr><td>${esc(x.text)}</td><td class="num">${esc(day(x.d))}</td><td class="r">${del(x.item, x.text)}</td></tr>`)) : none('Nothing recorded in this year.')}</div></div>
      <form class="gr-add" id="gr-add" novalidate><label>Add<select name="t">${[['followers', 'Follower mark'], ['goal', `Goal for ${y}`], ['first', 'A first']].map(([v, l]) => `<option value="${v}"${v === addType ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>${addType === 'first' ? 'What happened' : 'Followers'}<input name="v" autocomplete="off" maxlength="80"${addType === 'first' ? ' placeholder="30th subscriber"' : ' inputmode="decimal" placeholder="93,000"'}></label>
        ${addType === 'goal' ? '' : `<label>Date<input type="date" name="d" value="${C.todayPacific()}"></label>`}<button type="submit">Add</button></form></div>`;
  }
  function saveMilestones(items) { data.months[G.MILESTONES] = { items, updatedAt: new Date().toISOString() }; save(); }

  function render() {
    const body = $('#growth-body');
    if (body.contains(document.activeElement) && document.activeElement.matches('input')) return; // don't pull the box out from under him; blur redraws
    const p = G.PLATFORMS.find((x) => x.id === view.platform), y = view.year;
    const entries = (read('ocs-income-v1', {}).entries || []).map(C.normalizeEntry);
    const rows = G.yearRows(data.months, y, p.id, entries, read('ocs-xanalytics-v1', {}).days || {});
    const t = G.yearTotals(rows, (data.months[`${y - 1}-12`] || {})[p.id + 'Followers']);
    const fl = p.followers || 'Followers';
    const kpi = (lbl, val, sub) => `<div class="kpi"><div class="lbl">${esc(lbl)}</div><div class="val num">${val}</div><div class="sub">${sub}</div></div>`;
    body.innerHTML = `<div class="ranges" style="margin-bottom:12px">
        ${G.PLATFORMS.map((x) => `<button type="button" class="chip" data-plat="${x.id}" aria-pressed="${x.id === p.id}">${esc(x.label)}</button>`).join('')}
        <span style="flex:1"></span><button type="button" class="small" data-year="-1" aria-label="Previous year">‹</button><strong class="num">${y}</strong><button type="button" class="small" data-year="1" aria-label="Next year"${y >= thisYear ? ' disabled' : ''}>›</button></div>
      <div class="kpis">${kpi(fl, n0(t.followers), t.gained === null ? 'add a month below' : `<span class="${t.gained >= 0 ? 'up' : 'down'}">${t.gained >= 0 ? '+' : '−'}${n0(Math.abs(t.gained))}</span> this year`)}
        ${kpi((p.id === 'web' ? 'Visits' : 'Views') + ' · ' + y, short(t.views), 'total of the months below')}
        ${kpi('All income · ' + y, C.formatMoney(t.allIncome), 'every source, after fees')}
        ${p.sources ? kpi('X pay per 1,000 views', t.perK === null ? '–' : '$' + t.perK.toFixed(3), t.perK === null ? 'needs views and X payouts' : `from ${t.pairedMonths} month${t.pairedMonths === 1 ? '' : 's'} with both`) : kpi('Best month', short(Math.max(0, ...rows.map((r) => r.views || 0))), p.id === 'web' ? 'visits' : 'views')}</div>
      <div class="card chart" style="margin-top:12px"><h2>${esc(p.label)} by month <span class="muted" style="font-size:.85rem;text-transform:none;letter-spacing:0">· bars are ${p.id === 'web' ? 'visits' : 'views'}, the line is ${esc(fl.toLowerCase())}</span></h2>${chart(rows, p)}</div>
      <div class="card" style="margin-top:12px"><h2>Monthly numbers</h2><p class="muted" style="margin:0 0 8px;font-size:.92rem">Type the count at the end of each month. It saves when you leave the box. Short forms like 12.4M work.${p.id === 'x' ? ' A greyed number of views comes from your X analytics import.' : ''}</p>
        <div class="scroll"><table class="tbl gr-tbl"><thead><tr><th>Month</th><th class="r">${esc(fl)}</th><th class="r">${esc(p.views)}</th><th class="r">Change</th><th class="r">${p.sources ? 'X income' : 'All income'}</th></tr></thead><tbody>${
          rows.map((r, i) => `<tr><td>${MON[i]}</td>
            <td><input inputmode="decimal" autocomplete="off" data-m="${r.month}" data-f="${p.id}Followers" value="${r.followers === null ? '' : n0(r.followers)}" aria-label="${MON[i]} ${esc(fl)}"></td>
            <td><input inputmode="decimal" autocomplete="off" data-m="${r.month}" data-f="${p.id}Views" value="${r.typed === null ? '' : n0(r.typed)}" placeholder="${r.imported === null ? '' : n0(r.imported)}" aria-label="${MON[i]} ${esc(p.views)}"></td>
            <td class="r num">${r.gained === null ? '<span class="muted">–</span>' : `<span class="${r.gained >= 0 ? 'up' : 'down'}">${r.gained >= 0 ? '+' : '−'}${n0(Math.abs(r.gained))}</span>`}</td>
            <td class="r num">${C.formatMoney(p.sources ? r.income : r.allIncome)}</td></tr>`).join('')}</tbody></table></div></div>${p.id === 'x' ? milestoneCard(y) : ''}`;
  }
  function setView(v) { view = Object.assign(view, v); try { localStorage.setItem(PREF, JSON.stringify({ platform: view.platform })); } catch (e) {} render(); }

  const body = $('#growth-body');
  body.addEventListener('click', (e) => {
    const p = e.target.closest('[data-plat]'), y = e.target.closest('[data-year]');
    if (p) setView({ platform: p.dataset.plat });
    if (y) setView({ year: view.year + Number(y.dataset.year) });
    const x = e.target.closest('[data-del]');
    if (!x) return;
    if (!x.dataset.armed) { x.dataset.armed = '1'; x.textContent = 'Delete?'; setTimeout(() => { delete x.dataset.armed; x.textContent = '✕'; }, 4000); return; }
    saveMilestones(data.months[G.MILESTONES].items.filter((_, i) => i !== +x.dataset.del));
    x.blur(); render();
  });
  body.addEventListener('submit', (e) => {
    const f = e.target.closest('#gr-add');
    if (!f) return;
    e.preventDefault();
    const t = f.t.value, v = f.v.value.trim(), d = f.d ? f.d.value : '', n = t === 'first' ? null : G.parseCount(v);
    const items = (data.months[G.MILESTONES] || {}).items || [];
    const same = items.some((x) => x.t === t && (t === 'first' ? x.text === v && x.d === d : x.n === n && (t !== 'goal' || x.y === view.year)));
    f.v.setCustomValidity(t === 'first' ? (v ? '' : 'Say what happened') : !n ? 'Enter a number, like 93,000' : same ? 'Already on the list' : '');
    if (!f.reportValidity()) return;
    if (f.d && !d) { f.d.focus(); return; }
    if (!same) saveMilestones(items.concat(t === 'first' ? { t, d, text: v } : t === 'goal' ? { t, n, y: view.year } : { t, n, d }));
    if (document.activeElement) document.activeElement.blur();
    render();
  });
  body.addEventListener('input', (e) => { if (e.target.name === 'v') e.target.setCustomValidity(''); });
  body.addEventListener('change', (e) => {
    if (e.target.matches('#gr-add select')) { addType = e.target.value; e.target.blur(); render(); return; }
    const i = e.target.closest('input[data-m]');
    if (!i) return;
    const v = G.parseCount(i.value);
    i.setCustomValidity(v === undefined ? 'Enter a number, like 77,334 or 12.4M' : '');
    if (v === undefined) { i.reportValidity(); return; }
    const rec = Object.assign({}, data.months[i.dataset.m], { updatedAt: new Date().toISOString() });
    if (v === null) delete rec[i.dataset.f]; else rec[i.dataset.f] = v;
    data.months[i.dataset.m] = rec;
    save();
  });
  // Redraw once he leaves the table, not between boxes, so Tab keeps working.
  body.addEventListener('focusout', () => setTimeout(() => { if (!body.contains(document.activeElement) && !$('input:invalid', body)) render(); }, 0));
  window.addEventListener('storage', (e) => { if (e.key === KEY) { data = load(); render(); } if (e.key === 'ocs-income-v1' || e.key === 'ocs-xanalytics-v1') render(); });
  window.addEventListener('ocs-income-changed', render);
  $$('.views [data-view="growth"]').forEach((b) => b.addEventListener('click', () => setTimeout(render, 0)));
  let rt = null;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (!$('#view-growth').hidden) render(); }, 150); });
  window.GrowthApp = {
    exportData: () => data,
    importData(d) {
      for (const [m, rec] of Object.entries((d && d.months) || {})) {
        if (!(/^\d{4}-\d{2}$/.test(m) || m === G.MILESTONES) || !rec || typeof rec !== 'object') continue;
        if (!data.months[m] || (rec.updatedAt || '') > (data.months[m].updatedAt || '')) data.months[m] = rec;
      }
      save(); render();
    },
  };
  render();
})();
