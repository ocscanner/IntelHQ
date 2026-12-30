/**
 * Free live layer for the livery-board Worker. No keys, no cost.
 *
 * Every check (about every 10 minutes, started by a request to /live):
 *   1. A SoCal sweep (everything within 250 nm) plus one worldwide request for every roster hex,
 *      both from adsb.lol. Either one answering is enough.
 *   2. For each airborne tail, its route from adsbdb.com by callsign (cached 12 hours per callsign).
 *   3. Works out which tails are heading to, on the ground at, or just left a SoCal airport,
 *      with an arrival estimate, and saves that as `live`.
 *   4. Logs every SoCal visit (arrivals, time on the ground, departures) by day as `visits`,
 *      kept 30 days. This log is what a daily flight queue can be built from.
 *   5. Fills in missing hex codes for roster tails over time (adsb.lol, by registration).
 */

import { maybeEdition } from './edition.js';

export const AIRPORTS = {
  LAX: { lat: 33.9425, lon: -118.4081, name: 'Los Angeles' },
  SNA: { lat: 33.6757, lon: -117.8682, name: 'Santa Ana' },
  LGB: { lat: 33.8177, lon: -118.1516, name: 'Long Beach' },
  BUR: { lat: 34.2007, lon: -118.3585, name: 'Burbank' },
  ONT: { lat: 34.0560, lon: -117.6012, name: 'Ontario' },
  SAN: { lat: 32.7336, lon: -117.1897, name: 'San Diego' },
  PSP: { lat: 33.8297, lon: -116.5067, name: 'Palm Springs' },
};
const TZ = 'America/Los_Angeles';
const UA = { 'User-Agent': 'OC-Scanner-IntelHQ-livery-board/1.0 (+https://ocscanner.media/liveries)' };
// Positions come only from adsb.lol: its data is open (ODbL: any use, with credit). This board feeds a public page,
// so don't add adsb.fi or airplanes.live, which are for personal, non-commercial use only.
const ADSBLOL = 'https://api.adsb.lol/v2';
const SOURCES = [
  { name: 'adsb.lol', url: hexes => `${ADSBLOL}/hex/${hexes}` },
];
// SoCal sweep: one circle covering all seven airports with room for arrivals (~35 minutes out).
export const SWEEP = { lat: 33.55, lon: -117.6, nm: 250 };
const WORLD_EVERY = 30 * 60e3 - 60e3;   // ~every 30 minutes (a minute of slack for schedule jitter)
const WORLD_BACKOFF = 60 * 60e3;
const SWEEP_SOURCES = [
  // Through the IntelHQ radar Worker (service binding RADAR) first: it's answered when this Worker is refused.
  { name: 'radar', binding: 'RADAR', url: (lat, lon, d) => `https://oc-radar-proxy/flights?lat=${lat}&lon=${lon}&dist=${d}` },
  { name: 'adsb.lol', url: (lat, lon, d) => `${ADSBLOL}/lat/${lat}/lon/${lon}/dist/${d}` },
];
// Routes: adsbdb's route data can't be republished without its author's permission, so they show in IntelHQ only
// (edition.js leaves them out of the public editions).
const ADSBDB = 'https://api.adsbdb.com/v0';
const ROUTE_TTL = 12 * 3600e3;
const ROUTE_LOOKUPS_PER_RUN = 15;
const GROUND_NM = 4;          // on the ground this close to an airport = at that airport
const NEAR_NM = 25;           // airborne this close to a SoCal airport = in the area
const DEPARTED_NM = 400;      // airborne from a SoCal airport and still within this = "just left"
const VISIT_DAYS = 30;

// ── geometry ──
export function nm(lat1, lon1, lat2, lon2) {
  const R = 3440.065, r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function nearestSocal(lat, lon) {
  let best = null;
  for (const [code, a] of Object.entries(AIRPORTS)) {
    const d = nm(lat, lon, a.lat, a.lon);
    if (!best || d < best.d) best = { code, d };
  }
  return best;
}
// A route from the callsign database is believable if the plane is roughly on the way between its ends.
export function plausible(route, lat, lon) {
  if (!route?.from || !route?.to) return false;
  const total = nm(route.from.lat, route.from.lon, route.to.lat, route.to.lon);
  const via = nm(route.from.lat, route.from.lon, lat, lon) + nm(lat, lon, route.to.lat, route.to.lon);
  return via <= total * 1.25 + 60;
}
const pacificDate = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

// ── one live run ──
export async function liveTick(env, roster, now = new Date()) {
  const t = now.getTime();
  const learned = await readJSON(env, 'hexes', {});            // reg -> hex learned at runtime
  const tails = roster.map(a => ({ ...a, hex: (a.hex || learned[a.reg] || '').toLowerCase() || null }));
  const byHex = new Map(tails.filter(a => a.hex).map(a => [a.hex, a]));
  const live = { updated: now.toISOString(), source: null, aircraft: [], tracked: byHex.size, roster: tails.length };

  // 1a. SoCal sweep: everything within 250 nm of SoCal, from the first source that answers, kept only
  //     for roster tails. This is what the board depends on, and it is the same kind of request the
  //     IntelHQ radar makes, which the free sources answer from Cloudflare.
  // 1b. Worldwide: every roster hex in one request (shows where the rest are). adsb.lol rate-limits this
  //     one from Cloudflare at times, so it is a bonus: the run succeeds if either part answers.
  const tried = [];
  const pick = list => env.LIVE_SOURCES ? list.filter(x => env.LIVE_SOURCES.split(',').includes(x.name)) : list;
  async function first(list, label, urlFor, needPlanes = false) {
    for (const s of pick(list)) {
      if (s.binding && !env[s.binding]) continue;
      try {
        const r = s.binding ? await env[s.binding].fetch(new Request(urlFor(s), { headers: UA })) : await fetch(urlFor(s), { headers: UA });
        if (!r.ok) { tried.push(`${label} ${s.name} HTTP ${r.status}`); continue; }
        // The radar Worker can fall back to sources that don't allow a public page; take only its adsb.lol answers.
        const via = r.headers.get('X-Source') || '';
        if (s.binding && via && via !== 'all-empty' && !via.includes('adsb.lol')) { tried.push(`${label} ${s.name} answered from ${via}`); continue; }
        const j = await r.json();
        if (!Array.isArray(j.ac)) { tried.push(`${label} ${s.name} unexpected answer`); continue; }
        // 250 nm around SoCal is never empty: an empty sweep means the source failed (the radar Worker
        // answers {ac: [], msg: 'All APIs unavailable'} when its own sources refuse it).
        if (needPlanes && !j.ac.length) { tried.push(`${label} ${s.name} empty${j.msg ? ` (${j.msg})` : ''}`); continue; }
        return { ac: j.ac, name: s.name };
      } catch (e) { tried.push(`${label} ${s.name} ${e.message}`); }
    }
    return null;
  }
  const sweep = await first(SWEEP_SOURCES, 'SoCal', s => s.url(SWEEP.lat, SWEEP.lon, SWEEP.nm), true);
  // Worldwide lookup at most every 30 minutes, and not for an hour after it was refused, so this
  // Worker isn't rate-limited out of the free sources.
  const wstate = await readJSON(env, 'worldwide', { at: 0, refusedAt: 0 });
  const worldDue = byHex.size && t - wstate.at >= WORLD_EVERY && t - (wstate.refusedAt || 0) >= WORLD_BACKOFF;
  let world = null;
  if (worldDue) {
    const before = tried.length;
    world = await first(SOURCES, 'worldwide', s => s.url([...byHex.keys()].join(',')));
    const refused = !world && tried.slice(before).some(x => / HTTP (429|403)$/.test(x));
    await env.BOARD.put('worldwide', JSON.stringify({ at: t, refusedAt: refused ? t : 0, ok: !!world }));
  }
  live.sweep = sweep ? sweep.name : null;
  live.sweepTotal = sweep ? sweep.ac.length : 0;   // all aircraft in the sweep, roster or not
  live.worldwide = world ? world.name : null;
  live.source = [sweep && sweep.name, world && world.name].filter(Boolean).filter((v, i, x) => x.indexOf(v) === i).join(' + ') || null;
  let ac = null;
  if (sweep || world) {
    // Merge by hex; where both saw a plane, keep the fresher position.
    const m = new Map();
    for (const a of [...(world ? world.ac : []), ...(sweep ? sweep.ac.filter(a => byHex.has(String(a.hex || '').toLowerCase())) : [])]) {
      const h = String(a.hex || '').toLowerCase(), o = m.get(h);
      if (!o || (a.seen_pos ?? a.seen ?? 99) < (o.seen_pos ?? o.seen ?? 99)) m.set(h, a);
    }
    ac = [...m.values()];
  }
  if (!ac) {
    const error = `Live positions unavailable (${tried.join('; ')})`;
    const prev = await readJSON(env, 'live', null) || { updated: null, aircraft: [], tracked: byHex.size, roster: tails.length };
    // One refused run (often a scheduled one from a far-away data center) doesn't mark the board down while
    // its data is still fresh; the failure is in lastRun.history either way.
    if (!prev.updated || t - Date.parse(prev.updated) > 25 * 60e3) {
      prev.error = error; prev.errorAt = live.updated;
      await env.BOARD.put('live', JSON.stringify(prev));
    }
    return { ok: false, error };
  }
  if (tried.length) live.fallbackFrom = tried;

  // 2. Routes by callsign, cached
  const routes = await readJSON(env, 'routes', {});
  for (const [cs, v] of Object.entries(routes)) if (t - v.t > ROUTE_TTL) delete routes[cs];
  let lookups = 0, routeFails = 0;

  for (const a of ac) {
    const tail = byHex.get(String(a.hex || '').toLowerCase());
    if (!tail || typeof a.lat !== 'number' || typeof a.lon !== 'number') continue;
    if ((a.seen_pos ?? a.seen ?? 0) > 900) continue;          // position older than 15 min: skip
    const flight = String(a.flight || '').trim();
    const onGround = a.alt_baro === 'ground' || (typeof a.alt_baro === 'number' && a.alt_baro < 200 && (a.gs ?? 0) < 40);
    const near = nearestSocal(a.lat, a.lon);

    let route = null;
    if (flight && !onGround) {
      if (!routes[flight] && lookups < ROUTE_LOOKUPS_PER_RUN) { routes[flight] = await lookupRoute(flight, t); lookups++; if (routes[flight].failed) routeFails++; }
      const rt = routes[flight];
      if (rt && rt.from && plausible(rt, a.lat, a.lon)) route = rt;
    }

    const rec = {
      reg: tail.reg, hex: tail.hex, flight, lat: round(a.lat, 4), lon: round(a.lon, 4),
      alt: onGround ? 0 : (typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom ?? null),
      gs: a.gs != null ? Math.round(a.gs) : null, track: a.track != null ? Math.round(a.track) : null,
      rate: a.baro_rate ?? a.geom_rate ?? null, onGround,
      route: route ? { from: route.from.iata, fromCity: route.from.city, to: route.to.iata, toCity: route.to.city } : null,
      status: 'elsewhere', apt: null, eta: null,
    };

    if (onGround && near.d <= GROUND_NM) {
      rec.status = 'ground'; rec.apt = near.code;
    } else if (!onGround && route && AIRPORTS[route.to.iata]) {
      rec.status = 'inbound'; rec.apt = route.to.iata;
      const d = nm(a.lat, a.lon, route.to.lat, route.to.lon);
      if (rec.gs > 80) rec.eta = new Date(t + (d / rec.gs + (d < 40 ? 0.08 : 0.2)) * 3600e3).toISOString();
      rec.dist = Math.round(d);
    } else if (!onGround && route && AIRPORTS[route.from.iata] && nm(a.lat, a.lon, route.from.lat, route.from.lon) <= DEPARTED_NM) {
      rec.status = 'departed'; rec.apt = route.from.iata;
    } else if (!onGround && near.d <= NEAR_NM) {
      rec.status = 'nearby'; rec.apt = near.code;
    }
    live.aircraft.push(rec);
  }
  // Between worldwide lookups, keep the last known positions of planes outside SoCal (up to 40 minutes old),
  // marked with when they were seen, so cards don't flip to "not seen" in between.
  if (!world) {
    const prevLive = await readJSON(env, 'live', null);
    const have = new Set(live.aircraft.map(a => a.hex));
    for (const p of (prevLive && prevLive.aircraft) || []) {
      const asOf = p.asOf || prevLive.updated;
      if (p.status === 'elsewhere' && !have.has(p.hex) && byHex.has(p.hex) && t - Date.parse(asOf) <= 40 * 60e3) live.aircraft.push({ ...p, asOf });
    }
  }
  live.found = live.aircraft.length;

  // 4. Visit log
  const visits = await readJSON(env, 'visits', {});
  const today = pacificDate(now);
  const day = (visits[today] ||= []);
  // Seen flying: any earlier stop still open is over, wherever it's going and even if the route isn't known.
  for (const rec of live.aircraft) {
    if (rec.onGround || rec.asOf || !(rec.gs > 100)) continue;
    for (const v of [...(visits[addDays(today, -1)] || []), ...day]) {
      if (v.reg !== rec.reg || !v.groundFrom || v.closed) continue;
      Object.assign(v, { closed: true, lastAt: live.updated, outFlight: rec.flight });
      // Only a sighting still close by says roughly when it left.
      if (nm(rec.lat, rec.lon, AIRPORTS[v.apt].lat, AIRPORTS[v.apt].lon) <= DEPARTED_NM) v.departedSeen = live.updated;
      if (rec.status === 'departed' && rec.apt === v.apt) v.to = rec.route.to;
    }
  }
  for (const rec of live.aircraft) {
    if (!['ground', 'inbound', 'departed'].includes(rec.status)) continue;
    // One visit per tail per airport per stop: the inbound leg, the time on the ground, and the leg out.
    let v = day.find(x => x.reg === rec.reg && x.apt === rec.apt && !x.closed);
    if (rec.status === 'inbound') {
      if (!v) { v = { reg: rec.reg, apt: rec.apt, first: rec.status, firstAt: live.updated }; day.push(v); }
      v.inFlight = rec.flight; v.from = rec.route.from; v.eta = rec.eta;
    } else if (rec.status === 'ground') {
      if (!v) { v = { reg: rec.reg, apt: rec.apt, first: 'ground', firstAt: live.updated }; day.push(v); }
      v.groundFrom ||= live.updated; v.groundTo = live.updated;
    } else if (rec.status === 'departed') {
      // Already logged this departure on an earlier run: just note we still see it.
      const done = day.find(x => x.reg === rec.reg && x.apt === rec.apt && x.closed && x.outFlight === rec.flight);
      if (done) { done.lastAt = live.updated; done.to ||= rec.route.to; continue; }
      if (!v) { v = { reg: rec.reg, apt: rec.apt, first: 'departed', firstAt: live.updated }; day.push(v); }
      if (!v.outFlight) { v.outFlight = rec.flight; v.to = rec.route.to; v.departedSeen = live.updated; }
      v.closed = true;
    }
    v.lastAt = live.updated;
  }
  for (const d of Object.keys(visits)) if (d < addDays(today, -VISIT_DAYS)) delete visits[d];

  // Last seen at a SoCal airport, per tail (for the roster)
  const lastSeen = await readJSON(env, 'lastseen', {});
  for (const rec of live.aircraft) {
    if (rec.status === 'ground' || rec.status === 'nearby') lastSeen[rec.reg] = { apt: rec.apt, at: live.updated, flight: rec.flight };
  }

  // 5. Learn one missing hex per run, rotating through the roster
  const missing = tails.filter(a => !a.hex);
  if (missing.length) {
    const pick = missing[Math.floor(t / 300e3) % missing.length];
    const hex = await lookupHex(pick.reg);
    if (hex) { learned[pick.reg] = hex.toLowerCase(); await env.BOARD.put('hexes', JSON.stringify(learned)); }
  }

  await env.BOARD.put('live', JSON.stringify(live));
  await env.BOARD.put('routes', JSON.stringify(routes));
  await env.BOARD.put('visits', JSON.stringify(visits));
  await env.BOARD.put('lastseen', JSON.stringify(lastSeen));

  // 6. Twice-daily edition for the public page, when one is due
  let edition = null;
  try { const ed = await maybeEdition(env, { now, live, visits, tails }); if (ed) edition = `${ed.date} ${ed.slot}`; }
  catch (e) { edition = `failed: ${e.message}`; }
  return { ok: true, ...(edition ? { edition } : {}), source: live.source, sweep: live.sweep, sweepTotal: live.sweepTotal, worldwide: live.worldwide, found: live.found, tracked: live.tracked, routeLookups: lookups, routeFails, ...(tried.length ? { partial: tried } : {}) };
}

async function lookupRoute(callsign, t) {
  try {
    const r = await fetch(`${ADSBDB}/callsign/${encodeURIComponent(callsign)}`, { headers: UA });
    if (r.status === 404) return { t, unknown: true };
    if (!r.ok) return { t: t - ROUTE_TTL + 1800e3, unknown: true, failed: r.status };     // try again in 30 min
    const fr = (await r.json()).response?.flightroute;
    const end = x => x && { iata: x.iata_code || x.icao_code, city: x.municipality || x.name || '', lat: x.latitude, lon: x.longitude };
    return fr ? { t, from: end(fr.origin), to: end(fr.destination) } : { t, unknown: true };
  } catch { return { t: t - ROUTE_TTL + 1800e3, unknown: true, failed: 0 }; }
}

async function lookupHex(reg) {
  try {
    const r = await fetch(`${ADSBLOL}/reg/${encodeURIComponent(reg)}`, { headers: UA });
    return (r.ok && (await r.json()).ac?.[0]?.hex) || null;
  } catch { return null; }
}

// What the page reads: live positions, today's and recent visits, last seen per tail.
export async function liveView(env) {
  const [live, visits, lastSeen, lastRun] = await Promise.all([readJSON(env, 'live', null), readJSON(env, 'visits', {}), readJSON(env, 'lastseen', {}), readJSON(env, 'liverun', null)]);
  const days = Object.keys(visits).sort().slice(-7);
  return { ...(live || { updated: null, aircraft: [] }), visits: Object.fromEntries(days.map(d => [d, visits[d]])), lastSeen, lastRun };
}

// Run one live check and record how it went (visible on GET /live as lastRun), whatever happens.
export async function liveRun(env, loadRoster, trigger = 'schedule') {
  let res;
  try { res = await liveTick(env, await loadRoster(env)); }
  catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
  const at = new Date().toISOString();
  // Which Cloudflare data center ran this (the free sources answer some and refuse others).
  let colo = null;
  try { const tr = await fetch('https://www.cloudflare.com/cdn-cgi/trace'); colo = ((await tr.text()).match(/colo=(\w+)/) || [])[1] || null; } catch {}
  res.colo = colo;
  // Keep the last 36 runs (about 3 hours at 5 minutes) so a gap or a run of refusals shows up in /status.
  const prev = await readJSON(env, 'liverun', null);
  const history = [{ at, trigger, colo, ok: res.ok, source: res.source || null, error: res.ok ? undefined : (res.error || '').slice(0, 160) },
    ...((prev && prev.history) || [])].slice(0, 36);
  await env.BOARD.put('liverun', JSON.stringify({ at, trigger, ...res, history }));
  return res;
}

function addDays(date, n) { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
async function readJSON(env, key, fallback) {
  const v = await env.BOARD.get(key);
  if (!v) return fallback;
  try { return JSON.parse(v); } catch { return fallback; }
}
