// OC Scanner IntelHQ — keeps Income, X analytics, Growth, Brand Deals and Newsroom saved in HQ's private database.
//
// The pages keep working on localStorage, so they are instant and survive a dropped connection. This file
// compares that copy with what HQ last had, sends what changed and brings in what other devices changed.
// Routes: hq-worker.js /business/sync. On any other address (github.io) it does nothing: data stays on the device.
//
// If both sides changed the same record since the last sync, the later edit (data.updatedAt) wins.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HQSync = factory().start(root);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const STATE = 'ocs-hqsync-v1';
  const CHUNK = 200, CHUNK_BYTES = 400000, MAX_RECORD = 300000, ID = /^[\w.:-]{1,120}$/; // same limits as hq-worker.js

  // ── What is stored where ────────────────────────────────────────────────
  const listOf = (field, kind) => ({
    out: (d) => (d[field] || []).filter((x) => x && x.id).map((x) => ({ kind, id: String(x.id), data: x })),
    put: (d, id, data) => {
      const list = (d[field] || []).filter((x) => x && String(x.id) !== id);
      if (data) list.push(data);
      d[field] = list;
    },
  });
  const mapOf = (field, kind) => ({
    out: (d) => Object.entries(d[field] || {}).map(([id, data]) => ({ kind, id, data })),
    put: (d, id, data) => { d[field] = Object.assign({}, d[field]); if (data) d[field][id] = data; else delete d[field][id]; },
  });
  // Small settings: the two sides are joined, not replaced.
  const metaOf = (field, kind, join) => ({
    meta: true, only: field,
    out: (d) => { const v = d[field]; return v && Object.keys(v).length ? [{ kind, id: field, data: { v } }] : []; },
    put: (d, id, data) => { if (id === field && data && data.v) d[field] = join(d[field], data.v); },
  });
  const union = (a, b) => Array.from(new Set([...(b || []), ...(a || [])]));
  const STORES = {
    'ocs-income-v1': { income: listOf('entries', 'income'), income_batch: listOf('batches', 'income_batch'),
      'income_meta:destinations': metaOf('destinations', 'income_meta', union),
      'income_meta:mappings': metaOf('mappings', 'income_meta', (a, b) => Object.assign({}, b, a)) },
    'ocs-xanalytics-v1': { x_day: mapOf('days', 'x_day'), 'x_meta:settings': metaOf('settings', 'x_meta', (a, b) => Object.assign({}, a, b)) },
    'ocs-growth-v1': { growth: mapOf('months', 'growth') },
    'ocs-deals-v1': { deal: listOf('deals', 'deal'), deal_post: listOf('posts', 'deal_post') },
    // The discovery inbox, focus note and current selection stay on each device.
    'intelHQ-newsroom-v1': { nr_story: listOf('stories', 'nr_story'), nr_task: listOf('tasks', 'nr_task'), nr_briefing: listOf('briefings', 'nr_briefing'),
      nr_log: listOf('publicationLog', 'nr_log'), nr_review: mapOf('reviews', 'nr_review') },
  };
  // What a page needs to find in an otherwise empty store (newsroom.js discards one without these lists).
  const BLANK = { 'intelHQ-newsroom-v1': () => ({ version: 2, stories: [], tasks: [] }) };
  const handler = (kind, id) => {
    for (const [key, parts] of Object.entries(STORES)) {
      const p = parts[kind] || parts[kind + ':' + id];
      if (p) return { key, part: p };
    }
    return null;
  };

  // Same content → same text, whatever order the fields are in.
  const stable = (v) => (v && typeof v === 'object'
    ? (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}')
    : JSON.stringify(v === undefined ? null : v));
  function hash(v) {
    const s = stable(v);
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }

  function create({ storage, fetch, origin, onChange }) {
    const readState = () => { try { return Object.assign({ cursor: 0, base: {} }, JSON.parse(storage.getItem(STATE) || '{}')); } catch (e) { return { cursor: 0, base: {} }; } };
    const writeState = (s) => storage.setItem(STATE, JSON.stringify(s));

    // The device's copy. A store that can't be read stops the sync: it must never look like "everything was deleted".
    function readLocal(state) {
      const stores = {}, records = new Map();
      for (const [key, parts] of Object.entries(STORES)) {
        const raw = storage.getItem(key);
        // Newsroom starts over with an empty workspace when it can't read its own copy. That is a lost copy, not a cleared desk.
        const lost = key === 'intelHQ-newsroom-v1' && raw !== null && !((JSON.parse(raw) || {}).stories || []).length && Object.keys(state.base).filter((k) => k.startsWith('nr_story|')).length > 2;
        if (raw === null || lost) {
          // This browser's copy was cleared. Forget what it had and take HQ's copy again.
          for (const k of Object.keys(state.base)) { const [kind, id] = split(k); const h = handler(kind, id); if (h && h.key === key) { delete state.base[k]; state.cursor = 0; } }
          if (!lost) continue;
        }
        const d = JSON.parse(raw);
        if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('saved data on this device is unreadable');
        stores[key] = d;
        for (const p of Object.values(parts)) for (const r of p.out(d)) records.set(r.kind + '|' + r.id, r);
      }
      return { stores, records };
    }
    const split = (k) => { const i = k.indexOf('|'); return [k.slice(0, i), k.slice(i + 1)]; };

    async function call(path, init) {
      const r = await fetch(origin + path, Object.assign({ redirect: 'manual', cache: 'no-store', credentials: 'same-origin' }, init));
      if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403 || (r.status >= 300 && r.status < 400)) throw Object.assign(new Error('Sign in to HQ again to save'), { code: 'signin' });
      let body = null;
      try { body = await r.json(); } catch (e) { /* not JSON */ }
      if (!r.ok || !body) throw new Error((body && body.error) || 'HQ answered ' + r.status);
      return body;
    }

    function merge(state, incoming) {
      const { stores, records } = readLocal(state);
      const touched = new Set();
      const prints = new Map();
      for (const [k, r] of records) if (r.kind === 'income' && r.data.fingerprint && !(k in state.base)) prints.set(r.data.fingerprint, k);
      for (const rec of incoming) {
        const h = handler(rec.kind, rec.id);
        if (!h) continue; // from a newer version of HQ
        const k = rec.kind + '|' + rec.id, mine = records.get(k), known = k in state.base;
        if (rec.data && hash(rec.data) === state.base[k]) continue; // our own save coming back
        const changedHere = mine && hash(mine.data) !== state.base[k];
        if (rec.data && mine && hash(mine.data) === hash(rec.data)) { state.base[k] = hash(rec.data); continue; }
        if (changedHere && !h.part.meta) {
          const a = mine.data.updatedAt || '', b = (rec.data && rec.data.updatedAt) || '';
          const keepMine = rec.data === null || (a || b ? a > b : known);
          if (keepMine) { state.base[k] = 'behind'; continue; } // sent in the next step
        }
        const d = stores[h.key] || (stores[h.key] = BLANK[h.key] ? BLANK[h.key]() : { version: 1 });
        h.part.put(d, rec.id, rec.data);
        // The same bank or payout row imported on two devices: keep HQ's copy only.
        const twin = rec.data && rec.kind === 'income' && prints.get(rec.data.fingerprint);
        if (twin && twin !== k) h.part.put(d, split(twin)[1], null);
        touched.add(h.key);
        if (rec.data) state.base[k] = hash(rec.data); else delete state.base[k];
      }
      for (const key of touched) storage.setItem(key, JSON.stringify(stores[key]));
      writeState(state);
      return touched;
    }

    function pending(state) {
      const { records } = readLocal(state);
      const out = [];
      for (const [k, r] of records) if (hash(r.data) !== state.base[k]) out.push(r);
      for (const k of Object.keys(state.base)) if (!records.has(k)) { const [kind, id] = split(k); if (handler(kind, id)) out.push({ kind, id, data: null }); }
      return out;
    }

    async function sync() {
      let state = readState();
      const touched = new Set();
      let sent = 0, left = [];
      for (let round = 0; round < 4; round++) {
        readLocal(state); // notices a cleared browser before asking
        for (let more = true; more;) {
          const page = await call('/business/sync?since=' + state.cursor);
          merge(state, page.records).forEach((k) => touched.add(k));
          more = page.more && page.rev > state.cursor;
          state.cursor = page.rev;
          writeState(state);
        }
        left = pending(state);
        const fits = left.filter((r) => ID.test(r.id) && JSON.stringify(r.data).length <= MAX_RECORD);
        if (!fits.length) break;
        for (let i = 0; i < fits.length;) {
          const chunk = []; let size = 0;
          while (i < fits.length && chunk.length < CHUNK && size < CHUNK_BYTES) { size += JSON.stringify(fits[i]).length; chunk.push(fits[i++]); }
          const res = await call('/business/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HQ-Business': '1' }, body: JSON.stringify({ cursor: state.cursor, changes: chunk }) });
          if (res.rev === state.cursor + 1) state.cursor = res.rev; // nobody else saved in between
          const ok = new Set(res.applied);
          for (const r of chunk) { const k = r.kind + '|' + r.id; if (ok.has(k)) { sent++; if (r.data) state.base[k] = hash(r.data); else delete state.base[k]; } }
          writeState(state);
        }
      }
      if (touched.size && onChange) onChange([...touched]);
      return { sent, received: touched.size, left: left.length };
    }
    return { sync };
  }

  // ── In the page ─────────────────────────────────────────────────────────
  function start(win) {
    const doc = win.document;
    const on = win.location.hostname === 'hq.ocscanner.media' || win.OCS_SYNC_LOCAL === true;
    const status = { state: on ? 'idle' : 'device', text: on ? 'Checking HQ…' : 'This address saves on this device only. Use hq.ocscanner.media to save to HQ.', at: null };
    const show = () => {
      const el = doc.getElementById('sync-status');
      if (el) { el.textContent = status.text; el.dataset.state = status.state; }
      const btn = doc.getElementById('sync-now');
      if (btn) btn.hidden = !on || status.state === 'busy' || status.state === 'ok';
    };
    const set = (state, text) => { status.state = state; status.text = text; show(); };
    if (!on) {
      if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', show); else show();
      return { queue() {}, now() {}, status };
    }
    const engine = create({
      storage: win.localStorage, fetch: win.fetch.bind(win), origin: win.location.origin,
      // The browser tells other tabs about a change; this tells the page that made it, the same way.
      onChange: (keys) => keys.forEach((key) => win.dispatchEvent(new StorageEvent('storage', { key, newValue: win.localStorage.getItem(key) }))),
    });
    let timer = null, running = null, again = false;
    async function run() {
      if (running) { again = true; return running; }
      set('busy', 'Saving to HQ…');
      const work = () => engine.sync();
      running = (win.navigator.locks ? win.navigator.locks.request('ocs-hqsync', work) : work())
        .then((r) => r.left ? set('error', `${r.left} item${r.left === 1 ? '' : 's'} couldn’t be saved to HQ. They’re kept on this device.`) : set('ok', 'Saved to HQ · ' + new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })))
        .catch((e) => set(e.code === 'signin' ? 'signin' : 'error', e.code === 'signin' ? 'Not saved to HQ yet: your sign-in expired. Reload HQ to sign in. Your changes are kept on this device.'
          : win.navigator.onLine === false ? 'Offline. Changes are kept on this device and save to HQ when you’re back.' : 'Not saved to HQ yet (' + e.message + '). Changes are kept on this device.'))
        .finally(() => { running = null; if (again) { again = false; queue(); } });
      return running;
    }
    function queue() { win.clearTimeout(timer); timer = win.setTimeout(run, 900); }
    const ready = () => {
      show();
      const btn = doc.getElementById('sync-now');
      if (btn) btn.addEventListener('click', run);
      run();
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', ready); else ready();
    win.addEventListener('online', run);
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'visible') run(); });
    win.setInterval(() => { if (doc.visibilityState === 'visible') run(); }, 5 * 60 * 1000);
    return { queue, now: run, status };
  }
  return { create, start, hash, STORES };
});
