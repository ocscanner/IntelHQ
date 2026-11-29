/* ══════════════════════════════════════════════════════════════════════════
   Held: Protective Ops (Intel) — owner-only reading list.

   Items that Global Intelligence's protective-operations filter keeps out of every automated
   output (lists, map, brief, AI digest, Discovery Inbox, Briefing) are listed here so Christian
   can read them by hand. Deliberately plain:
     • a list of headlines with their source link and the rule that held them;
     • no map, no locations, no clustering into stories;
     • no buttons that send, copy, draft or post anything;
     • never fed to the Briefing, badges, Discovery or any AI.
   Reads hq's /gi/v1/held (hq.ocscanner.media only, behind Cloudflare Access).
══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const ON_HQ = location.hostname === 'hq.ocscanner.media' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const S = { started: false, hours: 72, data: null, timer: null };
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeHref = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.toString() : ''; } catch (e) { return ''; } };
  const panel = () => document.getElementById('panel-heldops');
  const visible = () => { const p = panel(); return !!(p && p.classList.contains('active')) && !document.hidden; };
  const pt = (iso) => iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PT' : '';
  function ago(iso) {
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    if (!isFinite(m)) return '';
    if (m < 60) return Math.max(m, 0) + 'm ago';
    const h = Math.floor(m / 60); return h < 24 ? h + 'h ago' : Math.floor(h / 24) + 'd ago';
  }

  function shell() {
    const p = panel();
    if (!p) return;
    if (!ON_HQ) {
      p.innerHTML = '<div class="sh"><h2>Held: Protective Ops</h2></div><div class="gi-note">Only available on <a href="https://hq.ocscanner.media/hq.html#heldops">hq.ocscanner.media</a>.</div>';
      return;
    }
    p.innerHTML = `
      <div class="gi-head">
        <div class="gi-title"><h2>🛡 Held: Protective Ops</h2><span class="gi-sub" id="ho-updated">Loading…</span></div>
        <div class="gi-actions">
          <select id="ho-hours" class="gi-btn" aria-label="Time window">
            <option value="24">Last 24 hours</option><option value="72" selected>Last 3 days</option><option value="168">Last 7 days</option>
          </select>
          <button type="button" class="gi-btn" id="ho-refresh" aria-label="Refresh">↻</button>
        </div>
      </div>
      <div class="ho-banner">Headlines the protective-operations filter keeps out of every automated output: Global Intelligence lists and map, briefs, the AI Intel Digest, the Discovery Inbox and the Briefing. They appear only here, for you to read. Nothing on this page is sent, copied, drafted or posted anywhere.</div>
      <div class="gi-list ho-list" id="ho-list" aria-live="polite"></div>
      <div class="gi-foot">Rules: Secret Service/USSS, protectees, protective operations, motorcades, presidential airlift and Special Air Mission callsigns, VIP movement, presidential travel, POTUS/VPOTUS/FLOTUS, NSSE. Locations are not stored for display here.</div>`;
    document.getElementById('ho-hours').addEventListener('change', (e) => { S.hours = +e.target.value; load(); });
    document.getElementById('ho-refresh').addEventListener('click', () => load());
  }

  function render() {
    const el = document.getElementById('ho-list');
    if (!el) return;
    const items = (S.data && S.data.items) || [];
    if (!items.length) { el.innerHTML = '<div class="gi-empty">Nothing held in this window.</div>'; return; }
    el.innerHTML = items.map((i) => {
      const href = safeHref(i.url);
      return `<article class="gi-card ho-card">
        <div class="gi-card-top"><span class="ho-rule">${esc(i.rule)}</span><span class="gi-meta">${esc(i.official ? 'Official source' : 'Headline')}</span></div>
        <h4 class="ho-title">${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}</a>` : esc(i.title)}</h4>
        ${i.summary ? `<p class="gi-sum">${esc(i.summary)}</p>` : ''}
        <div class="gi-meta">${esc(i.source || '')} · ${esc(ago(i.at))} · ${esc(pt(i.at))}</div>
      </article>`;
    }).join('');
  }

  async function load() {
    const upd = document.getElementById('ho-updated');
    try {
      const r = await fetch('/gi/v1/held?hours=' + S.hours, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (r.redirected || r.status === 401) throw new Error('sign-in needed');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      S.data = await r.json();
      if (upd) upd.textContent = `${S.data.count} held · checked ${pt(new Date().toISOString())}`;
      render();
      if (typeof markHealth === 'function') markHealth('Held: Protective Ops', true); // eslint-disable-line no-undef
    } catch (e) {
      if (upd) upd.textContent = 'Could not load: ' + e.message;
      if (typeof markHealth === 'function') markHealth('Held: Protective Ops', false, e.message); // eslint-disable-line no-undef
    }
  }

  // hq.js calls this from activateTab('heldops'). Loads only while the page is open.
  window.initHeldOps = function () {
    if (!S.started) {
      S.started = true;
      shell();
      if (!ON_HQ) return;
      S.timer = setInterval(() => { if (visible()) load(); }, 5 * 60e3);
    }
    if (ON_HQ) load();
  };
})();
