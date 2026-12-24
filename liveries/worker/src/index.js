/**
 * OC Scanner — Special Livery flight board (livery-board Worker)
 *
 * Two layers:
 *   Live (free, always on, src/live.js): every 5 minutes, where every special-livery tail is right now,
 *     which ones are heading to / on the ground at / just left a SoCal airport, and a log of visits.
 *   Schedule (optional, needs an AeroDataBox key; skipped quietly without one):
 *
 * On a schedule, this pulls the arrivals/departures board (FIDS) for each SoCal airport from
 * AeroDataBox, keeps the flights flown by a tail on our special-livery roster, and saves them to KV.
 * The tracker page (liveries/index.html) reads the saved board from GET /board, so page visitors
 * never call AeroDataBox.
 *
 * Cost does not depend on roster size: each airport-day is 2 calls (two 12-hour windows), 2 units each.
 * Default plan, 7 airports: 6 AM refreshes today (14 calls), 6 PM refreshes today and tomorrow (28 calls)
 * = 42 calls / 84 units a day, about 2,500 units a month (fits AeroDataBox Pro, 5,000).
 *
 * Routes
 *   GET /live                       public: live positions, SoCal visits by day, last seen per tail
 *   GET /board                      public: the saved schedule board (cached 5 min)
 *   GET /status?key=ADMIN_KEY       usage this month, last run, last error
 *   GET /run?key=ADMIN_KEY          check now. &day=today|tomorrow|both (default today),
 *                                   &airports=SNA,LAX to test with fewer airports
 *
 * Settings: see wrangler.toml. Secrets: RAPIDAPI_KEY, ADMIN_KEY.
 */

import { liveRun, liveView } from './live.js';
import { editionView } from './edition.js';

const API_HOST = 'aerodatabox.p.rapidapi.com';
const TZ = 'America/Los_Angeles';
export const SOCAL = ['LAX', 'SNA', 'LGB', 'BUR', 'ONT', 'SAN', 'PSP'];
const WINDOWS = [['00:00', '11:59'], ['12:00', '23:59']];   // AeroDataBox allows at most 12 hours per call
const DEFAULT_ROSTER = 'https://raw.githubusercontent.com/ocscanner/IntelHQ/main/liveries/liveries.json';

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(Promise.allSettled([
      // Cloudflare runs schedules in far-away data centers the free sources refuse, so the live check is
      // started by the GitHub Actions ping to /live instead. Set LIVE_ON_SCHEDULE = "1" to run it here too.
      env.LIVE_ON_SCHEDULE === '1' ? liveRun(env, loadRosterList) : null,
      env.RAPIDAPI_KEY ? tick(env) : null,          // schedule layer only with an AeroDataBox key
    ]));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors() });

    if (url.pathname === '/live') {
      const view = await liveView(env);
      // If the last successful update is over 9 minutes old, run a check in the background. This is how
      // checks really run: Cloudflare's own schedule runs in far-away data centers the free sources refuse,
      // so a GitHub Actions ping (.github/workflows/livery-ping.yml) and open pages call /live instead.
      // Keyed on the last good update, so refused scheduled runs don't hold it back; at most one start a minute.
      const now = Date.now();
      const good = Date.parse(view.updated || 0) || 0;
      const started = Number(await env.BOARD.get('pagestart')) || 0;
      if (now - good > 540e3 && now - started > 60e3 && ctx?.waitUntil) {
        await env.BOARD.put('pagestart', String(now));
        ctx.waitUntil(liveRun(env, loadRosterList, 'page'));
      }
      return json(view, 200, { 'Cache-Control': 'public, max-age=60' });
    }
    if (url.pathname === '/edition') {
      return json(await editionView(env, url), 200, { 'Cache-Control': 'public, max-age=300' });
    }
    if (url.pathname === '/board') {
      const board = await env.BOARD.get('board');
      return json(board ? JSON.parse(board) : { updated: null, checked: {}, aircraft: {} }, 200,
        { 'Cache-Control': 'public, max-age=300' });
    }

    // Everything else needs ?key=ADMIN_KEY (and is off entirely until ADMIN_KEY is set)
    if (!env.ADMIN_KEY || url.searchParams.get('key') !== env.ADMIN_KEY) {
      return json({ error: 'Use GET /live or GET /board' }, 404);
    }
    if (url.pathname === '/status') {
      const state = await readJSON(env, 'state', {});
      const board = await readJSON(env, 'board', {});
      const live = await readJSON(env, 'live', {});
      return json({
        live: { updated: live.updated || null, tracked: live.tracked, found: live.found, error: live.error || null, errorAt: live.errorAt || null },
        schedule: env.RAPIDAPI_KEY ? 'on' : 'off (no RAPIDAPI_KEY)',
        running: state.job ? { dates: state.job.dates, done: state.job.i, of: state.job.queue.length } : null,
        lastRun: state.lastJob || null,
        updated: board.updated || null, next: board.next || null, checked: board.checked || {},
        usage: board.usage || null, lastError: board.lastError || null,
        tails: Object.keys(board.aircraft || {}).length,
      });
    }
    if (url.pathname === '/run-live') {
      return json(await liveRun(env, loadRosterList));
    }
    if (url.pathname === '/run') {
      const day = ['today', 'tomorrow', 'both'].includes(url.searchParams.get('day')) ? url.searchParams.get('day') : 'today';
      const only = (url.searchParams.get('airports') || '').toUpperCase().split(',').filter(a => SOCAL.includes(a));
      try {
        const started = await startJob(env, day, `manual-${Date.now()}`, only);
        const result = await processBatch(env);
        return json({ started, ...result });
      } catch (e) {
        return json({ error: String(e.message || e) }, 500);
      }
    }
    return json({ error: 'Unknown route' }, 404);
  },
};

// ── scheduling ──
export async function tick(env) {
  const state = await readJSON(env, 'state', {});
  if (state.job && state.job.i < state.job.queue.length) return processBatch(env);

  const now = pacificParts(new Date());
  for (const { hour, day } of runPlan(env)) {
    const slot = `${now.date}-${hour}-${day}`;
    if (now.hour >= hour && !(state.done || []).includes(slot)) {
      await startJob(env, day, slot, []);
      return processBatch(env);
    }
  }
}

// "6:today,18:both" → [{hour:6, day:'today'}, {hour:18, day:'both'}]
export function runPlan(env) {
  return String(env.RUN_PLAN || '6:today,18:both').split(',').map(s => {
    const [h, d] = s.trim().split(':');
    return { hour: parseInt(h, 10), day: ['today', 'tomorrow', 'both'].includes(d) ? d : 'today' };
  }).filter(p => p.hour >= 0 && p.hour < 24);
}

async function startJob(env, day, slot, onlyAirports) {
  const today = pacificParts(new Date()).date;
  const dates = day === 'both' ? [today, addDays(today, 1)] : day === 'tomorrow' ? [addDays(today, 1)] : [today];
  const airports = onlyAirports.length ? onlyAirports : SOCAL;
  const queue = [];
  for (const date of dates) for (const apt of airports) for (const w of WINDOWS) queue.push({ apt, date, from: w[0], to: w[1] });
  const state = await readJSON(env, 'state', {});
  // A partial (fewer airports) test run only adds flights; a full run replaces each day it covers.
  state.job = { slot, dates, airports, partial: airports.length < SOCAL.length, queue, i: 0, found: [], started: new Date().toISOString() };
  await env.BOARD.put('state', JSON.stringify(state));
  return { slot, dates, airports, calls: queue.length };
}

async function loadRosterList(env) {
  const r = await fetch(env.ROSTER_URL || DEFAULT_ROSTER, { cf: { cacheTtl: 3600 } });
  if (!r.ok) throw new Error(`Couldn't load the tail list (HTTP ${r.status}). Check ROSTER_URL.`);
  return ((await r.json()).aircraft || []).filter(a => a.reg && a.status !== 'Retired');
}

async function loadRoster(env) {
  const r = await fetch(env.ROSTER_URL || DEFAULT_ROSTER, { cf: { cacheTtl: 3600 } });
  if (!r.ok) throw new Error(`Couldn't load the tail list (HTTP ${r.status}). Check ROSTER_URL.`);
  const data = await r.json();
  const byReg = new Map(), byHex = new Map();
  for (const a of data.aircraft || []) {
    if (!a.reg || a.status === 'Retired') continue;
    byReg.set(normReg(a.reg), a.reg);
    if (a.hex) byHex.set(String(a.hex).toLowerCase(), a.reg);
  }
  return { byReg, byHex };
}

// ── fetching ──
export async function processBatch(env) {
  const state = await readJSON(env, 'state', {});
  const job = state.job;
  if (!job) return { processed: 0 };

  const roster = await loadRoster(env);
  const board = await readJSON(env, 'board', { aircraft: {} });
  board.aircraft ||= {};
  board.checked ||= {};
  const month = pacificParts(new Date()).date.slice(0, 7);
  if (!board.usage || board.usage.month !== month) board.usage = { month, calls: 0, errors: 0 };

  // Free Workers plan: 50 outside calls per wake-up (the roster load is one), so keep 40 there.
  const budget = Math.max(1, Math.min(900, parseInt(env.SUBREQUEST_BUDGET || '40', 10) || 40));
  const gap = env.API_GAP_MS !== undefined ? Number(env.API_GAP_MS) : 1100;
  const end = Math.min(job.i + budget, job.queue.length);
  let processed = 0;

  while (job.i < end) {
    const item = job.queue[job.i];
    const res = await fetchBoard(env, item);
    board.usage.calls++;
    processed++;
    if (res.ok) {
      for (const f of res.flights) {
        const reg = (f.aircraft?.reg && roster.byReg.get(normReg(f.aircraft.reg)))
                 || (f.aircraft?.modeS && roster.byHex.get(String(f.aircraft.modeS).toLowerCase()));
        if (!reg) continue;
        const s = slim(f, item.apt, f._dir);
        if (s) job.found.push({ reg, date: item.date, f: s });
      }
      job.i++;
      job.limited = 0;
    } else {
      board.usage.errors++;
      board.lastError = { airport: item.apt, date: item.date, window: `${item.from}–${item.to}`, status: res.status, at: new Date().toISOString() };
      if (res.status === 429) {                          // rate limited or out of quota: retry next wake-up
        job.limited = (job.limited || 0) + 1;
        board.lastError.note = 'Rate limited or out of AeroDataBox quota';
        if (job.limited >= 4) {                          // still refused after an hour: give up on this run
          board.lastError.note += '. Gave up on this check after 4 tries.';
          job.failed = true;
          job.i = job.queue.length;
        }
        break;
      }
      if (res.status === 401 || res.status === 403) {   // bad key or no subscription: stop the run
        board.lastError.note = 'Check RAPIDAPI_KEY and your AeroDataBox subscription';
        job.failed = true;
        job.i = job.queue.length;
        break;
      }
      job.failed = true;                                 // anything else: skip this window, keep going
      job.i++;
    }
    if (job.i < end && gap > 0) await sleep(gap);
  }

  if (job.i >= job.queue.length) {
    // Run finished: write each covered day. A complete full run replaces the day, so swapped-out planes drop off.
    for (const date of job.dates) {
      if (!job.partial && !job.failed) {
        for (const t of Object.values(board.aircraft)) if (t.dates) delete t.dates[date];
        board.checked[date] = new Date().toISOString();
      }
    }
    for (const { reg, date, f } of job.found) {
      const day = ((board.aircraft[reg] ||= { dates: {} }).dates[date] ||= { flights: [] });
      const key = flightKey(f);
      if (!day.flights.some(x => flightKey(x) === key)) day.flights.push(f);   // SAN→LAX shows up at both airports
    }
    for (const t of Object.values(board.aircraft)) {
      for (const d of Object.values(t.dates || {})) d.flights.sort((a, b) => String(a.dep.sched).localeCompare(String(b.dep.sched)));
    }
    state.done = [...(state.done || []), job.slot].slice(-20);
    state.lastJob = { slot: job.slot, dates: job.dates, airports: job.airports, calls: job.queue.length,
      matched: job.found.length, failed: !!job.failed, started: job.started, finished: new Date().toISOString() };
    delete state.job;
  }

  // Keep today and later (Pacific)
  const today = pacificParts(new Date()).date;
  for (const [reg, t] of Object.entries(board.aircraft)) {
    for (const d of Object.keys(t.dates || {})) if (d < today) delete t.dates[d];
    if (!Object.keys(t.dates || {}).length) delete board.aircraft[reg];
  }
  for (const d of Object.keys(board.checked)) if (d < today) delete board.checked[d];
  board.updated = new Date().toISOString();
  board.next = nextRunISO(env);

  await env.BOARD.put('board', JSON.stringify(board));
  await env.BOARD.put('state', JSON.stringify(state));
  return { processed, remaining: state.job ? state.job.queue.length - state.job.i : 0, usage: board.usage };
}

async function fetchBoard(env, { apt, date, from, to }) {
  if (!env.RAPIDAPI_KEY) return { ok: false, status: 401 };
  const url = `https://${API_HOST}/flights/airports/iata/${apt}/${date}T${from}/${date}T${to}`
    + '?withLeg=true&direction=Both&withCancelled=true&withCodeshared=false&withCargo=false&withPrivate=false&withLocation=false';
  try {
    const r = await fetch(url, { headers: { 'x-rapidapi-key': env.RAPIDAPI_KEY, 'x-rapidapi-host': API_HOST } });
    if (r.status === 204 || r.status === 404) return { ok: true, flights: [] };
    if (!r.ok) return { ok: false, status: r.status };
    const data = await r.json();
    const flights = [
      ...(data.arrivals || []).map(f => ({ ...f, _dir: 'arr' })),
      ...(data.departures || []).map(f => ({ ...f, _dir: 'dep' })),
    ];
    return { ok: true, flights };
  } catch (e) {
    return { ok: false, status: 0 };
  }
}

// Keep only what the page shows, so the saved board stays small.
// `home` is the airport whose board this came from; it fills in that side if the API left it out.
export function slim(f, home, dir) {
  if (!f) return null;
  const side = (m, isHome) => {
    m ||= {};
    const a = m.airport || {};
    return {
      iata: a.iata || (isHome ? home : '') || a.icao || '',
      name: a.shortName || a.name || '',
      city: a.municipalityName || '',
      sched: m.scheduledTime?.local || null,
      rev: m.revisedTime?.local || null,
      act: m.runwayTime?.local || null,
    };
  };
  // Without withLeg the API returns only `movement` (the home side); handle both shapes.
  const depSrc = f.departure || (dir === 'dep' ? f.movement : null);
  const arrSrc = f.arrival || (dir === 'arr' ? f.movement : null);
  const dep = side(depSrc, dir === 'dep'), arr = side(arrSrc, dir === 'arr');
  if (!dep.iata && !arr.iata) return null;
  return {
    num: f.number || '', cs: f.callSign || '', status: f.status || 'Unknown',
    airline: f.airline?.name || '', dep, arr,
    socal: SOCAL.includes(dep.iata) || SOCAL.includes(arr.iata),
  };
}
const flightKey = f => `${f.num}|${f.dep.iata}|${f.arr.iata}|${f.dep.sched || f.arr.sched}`;
export const normReg = r => String(r || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ── helpers ──
export function pacificParts(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: parseInt(p.hour, 10) };
}
export function addDays(date, n) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function nextRunISO(env) {
  const hours = runPlan(env).map(r => r.hour);
  const now = new Date();
  for (let h = 1; h <= 26; h++) {
    const t = new Date(now.getTime() + h * 3600e3);
    if (hours.includes(pacificParts(t).hour)) { t.setUTCMinutes(0, 0, 0); return t.toISOString(); }
  }
  return null;
}
async function readJSON(env, key, fallback) {
  const v = await env.BOARD.get(key);
  if (!v) return fallback;
  try { return JSON.parse(v); } catch { return fallback; }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function cors() {
  return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
}
function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { ...cors(), 'Content-Type': 'application/json', ...extra } });
}
