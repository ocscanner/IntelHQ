/* ══════════════════════════════════════════════════════════════════════════
   Global Intelligence (Live Ops) — reads ocs-global-intel through hq's /gi/* route.

   • Five presets: Southern California, United States, Middle East, Indo-Pacific, Space & Aerospace.
   • Map + list of clustered items with verification chips (Official / Corroborated / Unverified).
   • Caltrans cameras (SoCal), region dossier, template brief with "Copy for Claude".
   • Sends items to the Newsroom Discovery Inbox (never publishes anything).
   • Reports each feed to the Status tab through markHealth().
   • Hands the top items to the Briefing (window.ocsFeed('global', …)).

   Only works on hq.ocscanner.media (behind Cloudflare Access). Elsewhere it says so.
══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const API = '/gi/v1';
  const ON_HQ = location.hostname === 'hq.ocscanner.media' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const POLL_MS = 2 * 60e3;       // while the page is open
  const TOP_MS = 5 * 60e3;        // Briefing + Discovery, always
  const KINDS = [
    ['all', 'All'], ['quake', 'Quakes'], ['alert', 'Alerts'], ['fire', 'Fires'], ['hazard', 'Hazards'], ['news', 'News'], ['space', 'Space'],
  ];
  const KIND_LABEL = { quake: 'Earthquake', alert: 'NWS alert', fire: 'Wildfire', hazard: 'Hazard', news: 'News', space: 'Space weather', event: 'Event' };
  const KIND_COLOR = { quake: '#ff9f1c', alert: '#ff3b30', fire: '#ff4d2e', hazard: '#b388ff', news: '#00b4ff', space: '#00ff9d', event: '#7a9aaa' };
  const VER = {
    official: ['Official', 'Official source (USGS, NWS, GDACS, NASA, NIFC or NOAA)'],
    corroborated: ['Corroborated', 'Carried by 2 or more different outlets'],
    unverified: ['Unverified', 'One outlet or a machine-collected signal: check before use'],
    verified: ['Verified', 'Checked by you'],
  };

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  };
  const S = {
    started: false, preset: store.get('ocs-gi-preset', 'socal'), kind: 'all', presets: null, data: null, health: null,
    map: null, itemLayer: null, camLayer: null, camsOn: store.get('ocs-gi-cams', false), camTimer: null,
    markers: new Map(), selected: null, pollTimer: null, loading: false, sent: new Set(store.get('ocs-gi-sent', [])),
    verified: new Set(store.get('ocs-gi-verified', [])), brief: null,
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeHref = (u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.toString() : ''; } catch (e) { return ''; } };
  const panel = () => document.getElementById('panel-global');
  const visible = () => { const p = panel(); return !!(p && p.classList.contains('active')) && !document.hidden; };
  function ago(iso) {
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    if (!isFinite(m)) return '';
    if (m < 1) return 'just now'; if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60); if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }
  function pt(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PT';
  }
  async function api(path) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(API + path, { signal: ctl.signal, headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (r.redirected || r.status === 401 || r.status === 403) throw new Error(r.status === 403 ? 'not available here' : 'sign-in needed');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'timed out' : e.message);
    } finally { clearTimeout(t); }
  }
  function verOf(c) { return S.verified.has(c.id) ? 'verified' : c.verification; }

  // ── Layout ────────────────────────────────────────────────────────────────
  function shell() {
    const p = panel();
    if (!p) return;
    if (!ON_HQ) {
      p.innerHTML = `<div class="sh"><h2>🌐 Global Intelligence</h2></div>
        <div class="gi-note">Global Intelligence runs on <a href="https://hq.ocscanner.media/hq.html#global">hq.ocscanner.media</a> (owner sign-in). This copy of IntelHQ can't reach it.</div>`;
      return;
    }
    p.innerHTML = `
      <div class="gi-head">
        <div class="gi-title"><h2>🌐 Global Intelligence</h2><span class="gi-sub" id="gi-updated">Loading…</span></div>
        <div class="gi-actions">
          <button type="button" class="gi-btn" data-gi="health" id="gi-health" title="Feed health (also on the Status tab)">Feeds …</button>
          <button type="button" class="gi-btn" data-gi="brief">Brief</button>
          <button type="button" class="gi-btn" data-gi="refresh" aria-label="Refresh">↻</button>
        </div>
      </div>
      <div class="gi-presets" role="tablist" id="gi-presets"></div>
      <div class="gi-kinds" id="gi-kinds"></div>
      <div class="gi-body">
        <div class="gi-mapwrap">
          <div id="gi-map" class="gi-map" aria-label="Map of current items"></div>
          <label class="gi-cams" id="gi-cams-wrap" hidden><input type="checkbox" id="gi-cams"> Caltrans cameras</label>
          <div class="gi-mapnote" id="gi-mapnote"></div>
        </div>
        <div class="gi-list" id="gi-list" aria-live="polite"></div>
      </div>
      <div class="gi-foot">Sources: USGS, NWS, GDACS (EC JRC), NASA EONET, NIFC, NOAA SWPC, GDELT and publisher RSS (headlines and links), Caltrans, Wikipedia (CC BY-SA). Nothing here is published automatically: items go to the Discovery Inbox as Unverified until you check them. Protective-operations items are held out of this page and listed only under Intel → Held: Protective Ops.</div>
      <div class="gi-drawer" id="gi-drawer" hidden>
        <div class="gi-drawer-card" role="dialog" aria-modal="true" aria-labelledby="gi-drawer-title">
          <div class="gi-drawer-head"><h3 id="gi-drawer-title"></h3><button type="button" class="gi-btn" data-gi="close" aria-label="Close">✕</button></div>
          <div class="gi-drawer-body" id="gi-drawer-body"></div>
        </div>
      </div>`;
    $('#gi-cams').checked = S.camsOn;
  }

  function renderPresets() {
    const el = $('#gi-presets');
    if (!el || !S.presets) return;
    el.innerHTML = S.presets.map((p) => `<button type="button" role="tab" class="gi-preset${p.id === S.preset ? ' on' : ''}" aria-selected="${p.id === S.preset}" data-gi="preset" data-id="${esc(p.id)}">${esc(p.short)}</button>`).join('');
    const cw = $('#gi-cams-wrap');
    const pr = S.presets.find((p) => p.id === S.preset);
    if (cw) cw.hidden = !(pr && pr.cameras);
  }

  function renderKinds() {
    const el = $('#gi-kinds');
    if (!el) return;
    const by = (S.data && S.data.counts && S.data.counts.byKind) || {};
    const total = (S.data && S.data.counts && S.data.counts.total) || 0;
    el.innerHTML = KINDS.filter(([k]) => k === 'all' || by[k]).map(([k, label]) => {
      const n = k === 'all' ? total : by[k];
      return `<button type="button" class="gi-kind${S.kind === k ? ' on' : ''}" data-gi="kind" data-k="${k}">${esc(label)} <span>${n || 0}</span></button>`;
    }).join('');
  }

  function clusters() {
    const list = (S.data && S.data.clusters) || [];
    return S.kind === 'all' ? list : list.filter((c) => c.kind === S.kind);
  }

  function card(c) {
    const v = verOf(c);
    const [vLabel, vTitle] = VER[v] || VER.unverified;
    const src = c.sources.slice(0, 3).join(', ') + (c.sources.length > 3 ? ' +' + (c.sources.length - 3) : '');
    const when = c.kind === 'alert' && c.ends ? 'until ' + pt(c.ends) : ago(c.lastAt) + ' · ' + pt(c.lastAt);
    const href = safeHref(c.url);
    const sent = S.sent.has(c.id);
    return `<article class="gi-card sev${c.severity}${S.selected === c.id ? ' sel' : ''}" data-id="${esc(c.id)}">
      <div class="gi-card-top"><span class="gi-ver ${v}" title="${esc(vTitle)}">${esc(vLabel)}</span><span class="gi-kindtag" style="--k:${KIND_COLOR[c.kind] || '#7a9aaa'}">${esc(KIND_LABEL[c.kind] || c.kind)}</span><span class="gi-score" title="Priority score">${c.score}</span></div>
      <h4 data-gi="select" data-id="${esc(c.id)}">${esc(c.title)}</h4>
      ${c.summary ? `<p class="gi-sum">${esc(c.summary)}</p>` : ''}
      <div class="gi-meta">${esc(src)} · ${esc(when)}${c.itemCount > 1 ? ' · ' + c.itemCount + ' reports' : ''}</div>
      <div class="gi-card-actions">
        <button type="button" class="gi-btn${sent ? ' done' : ''}" data-gi="discovery" data-id="${esc(c.id)}">${sent ? 'In Discovery ✓' : 'Send to Discovery'}</button>
        ${c.lat !== null && c.lat !== undefined ? `<button type="button" class="gi-btn" data-gi="dossier" data-id="${esc(c.id)}">Dossier</button>` : ''}
        <button type="button" class="gi-btn" data-gi="verify" data-id="${esc(c.id)}" title="Mark as checked by you (this device only)">${v === 'verified' ? 'Unmark' : 'Mark verified'}</button>
        ${href ? `<a class="gi-btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ''}
      </div>
    </article>`;
  }

  function renderList() {
    const el = $('#gi-list');
    if (!el) return;
    if (!S.data) { el.innerHTML = '<div class="gi-empty">Loading…</div>'; return; }
    const list = clusters();
    if (!list.length) {
      el.innerHTML = `<div class="gi-empty">${esc(S.data.note || (S.data.builtAt ? 'Nothing in this view right now.' : 'No data yet.'))}</div>`;
      return;
    }
    el.innerHTML = list.slice(0, 120).map(card).join('');
  }

  // ── Map ───────────────────────────────────────────────────────────────────
  function ensureMap() {
    if (S.map || typeof L === 'undefined' || !$('#gi-map')) return;
    const light = document.documentElement.getAttribute('data-theme') === 'light';
    const base = light ? 'Light_Gray' : 'Dark_Gray';
    S.map = L.map('gi-map', { worldCopyJump: true, zoomControl: true, attributionControl: true });
    L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_${base}_Base/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16, attribution: 'Map: Esri' }).addTo(S.map);
    L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_${base}_Reference/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16 }).addTo(S.map);
    S.itemLayer = L.layerGroup().addTo(S.map);
    S.camLayer = L.layerGroup().addTo(S.map);
    S.map.on('moveend', () => { if (S.camsOn) scheduleCams(); });
    fitPreset();
  }
  function fitPreset() {
    if (!S.map || !S.presets) return;
    const p = S.presets.find((x) => x.id === S.preset);
    if (p) S.map.setView(p.center, p.zoom);
  }
  function renderMarkers() {
    if (!S.map) return;
    S.itemLayer.clearLayers();
    S.markers.clear();
    for (const c of clusters()) {
      if (c.lat === null || c.lat === undefined) continue;
      const m = L.circleMarker([c.lat, c.lon], {
        radius: 5 + c.severity * 2.5, color: KIND_COLOR[c.kind] || '#7a9aaa', weight: verOf(c) === 'unverified' ? 1 : 2,
        fillOpacity: 0.35, dashArray: verOf(c) === 'unverified' ? '3 3' : null,
      });
      m.bindTooltip(esc(c.title), { direction: 'top' });
      m.on('click', () => select(c.id, true));
      m.addTo(S.itemLayer);
      S.markers.set(c.id, m);
    }
    const n = clusters().filter((c) => c.lat === null || c.lat === undefined).length;
    const note = $('#gi-mapnote');
    if (note) note.textContent = n ? `${n} item${n === 1 ? '' : 's'} with no map location (headlines and zone alerts) are in the list only.` : '';
  }
  function select(id, fromMap) {
    S.selected = id;
    document.querySelectorAll('#gi-list .gi-card').forEach((el) => el.classList.toggle('sel', el.dataset.id === id));
    if (fromMap) {
      const el = document.querySelector(`#gi-list .gi-card[data-id="${CSS.escape(id)}"]`);
      if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else {
      const m = S.markers.get(id);
      if (m && S.map) { S.map.setView(m.getLatLng(), Math.max(S.map.getZoom(), 7)); m.openTooltip(); }
    }
  }

  // Caltrans cameras
  function scheduleCams() { clearTimeout(S.camTimer); S.camTimer = setTimeout(loadCams, 600); }
  async function loadCams() {
    if (!S.map || !S.camsOn) { if (S.camLayer) S.camLayer.clearLayers(); return; }
    const b = S.map.getBounds();
    const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x) => x.toFixed(3)).join(',');
    try {
      const j = await api('/cameras?bbox=' + bbox);
      S.camLayer.clearLayers();
      const note = $('#gi-mapnote');
      if (j.note && note) note.textContent = j.note;
      for (const cam of j.cameras || []) {
        const img = safeHref(cam.image), stream = safeHref(cam.stream || '');
        const mk = L.circleMarker([cam.lat, cam.lon], { radius: 4, color: '#eef4f8', weight: 1, fillColor: '#00b4ff', fillOpacity: 0.9 });
        mk.bindPopup(() => `<div class="gi-cam"><strong>${esc(cam.name)}</strong><div>${esc([cam.route, cam.dir, cam.place].filter(Boolean).join(' · '))}</div>
          ${img ? `<img src="${esc(img + (img.includes('?') ? '&' : '?') + 't=' + Date.now())}" alt="Caltrans camera: ${esc(cam.name)}" loading="lazy" width="320">` : ''}
          <div class="gi-cam-links">${stream ? `<a href="${esc(stream)}" target="_blank" rel="noopener noreferrer">Live stream ↗</a> · ` : ''}Caltrans</div></div>`, { maxWidth: 340 });
        mk.addTo(S.camLayer);
      }
      if (typeof markHealth === 'function') markHealth('Global Intelligence: Caltrans cameras', true); // eslint-disable-line no-undef
    } catch (e) {
      if (typeof markHealth === 'function') markHealth('Global Intelligence: Caltrans cameras', false, e.message); // eslint-disable-line no-undef
    }
  }

  // ── Data ──────────────────────────────────────────────────────────────────
  async function load(force) {
    if (S.loading && !force) return;
    S.loading = true;
    const upd = $('#gi-updated');
    try {
      if (!S.presets) { S.presets = (await api('/presets')).presets; if (!S.presets.some((p) => p.id === S.preset)) S.preset = 'socal'; renderPresets(); fitPreset(); }
      const [data, health] = await Promise.all([api('/items?preset=' + encodeURIComponent(S.preset)), api('/health').catch(() => null)]);
      S.data = data;
      if (health) { S.health = health; reportHealth(health); }
      if (S.kind !== 'all' && !(data.counts && data.counts.byKind && data.counts.byKind[S.kind])) S.kind = 'all';
      if (upd) upd.textContent = data.builtAt ? 'Updated ' + ago(data.builtAt) + ' · ' + pt(data.builtAt) : 'Waiting for the first collection';
      renderKinds(); renderList(); renderMarkers();
      autoDiscovery(data.clusters || [], S.preset);
    } catch (e) {
      if (upd) upd.textContent = 'Could not load: ' + e.message;
      if (!S.data) { const l = $('#gi-list'); if (l) l.innerHTML = `<div class="gi-empty">Global Intelligence is unavailable (${esc(e.message)}).</div>`; }
      if (typeof markHealth === 'function') markHealth('Global Intelligence', false, e.message); // eslint-disable-line no-undef
    } finally { S.loading = false; }
  }

  function reportHealth(h) {
    const feeds = h.feeds || [];
    const ok = feeds.filter((f) => f.ok).length;
    const limited = feeds.filter((f) => !f.ok && f.limited).length;
    const btn = $('#gi-health');
    if (btn) { btn.textContent = `Feeds ${ok}/${feeds.length}` + (limited ? ` · ${limited} limited` : ''); btn.classList.toggle('warn', ok + limited < feeds.length); }
    if (typeof markHealth !== 'function') return;
    // One Status row for the whole service, so a bad hour can't flood the Briefing timeline.
    // Per-feed detail is in this page's Feeds panel.
    // Sources that answered 429 (rate-limiting Cloudflare's shared addresses) are retried with backoff
    // and shown in the Feeds panel; they don't count as failures here.
    const bad = feeds.filter((f) => !f.ok && !f.limited);
    markHealth('Global Intelligence', true); // eslint-disable-line no-undef
    markHealth('Global Intelligence feeds', !bad.length, (bad.length ? `${bad.length} of ${feeds.length} failing: ` : '') + bad.map((f) => f.label + (f.lastError ? ': ' + f.lastError : '')).join('; ')); // eslint-disable-line no-undef
  }

  // Significant, non-single-source items go to the Discovery Inbox on their own; anything else on request.
  function toCandidate(c, presetId) {
    const p = (S.presets || []).find((x) => x.id === presetId);
    return {
      title: c.title, url: c.url || '', source: c.sources.join(', ') || 'Global Intelligence', topic: 'Global',
      publishedAt: c.lastAt, region: p ? p.label : presetId, preset: presetId, verification: c.verification,
      sourceCount: c.sourceCount, kind: c.kind,
    };
  }
  function autoDiscovery(list, presetId) {
    if (typeof window.ingestNewsroomCandidates !== 'function') return;
    const pick = list.filter((c) => c.verification !== 'unverified' && c.severity >= 2 && !S.sent.has(c.id)).slice(0, 10);
    if (!pick.length) return;
    window.ingestNewsroomCandidates(pick.map((c) => toCandidate(c, presetId)));
    pick.forEach((c) => S.sent.add(c.id));
    store.set('ocs-gi-sent', [...S.sent].slice(-500));
  }

  const PRESET_NAMES = { socal: 'Southern California', us: 'United States', mideast: 'Middle East', indopac: 'Indo-Pacific', space: 'Space & Aerospace' };
  function regionLabel(ids) {
    const list = (ids || []).filter((id) => PRESET_NAMES[id]);
    // SoCal items are also tagged US; name the narrower one.
    const shown = list.includes('socal') ? list.filter((id) => id !== 'us') : list;
    return shown.map((id) => PRESET_NAMES[id]).join(', ');
  }

  // Top items for the Briefing (and Discovery), loaded on start and every 5 minutes on any tab.
  async function loadTop() {
    if (!ON_HQ) return;
    try {
      const j = await api('/top?n=10');
      if (typeof window.ocsFeed === 'function') window.ocsFeed('global', j.items || []);
      if (typeof window.ingestNewsroomCandidates === 'function') {
        const fresh = (j.items || []).filter((i) => !S.sent.has('top:' + i.title));
        if (fresh.length) {
          window.ingestNewsroomCandidates(fresh.map((i) => ({ title: i.title, url: i.url || '', source: (i.sources || []).join(', '), topic: 'Global', publishedAt: i.at, verification: i.verification, sourceCount: (i.sources || []).length, kind: i.kind, region: regionLabel(i.regions) })));
          fresh.forEach((i) => S.sent.add('top:' + i.title));
          store.set('ocs-gi-sent', [...S.sent].slice(-500));
        }
      }
    } catch (e) { /* the Status tab shows service health once the page is opened */ }
  }

  // ── Drawers: brief, dossier, feed health ──────────────────────────────────
  function openDrawer(title, html) {
    const d = $('#gi-drawer');
    if (!d) return;
    $('#gi-drawer-title').textContent = title;
    $('#gi-drawer-body').innerHTML = html;
    d.hidden = false;
    const close = d.querySelector('[data-gi="close"]');
    if (close) close.focus();
  }
  function closeDrawer() { const d = $('#gi-drawer'); if (d) d.hidden = true; }

  async function showBrief() {
    openDrawer('Global brief', '<div class="gi-empty">Building…</div>');
    try {
      S.brief = await api('/brief?preset=' + encodeURIComponent(S.preset));
      openDrawer('Global brief', `
        <p class="gi-hint">Built without AI from the items in this preset. Unverified items are labelled. Nothing is posted.</p>
        <pre class="gi-pre">${esc(S.brief.text)}</pre>
        <div class="gi-card-actions">
          <button type="button" class="gi-btn primary" data-gi="copy-brief">Copy brief</button>
          <button type="button" class="gi-btn" data-gi="copy-claude" title="Copies instructions plus the items, to paste into your Claude app">Copy for Claude</button>
          <button type="button" class="gi-btn" data-gi="to-digest">Open in Digest Builder</button>
        </div>`);
    } catch (e) { openDrawer('Global brief', `<div class="gi-empty">Could not build the brief (${esc(e.message)}).</div>`); }
  }

  async function showDossier(id) {
    const c = ((S.data && S.data.clusters) || []).find((x) => x.id === id);
    if (!c) return;
    openDrawer('Region dossier', '<div class="gi-empty">Loading…</div>');
    try {
      const d = await api(`/dossier?lat=${c.lat.toFixed(3)}&lon=${c.lon.toFixed(3)}`);
      const place = d.place && !d.place.error ? `<div class="gi-place"><h4>${esc(d.place.title)}</h4><div class="gi-meta">${esc(d.place.description || '')}${d.place.distanceKm !== undefined ? ' · ' + esc(d.place.distanceKm) + ' km from the item' : ''}</div><p>${esc(d.place.extract || '')}</p>${safeHref(d.place.url) ? `<a href="${esc(safeHref(d.place.url))}" target="_blank" rel="noopener noreferrer">Wikipedia ↗</a> <span class="gi-meta">(CC BY-SA 4.0)</span>` : ''}</div>`
        : `<div class="gi-empty">${esc((d.place && d.place.error) || 'No Wikipedia place nearby.')}</div>`;
      const near = (d.clusters || []).map((x) => `<li><span class="gi-ver ${esc(x.verification)}">${esc((VER[x.verification] || VER.unverified)[0])}</span> ${esc(x.title)} <span class="gi-meta">· ${esc(x.sources.slice(0, 2).join(', '))} · ${esc(ago(x.lastAt))}</span></li>`).join('');
      openDrawer('Region dossier', `<p class="gi-hint">Around: ${esc(c.title)}</p>${place}<h4 class="gi-h">Last 72 hours within 150 km</h4>${near ? `<ul class="gi-near">${near}</ul>` : '<div class="gi-empty">Nothing else nearby.</div>'}`);
    } catch (e) { openDrawer('Region dossier', `<div class="gi-empty">Could not load the dossier (${esc(e.message)}).</div>`); }
  }

  function showHealth() {
    const h = S.health;
    if (!h) { openDrawer('Feeds', '<div class="gi-empty">No health data yet.</div>'); return; }
    const rows = (h.feeds || []).map((f) => `<tr><td><span class="gi-dot ${f.ok ? 'ok' : f.limited ? 'lim' : 'bad'}"></span>${esc(f.label)}</td><td>${f.lastSuccess ? esc(ago(f.lastSuccess)) : 'never'}</td><td>${f.items ?? '–'}</td><td class="gi-meta">${esc(f.ok ? f.terms : f.limited ? 'Rate-limited by the source (429); retrying less often' : (f.lastError || 'stale'))}</td></tr>`).join('');
    openDrawer('Feeds', `<table class="gi-table"><thead><tr><th>Feed</th><th>Last update</th><th>Items</th><th>Terms / error</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="gi-hint">Protective-operations filter: ${esc(h.denylistPatterns)} rules. Items it held back in the latest runs: ${esc(h.blockedLastRun)}. They never appear here, in briefs, the digest or Discovery; read them on the <a href="#heldops" data-gi="open-held">Held: Protective Ops</a> page.</p>`);
  }

  async function copy(text, btn, label) {
    try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied ✓'; }
    catch (e) { btn.textContent = 'Copy failed'; }
    setTimeout(() => { btn.textContent = label; }, 1800);
  }

  // ── Events ────────────────────────────────────────────────────────────────
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-gi]');
    if (!b || !panel() || !panel().contains(b)) return;
    const act = b.dataset.gi, id = b.dataset.id;
    if (act === 'preset') { S.preset = b.dataset.id; store.set('ocs-gi-preset', S.preset); S.kind = 'all'; S.data = null; renderPresets(); renderList(); fitPreset(); if (S.camsOn) scheduleCams(); load(true); }
    else if (act === 'kind') { S.kind = b.dataset.k; renderKinds(); renderList(); renderMarkers(); }
    else if (act === 'refresh') load(true);
    else if (act === 'select') select(id, false);
    else if (act === 'brief') showBrief();
    else if (act === 'health') showHealth();
    else if (act === 'close') closeDrawer();
    else if (act === 'open-held') {
      ev.preventDefault();
      closeDrawer();
      if (typeof window.ocsGo === 'function') window.ocsGo('heldops');
      else if (typeof activateTab === 'function') activateTab('heldops'); // eslint-disable-line no-undef
    }
    else if (act === 'dossier') showDossier(id);
    else if (act === 'verify') {
      if (S.verified.has(id)) S.verified.delete(id); else S.verified.add(id);
      store.set('ocs-gi-verified', [...S.verified].slice(-500));
      renderList(); renderMarkers();
    } else if (act === 'discovery') {
      const c = ((S.data && S.data.clusters) || []).find((x) => x.id === id);
      if (!c || typeof window.ingestNewsroomCandidates !== 'function') return;
      const cand = toCandidate(c, S.preset);
      if (S.verified.has(c.id)) cand.verification = 'verified';
      window.ingestNewsroomCandidates([cand]);
      S.sent.add(c.id); store.set('ocs-gi-sent', [...S.sent].slice(-500));
      b.textContent = 'In Discovery ✓'; b.classList.add('done');
    } else if (act === 'copy-brief' && S.brief) copy(S.brief.text, b, 'Copy brief');
    else if (act === 'copy-claude' && S.brief) copy(S.brief.prompt, b, 'Copy for Claude');
    else if (act === 'to-digest' && S.brief) {
      closeDrawer();
      if (typeof activateTab === 'function') activateTab('newsroom'); // eslint-disable-line no-undef
      if (typeof window.setNewsroomView === 'function') window.setNewsroomView('digest');
      const o = document.getElementById('nr-digest-opening');
      if (o) { o.value = S.brief.text; o.focus(); }
    }
  });
  document.addEventListener('change', (ev) => {
    if (ev.target && ev.target.id === 'gi-cams') {
      S.camsOn = ev.target.checked; store.set('ocs-gi-cams', S.camsOn);
      if (S.camsOn) loadCams(); else if (S.camLayer) S.camLayer.clearLayers();
    }
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeDrawer(); });
  window.addEventListener('hashchange', closeDrawer);
  document.addEventListener('visibilitychange', () => { if (visible()) load(); });

  // ── Start ─────────────────────────────────────────────────────────────────
  // hq.js calls this from activateTab('global').
  window.initGlobalIntel = function () {
    if (!S.started) {
      S.started = true;
      shell();
      if (!ON_HQ) return;
      renderList();
      setTimeout(() => { ensureMap(); load(true); if (S.camsOn) scheduleCams(); }, 60);
      S.pollTimer = setInterval(() => { if (visible()) load(); }, POLL_MS);
    } else if (ON_HQ) {
      if (S.map) setTimeout(() => S.map.invalidateSize(), 120);
      load();
    }
  };

  // Briefing and Discovery get the top items even if the page is never opened.
  if (ON_HQ) {
    const kick = () => { loadTop(); setInterval(loadTop, TOP_MS); };
    if (document.readyState === 'complete') setTimeout(kick, 4000); else window.addEventListener('load', () => setTimeout(kick, 4000));
  }
})();
