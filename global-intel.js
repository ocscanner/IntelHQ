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
    ['all', 'All'], ['quake', 'Quakes'], ['alert', 'Alerts'], ['fire', 'Fires'], ['hazard', 'Hazards'], ['news', 'News'], ['space', 'Space'], ['cyber', 'Cyber'],
  ];
  const KIND_LABEL = { quake: 'Earthquake', alert: 'NWS alert', fire: 'Wildfire', hazard: 'Hazard', news: 'News', space: 'Space weather', cyber: 'Exploited vulnerability', event: 'Event' };
  const KIND_COLOR = { quake: '#ff9f1c', alert: '#ff3b30', fire: '#ff4d2e', hazard: '#b388ff', news: '#00b4ff', space: '#00ff9d', cyber: '#ffd60a', event: '#7a9aaa' };
  const VER = {
    official: ['Official', 'Official source (USGS, NWS, GDACS, NASA, NIFC, NOAA or CISA)'],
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
    shipLayer: null, shipsOn: store.get('ocs-gi-ships', false), shipTimer: null, shipsOff: false,
    wall: store.get('ocs-gi-wall', []), camIndex: new Map(), previewTimer: null,
  };
  const CA_BOX = [-124.5, 32.5, -114.1, 42.05];
  const WALL_MAX = 9;
  const inCA = (lat, lon) => lat !== null && lat !== undefined && lon >= CA_BOX[0] && lon <= CA_BOX[2] && lat >= CA_BOX[1] && lat <= CA_BOX[3];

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
          <button type="button" class="gi-btn" data-gi="wall" id="gi-wallbtn" title="Cameras you pinned">Camera wall (0)</button>
          <button type="button" class="gi-btn" data-gi="brief">Brief</button>
          <button type="button" class="gi-btn" data-gi="refresh" aria-label="Refresh">↻</button>
        </div>
      </div>
      <div class="gi-presets" role="tablist" id="gi-presets"></div>
      <div class="gi-kinds" id="gi-kinds"></div>
      <div class="gi-body">
        <div class="gi-mapwrap">
          <div id="gi-map" class="gi-map" aria-label="Map of current items"></div>
          <div class="gi-layers">
            <label class="gi-cams" id="gi-cams-wrap" hidden><input type="checkbox" id="gi-cams"> Caltrans cameras</label>
            <label class="gi-cams" id="gi-ships-wrap" hidden title="Ships near the Ports of LA and Long Beach and along the coast (AIS)"><input type="checkbox" id="gi-ships"> <span id="gi-ships-label">Ships</span></label>
          </div>
          <div class="gi-mapnote" id="gi-mapnote"></div>
        </div>
        <div class="gi-list" id="gi-list" aria-live="polite"></div>
      </div>
      <div class="gi-foot">Sources: USGS, NWS, GDACS (EC JRC), NASA EONET, NIFC, NOAA SWPC, GDELT and publisher RSS (headlines and links), CISA, Caltrans (cameras and live video), aisstream.io (ships, when switched on), Wikipedia (CC BY-SA). Video player: hls.js (Apache-2.0). Nothing here is published automatically: items go to the Discovery Inbox as Unverified until you check them. Protective-operations items are held out of this page and listed only under Intel → Held: Protective Ops.</div>
      <div class="gi-drawer" id="gi-drawer" hidden>
        <div class="gi-drawer-card" role="dialog" aria-modal="true" aria-labelledby="gi-drawer-title">
          <div class="gi-drawer-head"><h3 id="gi-drawer-title"></h3><button type="button" class="gi-btn" data-gi="close" aria-label="Close">✕</button></div>
          <div class="gi-drawer-body" id="gi-drawer-body"></div>
        </div>
      </div>`;
    $('#gi-cams').checked = S.camsOn;
    $('#gi-ships').checked = S.shipsOn;
    renderWallBtn();
  }

  function renderPresets() {
    const el = $('#gi-presets');
    if (!el || !S.presets) return;
    el.innerHTML = S.presets.map((p) => `<button type="button" role="tab" class="gi-preset${p.id === S.preset ? ' on' : ''}" aria-selected="${p.id === S.preset}" data-gi="preset" data-id="${esc(p.id)}">${esc(p.short)}</button>`).join('');
    const cw = $('#gi-cams-wrap');
    const pr = S.presets.find((p) => p.id === S.preset);
    if (cw) cw.hidden = !(pr && pr.cameras);
    const sw = $('#gi-ships-wrap');
    if (sw) sw.hidden = S.preset !== 'socal';
    if (S.preset !== 'socal' && S.shipLayer) S.shipLayer.clearLayers();
    else if (S.shipsOn) loadShips();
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
    const when = c.kind === 'alert' && c.ends ? 'until ' + pt(c.ends)
      : c.kind === 'cyber' ? 'added to CISA\'s list ' + new Date(c.lastAt).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
      : ago(c.lastAt) + ' · ' + pt(c.lastAt);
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
        ${inCA(c.lat, c.lon) ? `<button type="button" class="gi-btn" data-gi="nearcams" data-id="${esc(c.id)}" title="Caltrans cameras within 8 km">Cameras nearby</button>` : ''}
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
    S.shipLayer = L.layerGroup().addTo(S.map);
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

  // ── Caltrans cameras ─────────────────────────────────────────────────────
  // Dots on the map; zoomed in close, the nearest few show a live still above their dot.
  // A click opens the viewer: live video when Caltrans has it, the still (refreshed) when it doesn't
  // or when the stream is down, which happens to about a third of streams at any moment.
  const PREVIEW_ZOOM = 12, PREVIEW_MAX = 8;
  const bust = (u) => u + (u.includes('?') ? '&' : '?') + 't=' + Math.floor(Date.now() / 30000);
  function camLine(cam) { return [cam.route, cam.dir, cam.place].filter(Boolean).join(' · '); }
  function scheduleCams() { clearTimeout(S.camTimer); S.camTimer = setTimeout(loadCams, 600); }
  async function loadCams() {
    clearInterval(S.previewTimer);
    if (!S.map || !S.camsOn) { if (S.camLayer) S.camLayer.clearLayers(); return; }
    const b = S.map.getBounds();
    const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x) => x.toFixed(3)).join(',');
    try {
      const j = await api('/cameras?bbox=' + bbox);
      S.camLayer.clearLayers();
      const list = j.cameras || [];
      const note = $('#gi-mapnote');
      if (note) note.textContent = j.note || `${list.length} Caltrans camera${list.length === 1 ? '' : 's'} in view (green = live video)${j.more ? ', zoom in for more' : ''}.` + (S.map.getZoom() < PREVIEW_ZOOM && list.length ? ' Zoom in closer for picture previews.' : '');
      for (const cam of list) {
        S.camIndex.set(cam.id, cam);
        const mk = L.circleMarker([cam.lat, cam.lon], { radius: cam.stream ? 5 : 4, color: '#eef4f8', weight: 1, fillColor: cam.stream ? '#00ff9d' : '#00b4ff', fillOpacity: 0.9 });
        mk.bindTooltip(esc(cam.name) + (cam.stream ? ' · live video' : ' · still'), { direction: 'top' });
        mk.on('click', () => openViewer(cam));
        mk.addTo(S.camLayer);
      }
      if (S.map.getZoom() >= PREVIEW_ZOOM) addPreviews(list);
      if (typeof markHealth === 'function') markHealth('Global Intelligence: Caltrans cameras', true); // eslint-disable-line no-undef
    } catch (e) {
      if (typeof markHealth === 'function') markHealth('Global Intelligence: Caltrans cameras', false, e.message); // eslint-disable-line no-undef
    }
  }
  function addPreviews(list) {
    const c = S.map.getCenter();
    const pick = list.map((cam) => ({ cam, d: (cam.lat - c.lat) ** 2 + ((cam.lon - c.lng) * Math.cos(c.lat * Math.PI / 180)) ** 2 }))
      .sort((a, b) => a.d - b.d).slice(0, PREVIEW_MAX).map((x) => x.cam);
    for (const cam of pick) {
      const img = safeHref(cam.image);
      if (!img) continue;
      const icon = L.divIcon({ className: 'gi-prev', iconSize: [124, 84], iconAnchor: [62, 92],
        html: `<button type="button" class="gi-prev-card" title="${esc(cam.name)}"><img src="${esc(bust(img))}" alt="" loading="lazy" data-src="${esc(img)}"><span>${esc(cam.name)}</span></button>` });
      const m = L.marker([cam.lat, cam.lon], { icon, keyboard: false, zIndexOffset: 500 });
      m.on('click', () => openViewer(cam));
      m.addTo(S.camLayer);
    }
    // Stills change every 1–5 minutes at Caltrans; refresh once a minute while the page is open.
    S.previewTimer = setInterval(() => {
      if (!visible()) return;
      document.querySelectorAll('#gi-map .gi-prev-card img').forEach((im) => { im.src = bust(im.dataset.src); });
    }, 60e3);
  }

  // ── Video player (hls.js is loaded on first use, from this site) ─────────
  const P = { hls: [], timers: [] };
  let hlsLoading = null;
  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!hlsLoading) {
      hlsLoading = new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = 'assets/vendor/hls/hls.light.min.js?v=1.7.4';
        sc.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('player missing')));
        sc.onerror = () => { hlsLoading = null; reject(new Error('player failed to load')); };
        document.head.appendChild(sc);
      });
    }
    return hlsLoading;
  }
  function stopPlayers() {
    P.hls.forEach((h) => { try { h.destroy(); } catch (e) { /* gone */ } });
    P.hls = [];
    P.timers.forEach(clearInterval); P.timers = [];
    document.querySelectorAll('.gi-player video').forEach((v) => { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* gone */ } });
  }
  function playerHtml(cam, { compact = false } = {}) {
    const img = safeHref(cam.image);
    return `<div class="gi-player${compact ? ' compact' : ''}" data-cam="${esc(cam.id)}">
      <video muted playsinline ${compact ? '' : 'controls'} hidden aria-label="Live video: ${esc(cam.name)}"></video>
      ${img ? `<img src="${esc(bust(img))}" data-src="${esc(img)}" alt="Caltrans camera: ${esc(cam.name)}">` : '<div class="gi-empty">No picture.</div>'}
      <div class="gi-vstate"></div>
    </div>`;
  }
  function stillMode(box, why) {
    const v = box.querySelector('video'), im = box.querySelector('img'), st = box.querySelector('.gi-vstate');
    if (v) { v.hidden = true; try { v.pause(); } catch (e) { /* ok */ } }
    if (im) {
      im.hidden = false;
      const t = setInterval(() => { if (!document.hidden && box.isConnected) im.src = bust(im.dataset.src); }, 60e3);
      P.timers.push(t);
    }
    if (st) { st.textContent = why; st.className = 'gi-vstate still'; }
  }
  async function startPlayer(box, cam, { live = true } = {}) {
    const stream = safeHref(cam.stream || '');
    if (!live || !stream) { stillMode(box, stream ? 'Still · tap to play live video' : 'Still image, refreshed every minute (no live video for this camera)'); return; }
    const v = box.querySelector('video'), im = box.querySelector('img'), st = box.querySelector('.gi-vstate');
    st.textContent = 'Connecting to live video…'; st.className = 'gi-vstate';
    let settled = false;
    const fail = (why) => { if (settled) return; settled = true; stillMode(box, why); };
    const giveUp = setTimeout(() => fail('Live video is not answering · showing the still'), 15000);
    v.addEventListener('playing', () => {
      if (settled) return; settled = true; clearTimeout(giveUp);
      v.hidden = false; if (im) im.hidden = true;
      st.textContent = 'LIVE · Caltrans video'; st.className = 'gi-vstate live';
    }, { once: true });
    const native = v.canPlayType('application/vnd.apple.mpegurl') && !(window.MediaSource || window.ManagedMediaSource);
    try {
      if (native) {
        v.addEventListener('error', () => { clearTimeout(giveUp); fail('Live video is down · showing the still'); }, { once: true });
        v.src = stream;
      } else {
        const Hls = await loadHls();
        if (!Hls.isSupported()) throw new Error('this browser cannot play live video');
        const h = new Hls({ enableWorker: false, maxBufferLength: 10, backBufferLength: 0 });
        P.hls.push(h);
        h.on(Hls.Events.ERROR, (e, d) => { if (d && d.fatal) { clearTimeout(giveUp); try { h.destroy(); } catch (x) { /* gone */ } fail('Live video is down · showing the still'); } });
        h.loadSource(stream);
        h.attachMedia(v);
      }
      // The picture shows until the first frame plays, so there is never a black box.
      v.play().catch(() => {});
    } catch (e) { clearTimeout(giveUp); fail(e.message + ' · showing the still'); }
  }

  function camMeta(cam) {
    return `<div class="gi-meta">${esc(camLine(cam))}${cam.county ? ' · ' + esc(cam.county) + ' County' : ''}${cam.km !== undefined ? ' · ' + esc(cam.km) + ' km away' : ''}</div>`;
  }
  function openViewer(cam, { back = null } = {}) {
    S.camIndex.set(cam.id, cam);
    const pinned = S.wall.some((w) => w.id === cam.id);
    openDrawer('Camera', `
      ${back ? `<button type="button" class="gi-btn" data-gi="${esc(back)}">← Back</button>` : ''}
      <h4 class="gi-h">${esc(cam.name)}</h4>${camMeta(cam)}
      ${playerHtml(cam)}
      <div class="gi-card-actions">
        <button type="button" class="gi-btn${pinned ? ' done' : ''}" data-gi="pin" data-id="${esc(cam.id)}">${pinned ? 'On your wall ✓' : 'Pin to camera wall'}</button>
        ${S.map ? `<button type="button" class="gi-btn" data-gi="cam-map" data-id="${esc(cam.id)}">Show on map</button>` : ''}
        ${safeHref(cam.image) ? `<a class="gi-btn" href="${esc(safeHref(cam.image))}" target="_blank" rel="noopener noreferrer">Still ↗</a>` : ''}
      </div>
      <p class="gi-hint">Caltrans public CCTV (credit Caltrans). Live video plays here, muted. About a third of Caltrans streams are down at any time; then the still shows instead.</p>`);
    const box = $('#gi-drawer-body .gi-player');
    if (box) startPlayer(box, cam);
  }

  // ── Camera wall: up to 9 pinned cameras, kept on this device ─────────────
  function saveWall() { store.set('ocs-gi-wall', S.wall); renderWallBtn(); }
  function renderWallBtn() { const b = $('#gi-wallbtn'); if (b) b.textContent = `Camera wall (${S.wall.length})`; }
  function togglePin(id) {
    const cam = S.camIndex.get(id) || S.wall.find((w) => w.id === id);
    if (!cam) return false;
    const i = S.wall.findIndex((w) => w.id === id);
    if (i >= 0) { S.wall.splice(i, 1); saveWall(); return false; }
    if (S.wall.length >= WALL_MAX) { alertWallFull(); return false; }
    const { id: cid, name, route, dir, place, county, lat, lon, image, stream, refreshMin } = cam;
    S.wall.push({ id: cid, name, route, dir, place, county, lat, lon, image, stream, refreshMin });
    saveWall();
    return true;
  }
  function alertWallFull() {
    const st = $('#gi-drawer-body .gi-hint');
    if (st) st.textContent = `Your wall is full (${WALL_MAX}). Remove one first.`;
  }
  function showWall() {
    stopPlayers();
    if (!S.wall.length) {
      openDrawer('Camera wall', '<div class="gi-empty">No cameras pinned yet. Turn on Caltrans cameras, open one, and choose "Pin to camera wall".</div>');
      return;
    }
    openDrawer('Camera wall', `
      <p class="gi-hint">Stills refresh every minute. Tap ▶ on a tile to play its live video (up to 4 at once).</p>
      <div class="gi-wall">${S.wall.map((cam) => `<figure class="gi-tile" data-id="${esc(cam.id)}">
        ${playerHtml(cam, { compact: true })}
        <figcaption><span>${esc(cam.name)}</span>
          <span class="gi-tile-btns">${cam.stream ? `<button type="button" class="gi-btn sm" data-gi="tile-live" data-id="${esc(cam.id)}" aria-label="Play live video">▶</button>` : ''}
          <button type="button" class="gi-btn sm" data-gi="tile-open" data-id="${esc(cam.id)}" aria-label="Open">⤢</button>
          <button type="button" class="gi-btn sm" data-gi="tile-remove" data-id="${esc(cam.id)}" aria-label="Remove from wall">✕</button></span></figcaption>
      </figure>`).join('')}</div>`);
    document.querySelectorAll('#gi-drawer-body .gi-tile .gi-player').forEach((box) => {
      const cam = S.wall.find((w) => w.id === box.dataset.cam);
      if (cam) startPlayer(box, cam, { live: false });
    });
    const card = $('#gi-drawer .gi-drawer-card');
    if (card) card.classList.add('wide');
  }

  async function showNearCams(id) {
    const c = ((S.data && S.data.clusters) || []).find((x) => x.id === id);
    if (!c) return;
    openDrawer('Cameras nearby', '<div class="gi-empty">Looking for Caltrans cameras…</div>');
    try {
      const j = await api(`/cameras?near=${c.lat.toFixed(4)},${c.lon.toFixed(4)}&km=8`);
      const list = j.cameras || [];
      list.forEach((cam) => S.camIndex.set(cam.id, cam));
      S.nearFor = id;
      openDrawer('Cameras nearby', `<p class="gi-hint">Within 8 km of: ${esc(c.title)}</p>` + (list.length
        ? `<div class="gi-wall">${list.map((cam) => `<figure class="gi-tile" data-id="${esc(cam.id)}">${playerHtml(cam, { compact: true })}
            <figcaption><span>${esc(cam.name)} · ${esc(cam.km)} km</span><span class="gi-tile-btns"><button type="button" class="gi-btn sm" data-gi="tile-open" data-id="${esc(cam.id)}" data-back="nearback" aria-label="Open">⤢</button></span></figcaption></figure>`).join('')}</div>`
        : '<div class="gi-empty">No Caltrans cameras within 8 km.</div>'));
      document.querySelectorAll('#gi-drawer-body .gi-tile .gi-player').forEach((box) => {
        const cam = S.camIndex.get(box.dataset.cam);
        if (cam) startPlayer(box, cam, { live: false });
      });
    } catch (e) { openDrawer('Cameras nearby', `<div class="gi-empty">Could not load cameras (${esc(e.message)}).</div>`); }
  }

  // ── Ships (AIS), SoCal only, off until the owner adds an aisstream.io key ─
  const SHIP_COLOR = { cargo: '#00b4ff', tanker: '#ff9f1c', passenger: '#b388ff', fishing: '#00ff9d', tug: '#eef4f8', pleasure: '#7a9aaa', government: '#ff3b30', service: '#ffd60a', other: '#7a9aaa' };
  const SHIP_LABEL = { cargo: 'Cargo', tanker: 'Tanker', passenger: 'Passenger', fishing: 'Fishing', tug: 'Tug or tow', pleasure: 'Pleasure craft', government: 'Military, law enforcement or rescue', service: 'Pilot or port service', other: 'Other' };
  function shipLabel(off) {
    const l = $('#gi-ships-label'); const box = $('#gi-ships');
    if (l) l.textContent = off ? 'Ships (off: needs key)' : 'Ships';
    if (box) box.disabled = !!off;
    const w = $('#gi-ships-wrap'); if (w) w.title = off ? 'Ship tracking is off until a free aisstream.io key is added to the Worker (see the Feeds panel).' : 'Ships near the Ports of LA and Long Beach and along the coast (AIS)';
  }
  async function loadShips() {
    clearTimeout(S.shipTimer);
    if (!S.map || !S.shipLayer) return;
    if (!S.shipsOn || S.preset !== 'socal') { S.shipLayer.clearLayers(); return; }
    try {
      const j = await api('/ships');
      S.shipsOff = !!j.off; shipLabel(j.off);
      S.shipLayer.clearLayers();
      for (const v of j.ships || []) {
        if (v.lat === undefined || v.lat === null) continue;
        const col = SHIP_COLOR[v.cat] || SHIP_COLOR.other;
        const rot = v.heading ?? v.cog ?? 0;
        const moving = (v.sog || 0) > 0.5;
        const icon = L.divIcon({ className: 'gi-ship', iconSize: [14, 14], iconAnchor: [7, 7],
          html: `<span style="--c:${col};transform:rotate(${Math.round(rot)}deg)" class="${moving ? 'mv' : 'st'}"></span>` });
        const m = L.marker([v.lat, v.lon], { icon, keyboard: false });
        m.bindTooltip(`<strong>${esc(v.name || 'MMSI ' + v.mmsi)}</strong><br>${esc(SHIP_LABEL[v.cat] || 'Vessel')}${v.len ? ' · ' + esc(v.len) + ' m' : ''}<br>${moving ? esc((v.sog || 0).toFixed(1)) + ' kn' : 'Stopped or at anchor'}${v.dest ? ' · to ' + esc(v.dest) : ''}<br><span class="gi-meta">heard ${esc(ago(v.seen))}</span>`, { direction: 'top' });
        m.addTo(S.shipLayer);
      }
      const note = $('#gi-mapnote');
      if (note && !j.off) note.textContent = `${(j.ships || []).length} ships heard in the last 30 minutes (AIS via aisstream.io).`;
    } catch (e) { /* the Feeds panel shows the AIS feed's health */ }
    S.shipTimer = setTimeout(() => { if (visible()) loadShips(); else S.shipTimer = setTimeout(loadShips, 120e3); }, 120e3);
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
    const on = feeds.filter((f) => !f.off);
    const ok = on.filter((f) => f.ok).length;
    const limited = on.filter((f) => !f.ok && f.limited).length;
    const btn = $('#gi-health');
    if (btn) { btn.textContent = `Feeds ${ok}/${on.length}` + (limited ? ` · ${limited} limited` : ''); btn.classList.toggle('warn', ok + limited < on.length); }
    const ais = feeds.find((f) => f.id === 'ais');
    if (ais) shipLabel(ais.off);
    if (typeof markHealth !== 'function') return;
    // One Status row for the whole service, so a bad hour can't flood the Briefing timeline.
    // Per-feed detail is in this page's Feeds panel.
    // Sources that answered 429 (rate-limiting Cloudflare's shared addresses) are retried with backoff
    // and shown in the Feeds panel; they don't count as failures here.
    // Feeds switched off on purpose (no key yet) aren't failures either.
    const bad = on.filter((f) => !f.ok && !f.limited);
    markHealth('Global Intelligence', true); // eslint-disable-line no-undef
    markHealth('Global Intelligence feeds', !bad.length, (bad.length ? `${bad.length} of ${on.length} failing: ` : '') + bad.map((f) => f.label + (f.lastError ? ': ' + f.lastError : '')).join('; ')); // eslint-disable-line no-undef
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
    // Vulnerability notices stay on this page unless sent by hand.
    const pick = list.filter((c) => c.verification !== 'unverified' && c.severity >= 2 && c.kind !== 'cyber' && !S.sent.has(c.id)).slice(0, 10);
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
    stopPlayers();
    const card = d.querySelector('.gi-drawer-card'); if (card) card.classList.remove('wide');
    $('#gi-drawer-title').textContent = title;
    $('#gi-drawer-body').innerHTML = html;
    d.hidden = false;
    const close = d.querySelector('[data-gi="close"]');
    if (close) close.focus();
  }
  function closeDrawer() { stopPlayers(); const d = $('#gi-drawer'); if (d) d.hidden = true; }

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
    const rows = (h.feeds || []).map((f) => `<tr><td><span class="gi-dot ${f.ok ? 'ok' : f.off ? 'off' : f.limited ? 'lim' : 'bad'}"></span>${esc(f.label)}</td><td>${f.lastSuccess ? esc(ago(f.lastSuccess)) : 'never'}</td><td>${f.items ?? '–'}</td><td class="gi-meta">${esc(f.ok || f.off ? f.terms : f.limited ? 'Rate-limited by the source (429); retrying less often' : (f.lastError || 'stale'))}</td></tr>`).join('');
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
    else if (act === 'nearcams') showNearCams(id);
    else if (act === 'nearback' && S.nearFor) showNearCams(S.nearFor);
    else if (act === 'wall') showWall();
    else if (act === 'pin') {
      const added = togglePin(id);
      const on = S.wall.some((w) => w.id === id);
      b.textContent = on ? 'On your wall ✓' : 'Pin to camera wall'; b.classList.toggle('done', on);
      if (!added && !on && S.wall.length >= WALL_MAX) alertWallFull();
    } else if (act === 'cam-map') {
      const cam = S.camIndex.get(id);
      if (cam && S.map) { closeDrawer(); S.map.setView([cam.lat, cam.lon], Math.max(S.map.getZoom(), 13)); }
    } else if (act === 'tile-open') {
      const cam = S.camIndex.get(id) || S.wall.find((w) => w.id === id);
      if (cam) openViewer(cam, { back: b.dataset.back || 'wall' });
    } else if (act === 'tile-remove') {
      togglePin(id); showWall();
    } else if (act === 'tile-live') {
      const box = document.querySelector(`#gi-drawer-body .gi-tile[data-id="${CSS.escape(id)}"] .gi-player`);
      const cam = S.wall.find((w) => w.id === id);
      if (!box || !cam) return;
      const playing = document.querySelectorAll('#gi-drawer-body .gi-tile .gi-vstate.live').length;
      if (playing >= 4) { const st = box.querySelector('.gi-vstate'); if (st) st.textContent = 'Up to 4 live at once: stop one first'; return; }
      b.disabled = true;
      startPlayer(box, cam, { live: true });
    }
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
      if (S.camsOn) loadCams(); else { clearInterval(S.previewTimer); if (S.camLayer) S.camLayer.clearLayers(); }
    }
    if (ev.target && ev.target.id === 'gi-ships') {
      S.shipsOn = ev.target.checked; store.set('ocs-gi-ships', S.shipsOn);
      loadShips();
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
      setTimeout(() => { ensureMap(); load(true); if (S.camsOn) scheduleCams(); if (S.shipsOn) loadShips(); }, 60);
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
