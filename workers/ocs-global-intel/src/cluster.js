// Deduplication and clustering.
//
// Items that describe the same thing are grouped:
//   • place-based items (quakes, alerts, hazards, fires) by family, distance and time,
//     e.g. a USGS quake and the GDACS alert for it;
//   • headlines by shared words and time, so the same story from several outlets is one cluster.
//
// Verification is set here and never upgraded by anything a caller sends:
//   official      — at least one item from an official source (USGS, NWS, GDACS, NASA, NIFC, NOAA)
//   corroborated  — headlines from 2+ different outlets
//   unverified    — a single outlet or a machine-collected signal
// "verified" exists only in hq, set by you.

import { haversineKm, hash } from './util.js';
import { regionsFor } from './presets.js';

const STOP = new Set('the a an and or to of in on for with at by from is are as after amid over new says said will be has have its it this that was were not but into than more about after before what who why how us u.s. via live update updates latest news report reports'.split(' '));

export function titleTokens(t) {
  return [...new Set(String(t || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)))];
}
export function titleSimilarity(a, b) {
  const x = Array.isArray(a) ? a : titleTokens(a);
  const y = new Set(Array.isArray(b) ? b : titleTokens(b));
  if (!x.length || !y.size) return 0;
  const overlap = x.filter((w) => y.has(w)).length;
  return overlap / Math.max(3, Math.min(x.length, y.size));
}

const H = 3600e3;
function sameEvent(c, it) {
  const t = Math.abs(new Date(it.at) - new Date(c.rep.at));
  if (it.kind === 'news' || c.rep.kind === 'news') {
    if (it.kind !== c.rep.kind) return false;
    return t <= 12 * H && titleSimilarity(c.tokens, it._tokens) >= 0.5;
  }
  if (it.family !== c.rep.family) return false;
  if (it.lat === null || c.rep.lat === null) {
    // NOAA issues a K-index every 3 hours; readings during one storm are one event.
    if (it.family === 'geomag') return t <= 12 * H;
    return it.id === c.rep.id;
  }
  const d = haversineKm(it.lat, it.lon, c.rep.lat, c.rep.lon);
  if (it.family === 'quake') {
    const dm = Math.abs((it.magnitude ?? 0) - (c.rep.magnitude ?? 0));
    return t <= 1 * H && d <= 100 && (it.magnitude === undefined || c.rep.magnitude === undefined || dm <= 0.8);
  }
  if (it.kind === 'alert') return it.id === c.rep.id;           // each NWS alert stands alone
  return t <= 24 * H && d <= 50;
}

export function verificationOf(items) {
  if (items.some((i) => i.official)) return 'official';
  const outlets = new Set(items.map((i) => i.outlet || i.source).filter(Boolean));
  return outlets.size >= 2 ? 'corroborated' : 'unverified';
}

export function scoreCluster(c, now = Date.now()) {
  const ageH = (now - new Date(c.lastAt)) / H;
  let s = c.severity * 22;
  s += c.verification === 'official' ? 15 : c.verification === 'corroborated' ? 10 : 0;
  s += ageH <= 3 ? 20 : ageH <= 12 ? 10 : ageH <= 24 ? 5 : 0;
  s += Math.min(15, Math.max(0, c.sourceCount - 1) * 5);
  if (c.regions.includes('socal')) s += 10;
  if (c.kind === 'quake' && c.magnitude !== null) s += Math.max(0, (c.magnitude - 3) * 4);
  return Math.round(Math.min(100, s));
}

// items: newest first is fastest, but any order works.
export function clusterItems(items, now = Date.now()) {
  const sorted = [...items].sort((a, b) => new Date(b.at) - new Date(a.at));
  const clusters = [];
  const byFamily = new Map();
  for (const it of sorted) {
    it._tokens = it.kind === 'news' ? titleTokens(it.title) : null;
    const key = it.kind === 'news' ? 'news' : it.family;
    const pool = byFamily.get(key) || [];
    // Only compare against clusters close in time (pool is newest first).
    let found = null;
    for (const c of pool) {
      if (new Date(c.rep.at) - new Date(it.at) > 26 * H) break;
      if (sameEvent(c, it)) { found = c; break; }
    }
    if (!found) {
      found = { rep: it, tokens: it._tokens, members: [] };
      pool.push(found);
      byFamily.set(key, pool);
      clusters.push(found);
    }
    found.members.push(it);
  }
  return clusters.map((c) => finish(c, now));
}

function finish(c, now) {
  const m = c.members;
  // Lead item: official first, then most severe, then newest.
  const lead = [...m].sort((a, b) => (b.official - a.official) || (b.severity - a.severity) || (new Date(b.at) - new Date(a.at)))[0];
  const times = m.map((i) => new Date(i.at).getTime());
  const sources = [...new Set(m.map((i) => i.source).filter(Boolean))];
  const outlets = new Set(m.map((i) => i.outlet || i.source).filter(Boolean));
  const regions = [...new Set(m.flatMap((i) => regionsFor(i)))];
  const mags = m.map((i) => i.magnitude).filter((x) => typeof x === 'number');
  const out = {
    id: 'c-' + hash(c.rep.id),
    kind: lead.kind, family: lead.family,
    title: lead.title, summary: lead.summary || '',
    lat: lead.lat, lon: lead.lon,
    firstAt: new Date(Math.min(...times)).toISOString(),
    lastAt: new Date(Math.max(...times)).toISOString(),
    ends: lead.ends || null,
    url: lead.sourceUrl,
    sources, sourceCount: outlets.size,
    verification: verificationOf(m),
    severity: Math.max(...m.map((i) => i.severity || 0)),
    magnitude: mags.length ? Math.max(...mags) : null,
    regions,
    items: m.slice(0, 6).map((i) => ({ title: i.title, source: i.source, url: i.sourceUrl, at: i.at, license: i.license })),
    itemCount: m.length,
  };
  out.score = scoreCluster(out, now);
  return out;
}
