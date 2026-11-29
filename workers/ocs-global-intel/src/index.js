/**
 * ocs-global-intel — OC Scanner Global Intelligence (Layer 1)
 *
 * Collects public, keyless feeds on a 5-minute cron, normalizes and clusters them, drops anything
 * matching the protective-operations filter, and serves read-only snapshots to IntelHQ.
 *
 * Who can reach it:
 *   • hq.ocscanner.media/gi/* — the intelhq Worker forwards over a service binding (behind
 *     Cloudflare Access, owner only).
 *   • oc-radar-proxy — reads /v1/top over a service binding for the AI Intel Digest inputs.
 * It has no workers.dev address and no route. Any request that arrives from the public internet
 * (it carries CF-Connecting-IP) is refused, unless ALLOW_DIRECT=1 for local `wrangler dev`.
 *
 * No secrets. No AI calls. Nothing can be written through the HTTP API.
 *
 * Routes (GET):
 *   /v1/health                feed health, denylist count, snapshot time
 *   /v1/presets               the five presets
 *   /v1/items?preset=&kind=   clustered items for a preset (from the latest snapshot)
 *   /v1/top?n=10              official or corroborated items for the AI digest
 *   /v1/brief?preset=         template brief + "Copy for Claude" prompt
 *   /v1/cameras?bbox=w,s,e,n  Caltrans cameras inside a box (SoCal only)
 *   /v1/dossier?lat=&lon=     nearest Wikipedia place + recent items within 150 km
 *   /v1/held?hours=72         items held back by the protective-operations filter, for the
 *                             owner-only "Held: Protective Ops" page in hq (list only, no locations)
 */

import { FEEDS } from './feeds.js';
import { PRESETS, presetById, regionsFor, passesPreset } from './presets.js';
import { isProtectiveOps, matchedRule, DENYLIST_SIZE } from './denylist.js';
import { clusterItems } from './cluster.js';
import { buildBrief } from './brief.js';
import { upsertItems, recentItems, heldItems, nearbyItems, prune, getHealth, setHealth, putSnapshot, getSnapshot } from './store.js';
import { fetchJSON, haversineKm, inBox, num, safeUrl, clip } from './util.js';

const VERSION = '1.0.0';
const H = 3600e3;

const TERMS = {
  'usgs-world': 'Public domain (USGS)', 'usgs-socal': 'Public domain (USGS)',
  'nws-socal': 'Public domain (NWS)', 'nws-us': 'Public domain (NWS)',
  gdacs: 'GDACS (EC JRC), attribution', eonet: 'NASA open data, citation', nifc: 'Public (NIFC WFIGS)',
  swpc: 'Public domain (NOAA)', gdelt: 'Headlines and links via GDELT, citation', 'rss-world': 'Headlines and links only',
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
  });
}

// ── Collection (cron) ──────────────────────────────────────────────────────
export async function collect(env, now = Date.now(), { force = false, only = null } = {}) {
  const db = env.DB;
  const nowIso = new Date(now).toISOString();
  const health = new Map((await getHealth(db)).map((h) => [h.feed, h]));
  const due = FEEDS.filter((f) => {
    if (only) return only.includes(f.id);
    if (force) return true;
    const last = health.get(f.id);
    if (!last || !last.last_attempt) return true;
    // A source that answered 429 (too many requests) gets 4x the gap before the next try.
    const gapMin = /\b429\b/.test(last.last_error || '') ? f.everyMin * 4 : f.everyMin;
    return now - new Date(last.last_attempt) >= gapMin * 60e3 - 30e3;
  });

  const results = await Promise.allSettled(due.map((f) => f.run(now)));
  const report = [];
  for (let k = 0; k < due.length; k++) {
    const f = due[k], r = results[k];
    if (r.status === 'rejected') {
      const msg = String((r.reason && r.reason.message) || r.reason).slice(0, 160);
      await setHealth(db, { feed: f.id, ok: false, lastAttempt: nowIso, lastError: msg });
      report.push({ feed: f.id, ok: false, error: msg });
      continue;
    }
    let blocked = 0;
    const items = r.value.map((it) => {
      const x = { ...it, regions: regionsFor(it) };
      if (isProtectiveOps(x)) { x.blocked = true; blocked++; }
      return x;
    });
    await upsertItems(db, f.id, items, nowIso);
    await setHealth(db, { feed: f.id, ok: true, lastAttempt: nowIso, lastSuccess: nowIso, lastError: '', items: items.length, blocked });
    report.push({ feed: f.id, ok: true, items: items.length, blocked });
  }

  // Keep 14 days. Once an hour is enough.
  if (force || new Date(now).getUTCMinutes() < 5) await prune(db, new Date(now - 14 * 24 * H).toISOString());

  await rebuildSnapshots(env, now);
  return report;
}

export async function rebuildSnapshots(env, now = Date.now()) {
  const db = env.DB;
  const nowIso = new Date(now).toISOString();
  const items = await recentItems(db, new Date(now - 48 * H).toISOString());
  // Headlines older than 24 h add noise; place-based items stay for 48 h.
  const fresh = items.filter((i) => i.kind !== 'news' || now - new Date(i.at) <= 24 * H);
  const clusters = clusterItems(fresh, now);

  for (const p of PRESETS) {
    const list = clusters.filter((c) => passesPreset(c, p)).sort((a, b) => b.score - a.score || new Date(b.lastAt) - new Date(a.lastAt)).slice(0, 250);
    const counts = { total: list.length, official: 0, corroborated: 0, unverified: 0, byKind: {} };
    for (const c of list) { counts[c.verification]++; counts.byKind[c.kind] = (counts.byKind[c.kind] || 0) + 1; }
    await putSnapshot(db, p.id, { preset: p.id, builtAt: nowIso, counts, clusters: list }, nowIso);
  }

  const top = clusters
    .filter((c) => c.verification !== 'unverified' && now - new Date(c.lastAt) <= 12 * H)
    // Public digest bar: significant official events, anything official in SoCal, or a story 3+ outlets carry.
    .filter((c) => (c.verification === 'official' && (c.severity >= 2 || (c.regions.includes('socal') && c.severity >= 1))) || (c.kind === 'news' && c.sourceCount >= 3))
    .sort((a, b) => b.score - a.score)
    .slice(0, 15);
  await putSnapshot(db, 'top', { builtAt: nowIso, clusters: top }, nowIso);
  memo.clear();
}

// ── Small per-isolate cache for reads ──────────────────────────────────────
const memo = new Map();
async function cached(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await fn();
  memo.set(key, { v, t: Date.now() });
  if (memo.size > 300) memo.delete(memo.keys().next().value);
  return v;
}
const snapshot = (env, name) => cached('snap:' + name, 30e3, () => getSnapshot(env.DB, name));

// ── Cameras (Caltrans, public) ─────────────────────────────────────────────
const SOCAL_BOX = presetById('socal').boxes[0];
function httpsCam(u) {
  const s = safeUrl(u);
  return s.replace(/^http:\/\/(cwwp2\.dot\.ca\.gov|wzmedia\.dot\.ca\.gov)/, 'https://$1');
}
async function cameras(bboxParam) {
  const parts = String(bboxParam || '').split(',').map(Number);
  if (parts.length !== 4 || parts.some((x) => !isFinite(x))) return { status: 400, body: { error: 'bbox=w,s,e,n required' } };
  let [w, s, e, n] = parts;
  // Clamp to Southern California and to a sensible size.
  w = Math.max(w, SOCAL_BOX[0]); s = Math.max(s, SOCAL_BOX[1]); e = Math.min(e, SOCAL_BOX[2]); n = Math.min(n, SOCAL_BOX[3]);
  if (w >= e || s >= n) return { status: 200, body: { cameras: [], note: 'Cameras cover Southern California only.' } };
  if ((e - w) * (n - s) > 6) return { status: 200, body: { cameras: [], note: 'Zoom in to see cameras.' } };
  const key = [w, s, e, n].map((x) => x.toFixed(2)).join(',');
  const body = await cached('cam:' + key, 10 * 60e3, async () => {
    const url = 'https://caltrans-gis.dot.ca.gov/arcgis/rest/services/CHhighway/CCTV/FeatureServer/0/query?where=' + encodeURIComponent("inService='True'") +
      `&geometry=${key}&geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326&spatialRel=esriSpatialRelIntersects` +
      '&outFields=OBJECTID,locationName,nearbyPlace,route,direction,county,district,latitude,longitude,currentImageURL,streamingVideoURL,currentImageUpdateFrequency&resultRecordCount=400&f=json';
    const j = await fetchJSON(url, { timeoutMs: 15000 });
    const cams = (j.features || []).map((f) => {
      const a = f.attributes || {};
      return {
        id: 'caltrans-' + a.OBJECTID, name: a.locationName, place: a.nearbyPlace, route: a.route, dir: a.direction,
        county: a.county, district: a.district, lat: num(a.latitude ?? (f.geometry || {}).y), lon: num(a.longitude ?? (f.geometry || {}).x),
        image: httpsCam(a.currentImageURL), stream: httpsCam(a.streamingVideoURL) || null, refreshMin: num(a.currentImageUpdateFrequency),
      };
    }).filter((c) => c.lat !== null && c.image);
    return { cameras: cams, operator: 'Caltrans', terms: 'Public Caltrans CCTV; credit Caltrans', more: !!j.exceededTransferLimit };
  });
  return { status: 200, body };
}

// ── Region dossier ─────────────────────────────────────────────────────────
async function dossier(env, lat, lon, now) {
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { status: 400, body: { error: 'lat and lon required' } };
  const key = lat.toFixed(2) + ',' + lon.toFixed(2);
  const place = await cached('wiki:' + key, 24 * H, async () => {
    try {
      for (const radius of [10000, 50000]) {
        const g = await fetchJSON(`https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat}%7C${lon}&gsradius=${radius}&gslimit=1&format=json`, { timeoutMs: 8000 });
        const hit = g.query && g.query.geosearch && g.query.geosearch[0];
        if (!hit) continue;
        const s = await fetchJSON('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(hit.title.replace(/ /g, '_')), { timeoutMs: 8000 });
        return {
          title: s.title || hit.title, description: s.description || '', extract: clip(s.extract || '', 700),
          url: safeUrl((s.content_urls && s.content_urls.desktop && s.content_urls.desktop.page) || ''),
          distanceKm: Math.round(hit.dist / 100) / 10, license: 'Wikipedia text, CC BY-SA 4.0',
        };
      }
    } catch (e) { return { error: 'Wikipedia unavailable: ' + e.message }; }
    return null;
  });
  const items = (await nearbyItems(env.DB, lat, lon, new Date(now - 72 * H).toISOString()))
    .filter((i) => haversineKm(lat, lon, i.lat, i.lon) <= 150);
  const clusters = clusterItems(items, now).sort((a, b) => b.score - a.score).slice(0, 20);
  return { status: 200, body: { lat, lon, place, clusters, window: '72h', radiusKm: 150 } };
}

// ── HTTP ───────────────────────────────────────────────────────────────────
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/gi(?=\/)/, '');
  const now = Date.now();
  if (request.method !== 'GET') return json({ error: 'read only' }, 405);

  if (path === '/v1/health') {
    const rows = new Map((await getHealth(env.DB)).map((h) => [h.feed, h]));
    const snap = await snapshot(env, 'socal');
    const feeds = FEEDS.map((f) => {
      const h = rows.get(f.id) || {};
      const stale = h.last_success ? now - new Date(h.last_success) > f.everyMin * 60e3 * 4 + 5 * 60e3 : true;
      // 429 = the source is rate-limiting Cloudflare's shared addresses: not a fault here, retried with backoff.
      const limited = h.ok === 0 && /\b429\b/.test(h.last_error || '');
      return { id: f.id, label: f.label, everyMin: f.everyMin, ok: h.ok === 1 && !stale, stale, limited, lastAttempt: h.last_attempt || null, lastSuccess: h.last_success || null, lastError: h.last_error || '', items: h.items ?? null, blocked: h.blocked ?? 0, terms: TERMS[f.id] || '' };
    });
    return json({ version: VERSION, feeds, denylistPatterns: DENYLIST_SIZE, blockedLastRun: feeds.reduce((s, f) => s + (f.blocked || 0), 0), snapshotBuiltAt: snap ? snap.builtAt : null });
  }

  if (path === '/v1/presets') return json({ presets: PRESETS.map(({ id, label, short, center, zoom, boxes, cameras: cams }) => ({ id, label, short, center, zoom, boxes, cameras: !!cams })) });

  if (path === '/v1/items') {
    const id = url.searchParams.get('preset') || 'socal';
    if (!presetById(id)) return json({ error: 'unknown preset' }, 400);
    const snap = await snapshot(env, id);
    if (!snap) return json({ preset: id, builtAt: null, counts: { total: 0 }, clusters: [], note: 'No data yet. The first collection runs within 5 minutes of deployment.' });
    const kind = url.searchParams.get('kind');
    const clusters = kind ? snap.data.clusters.filter((c) => c.kind === kind) : snap.data.clusters;
    return json({ ...snap.data, clusters });
  }

  if (path === '/v1/top') {
    const n = Math.max(1, Math.min(15, parseInt(url.searchParams.get('n') || '10', 10) || 10));
    const snap = await snapshot(env, 'top');
    const list = snap ? snap.data.clusters.slice(0, n) : [];
    return json({ builtAt: snap ? snap.builtAt : null, items: list.map((c) => ({ title: c.title, sources: c.sources, url: c.url, verification: c.verification, at: c.lastAt, regions: c.regions, kind: c.kind })) });
  }

  if (path === '/v1/brief') {
    const p = presetById(url.searchParams.get('preset') || 'socal');
    if (!p) return json({ error: 'unknown preset' }, 400);
    const snap = await snapshot(env, p.id);
    const health = (await getHealth(env.DB)).map((h) => ({ ok: h.ok === 1 }));
    return json(buildBrief(p, snap ? snap.data.clusters : [], health, new Date(now).toISOString()));
  }

  // Held items: read by hand on hq's own page. Never clustered into presets, never in /v1/top,
  // briefs or the digest. Locations are left out on purpose: this is a reading list, not a tracker.
  if (path === '/v1/held') {
    const hours = Math.max(1, Math.min(168, parseInt(url.searchParams.get('hours') || '72', 10) || 72));
    const rows = await heldItems(env.DB, new Date(now - hours * H).toISOString());
    const seen = new Set();
    const items = [];
    for (const i of rows) {
      const key = (i.sourceUrl || i.title).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ id: i.id, title: i.title, summary: i.summary || '', source: i.source, url: i.sourceUrl, at: i.at, kind: i.kind, rule: matchedRule(i) || 'Filter', official: i.official });
    }
    return json({ hours, count: items.length, items, note: 'Held back from all automated outputs. Shown only on this page.' });
  }

  if (path === '/v1/cameras') {
    try { const r = await cameras(url.searchParams.get('bbox')); return json(r.body, r.status); }
    catch (e) { return json({ cameras: [], error: 'Caltrans unavailable: ' + e.message }, 502); }
  }

  if (path === '/v1/dossier') {
    const r = await dossier(env, num(url.searchParams.get('lat')), num(url.searchParams.get('lon')), now);
    return json(r.body, r.status);
  }

  if (path === '/' || path === '/v1') return json({ service: 'ocs-global-intel', version: VERSION, routes: ['/v1/health', '/v1/presets', '/v1/items', '/v1/top', '/v1/brief', '/v1/cameras', '/v1/dossier', '/v1/held'] });
  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    // Public internet requests carry CF-Connecting-IP; service-binding calls from our own Workers don't.
    if (request.headers.get('cf-connecting-ip') && env.ALLOW_DIRECT !== '1') return json({ error: 'not available' }, 403);
    try {
      return await handle(request, env);
    } catch (e) {
      console.log('[global-intel] error', e && e.stack || e);
      return json({ error: 'internal error' }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(collect(env, event.scheduledTime || Date.now()).then((r) => console.log('[global-intel] collected', JSON.stringify(r))));
  },
};
