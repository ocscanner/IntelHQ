import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { liveTick, liveView, plausible, AIRPORTS, SWEEP, nm } from '../src/live.js';

const roster = [
  { reg: 'N8653A', hex: 'abe42c', airline: 'Southwest', livery: 'California One' },
  { reg: 'N8710M', hex: 'abfc71', airline: 'Southwest', livery: 'Imua One' },
  { reg: 'N917NN', hex: 'acae2e', airline: 'American', livery: 'AirCal' },
  { reg: 'N8690A', hex: 'abf29f', airline: 'Southwest', livery: 'Colorado One' },
  { reg: 'N492AS', hex: 'a61797', airline: 'Alaska', livery: 'UNCF' },
  { reg: 'D-ABPU', hex: null, airline: 'Lufthansa', livery: '100 Years' },
];
const ap = (iata, city, lat, lon) => ({ iata_code: iata, municipality: city, latitude: lat, longitude: lon });
const ROUTES = {
  SWA100: { origin: ap('DEN', 'Denver', 39.86, -104.67), destination: ap('SNA', 'Santa Ana', 33.6757, -117.8682) },
  AAL200: { origin: ap('LAX', 'Los Angeles', 33.9425, -118.4081), destination: ap('PHX', 'Phoenix', 33.43, -112.01) },
  SWA300: { origin: ap('LAS', 'Las Vegas', 36.08, -115.15), destination: ap('LIH', 'Lihue', 21.98, -159.34) },
  ASA400: { origin: ap('SEA', 'Seattle', 47.45, -122.31), destination: ap('BOS', 'Boston', 42.36, -71.01) }, // wrong for its position
};
// Where each plane is in the fake feed
let feed;
const baseFeed = () => [
  { hex: 'abe42c', flight: 'SWA100  ', lat: 34.5, lon: -115.5, alt_baro: 24000, gs: 420, seen: 1 },   // DEN→SNA, ~125 nm out
  { hex: 'abfc71', flight: 'SWA555', lat: 32.7310, lon: -117.1892, alt_baro: 'ground', gs: 0, seen: 2 }, // on the ground at SAN
  { hex: 'acae2e', flight: 'AAL200', lat: 33.80, lon: -116.9, alt_baro: 18000, gs: 380, seen: 0 },       // LAX→PHX, just left
  { hex: 'abf29f', flight: 'SWA300', lat: 34.38, lon: -114.69, alt_baro: 32000, gs: 450, seen: 0 },     // LAS→LIH, overhead-ish but not SoCal-bound
  { hex: 'a61797', flight: 'ASA400', lat: 33.55, lon: -117.75, alt_baro: 9000, gs: 300, seen: 0 },        // route doesn't fit: ignored
];
let calls;
globalThis.fetch = async (url) => {
  url = String(url); calls.push(url);
  if (url.includes('liveries.json')) return new Response(JSON.stringify({ aircraft: roster }));
  if (url.includes('api.adsb.lol/v2/hex/')) {
    const want = url.split('/hex/')[1].split(',');
    return new Response(JSON.stringify({ ac: feed.filter(a => want.includes(a.hex)) }));
  }
  if (url.includes('api.adsb.lol/v2/lat/')) {   // SoCal sweep: nearby planes plus strangers
    return new Response(JSON.stringify({ ac: [...feed.filter(a => nm(a.lat, a.lon, SWEEP.lat, SWEEP.lon) <= SWEEP.nm), { hex: 'aaaaaa', lat: 33.6, lon: -117.9, alt_baro: 5000, gs: 200 }] }));
  }
  if (url.includes('api.adsb.lol/v2/reg/D-ABPU')) return new Response(JSON.stringify({ ac: [{ hex: '3c4b40' }] }));
  if (url.includes('adsbdb.com/v0/callsign/')) {
    const cs = decodeURIComponent(url.split('/callsign/')[1]);
    return ROUTES[cs] ? new Response(JSON.stringify({ response: { flightroute: ROUTES[cs] } })) : new Response('{"response":"unknown callsign"}', { status: 404 });
  }
  if (url.includes('cdn-cgi/trace')) return new Response('colo=LAX\n');
  throw new Error('unexpected fetch ' + url);
};
function memoryKV() { const m = new Map(); return { m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; }
let env;
const kv = k => JSON.parse(env.BOARD.m.get(k) || 'null');
beforeEach(() => { calls = []; feed = baseFeed(); env = { BOARD: memoryKV() }; });

test('one adsb.lol request covers every roster tail that has a hex code', async () => {
  await liveTick(env, roster);
  const adsb = calls.filter(u => u.includes('api.adsb.lol/v2/hex/'));
  assert.equal(adsb.length, 1);
  assert.equal(adsb[0].split('/hex/')[1].split(',').length, 5);
});

test('works out inbound with an ETA, on the ground, just left, and elsewhere', async () => {
  const now = new Date('2026-12-23T20:00:00Z');
  await liveTick(env, roster, now);
  const live = kv('live');
  const by = Object.fromEntries(live.aircraft.map(a => [a.reg, a]));
  assert.equal(by.N8653A.status, 'inbound');
  assert.equal(by.N8653A.apt, 'SNA');
  assert.equal(by.N8653A.route.from, 'DEN');
  const etaMin = (new Date(by.N8653A.eta) - now) / 60000;
  assert.ok(etaMin > 15 && etaMin < 35, `ETA ${etaMin} min`);
  assert.equal(by.N8710M.status, 'ground');
  assert.equal(by.N8710M.apt, 'SAN');
  assert.equal(by.N917NN.status, 'departed');
  assert.equal(by.N917NN.apt, 'LAX');
  assert.equal(by.N8690A.status, 'elsewhere');
  assert.equal(by.N8690A.route.to, 'LIH');
  assert.equal(by.N492AS.route, null, 'a route that does not fit the position is dropped');
  assert.equal(by.N492AS.status, 'nearby', 'still shown as in the area');
});

test('routes are looked up once per callsign and cached', async () => {
  await liveTick(env, roster);
  await liveTick(env, roster);
  assert.equal(calls.filter(u => u.includes('/callsign/SWA100')).length, 1);
});

test('visit log: one entry per stop, from inbound through departure', async () => {
  const t0 = new Date('2026-12-23T20:00:00Z');
  await liveTick(env, roster, t0);
  // 30 min later California One is on the ground at SNA
  feed = baseFeed(); feed[0] = { hex: 'abe42c', flight: 'SWA100', lat: 33.676, lon: -117.868, alt_baro: 'ground', gs: 5, seen: 1 };
  await liveTick(env, roster, new Date(t0.getTime() + 30 * 60e3));
  // Then it leaves on SWA77 to Phoenix, seen on two runs
  ROUTES.SWA77 = { origin: ap('SNA', 'Santa Ana', 33.6757, -117.8682), destination: ap('PHX', 'Phoenix', 33.43, -112.01) };
  feed[0] = { hex: 'abe42c', flight: 'SWA77', lat: 33.6, lon: -116.5, alt_baro: 20000, gs: 400, seen: 0 };
  await liveTick(env, roster, new Date(t0.getTime() + 75 * 60e3));
  await liveTick(env, roster, new Date(t0.getTime() + 80 * 60e3));
  const day = kv('visits')['2026-12-23'].filter(v => v.reg === 'N8653A');
  assert.equal(day.length, 1);
  assert.equal(day[0].apt, 'SNA');
  assert.equal(day[0].from, 'DEN');
  assert.equal(day[0].inFlight, 'SWA100');
  assert.ok(day[0].groundFrom);
  assert.equal(day[0].outFlight, 'SWA77');
  assert.equal(day[0].to, 'PHX');
  assert.equal(kv('lastseen').N8653A.apt, 'SNA');
});

test('fills in a missing hex code and tracks that tail from then on', async () => {
  await liveTick(env, roster);
  assert.equal(kv('hexes')['D-ABPU'], '3c4b40');
  calls = [];
  await liveTick(env, roster, new Date(Date.now() + 31 * 60e3));   // next worldwide lookup is due after 30 minutes
  assert.ok(calls.find(u => u.includes('api.adsb.lol/v2/hex/')).includes('3c4b40'));
});

test('worldwide lookup runs at most every 30 minutes and backs off an hour after a refusal; outside positions carry over', async () => {
  const t0 = new Date('2026-12-23T20:00:00Z');
  await liveTick(env, roster, t0);
  const world = () => calls.filter(u => u.includes('/v2/hex/')).length;
  assert.equal(world(), 1);
  await liveTick(env, roster, new Date(t0.getTime() + 5 * 60e3));
  assert.equal(world(), 1, 'not again after 5 minutes');
  assert.ok(kv('live').aircraft.some(a => a.reg === 'N8653A' || a.status === 'elsewhere' && a.asOf), 'outside planes carried over with asOf');
  const saved = globalThis.fetch;
  globalThis.fetch = async (u) => /\/v2\/hex\//.test(String(u)) ? (calls.push(String(u)), new Response('', { status: 429 })) : saved(u);
  await liveTick(env, roster, new Date(t0.getTime() + 31 * 60e3));
  const after429 = world();
  await liveTick(env, roster, new Date(t0.getTime() + 62 * 60e3));
  assert.equal(world(), after429, 'backs off for an hour after a 429');
  globalThis.fetch = saved;
  await liveTick(env, roster, new Date(t0.getTime() + 92 * 60e3));
  assert.equal(world(), after429 + 1, 'tries again after the hour');
});

test('an empty sweep from the radar Worker counts as a failure and the next source is tried', async () => {
  env.RADAR = { fetch: async () => new Response(JSON.stringify({ ac: [], msg: 'All APIs unavailable' })) };
  const r = await liveTick(env, roster);
  assert.equal(r.sweep, 'adsb.lol');
  assert.ok(r.partial.some(x => /SoCal radar empty \(All APIs unavailable\)/.test(x)));
  assert.ok(r.sweepTotal > 0);
});

test('uses the radar Worker for the sweep when the RADAR binding is there', async () => {
  const seen = [];
  env.RADAR = { fetch: async req => { seen.push(req.url); return new Response(JSON.stringify({ ac: feed })); } };
  const r = await liveTick(env, roster);
  assert.equal(r.sweep, 'radar');
  assert.match(seen[0], /\/flights\?lat=33\.55&lon=-117\.6&dist=250/);
  assert.ok(!calls.some(u => u.includes('/v2/lat/')), 'no direct sweep request');
});

test('worldwide lookup refused (429) but the SoCal sweep answers: SoCal planes still show, run is ok', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async (u) => /\/v2\/hex\//.test(String(u)) ? new Response('', { status: 429 }) : saved(u);
  const r = await liveTick(env, roster, new Date('2026-12-23T20:00:00Z'));
  globalThis.fetch = saved;
  assert.equal(r.ok, true);
  assert.equal(r.sweep, 'adsb.lol');
  assert.equal(r.worldwide, null);
  const live = kv('live');
  const regs = live.aircraft.map(a => a.reg).sort();
  const expected = feed.filter(a => nm(a.lat, a.lon, SWEEP.lat, SWEEP.lon) <= SWEEP.nm).length;
  assert.equal(live.aircraft.length, expected, 'only roster tails from the sweep, no strangers');
  assert.ok(!live.aircraft.some(a => a.hex === 'aaaaaa'));
  assert.ok(regs.includes('N8710M'));
  assert.ok(r.partial.some(x => /worldwide adsb\.lol HTTP 429/.test(x)));
});

test('radar Worker answered from a source that bars public use: not used, adsb.lol is asked directly', async () => {
  env.RADAR = { fetch: async () => new Response(JSON.stringify({ ac: feed }), { headers: { 'X-Source': 'api.airplanes.live' } }) };
  const r = await liveTick(env, roster);
  assert.equal(r.sweep, 'adsb.lol');
  assert.ok(r.partial.some(x => /radar answered from api\.airplanes\.live/.test(x)));
  assert.equal(kv('live').aircraft.length, 5);
});

test('sweep down but worldwide answers: run is ok from the worldwide lookup', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async (u) => /\/v2\/lat\//.test(String(u)) ? new Response('', { status: 503 }) : saved(u);
  const r = await liveTick(env, roster);
  globalThis.fetch = saved;
  assert.equal(r.ok, true);
  assert.equal(r.sweep, null);
  assert.equal(r.worldwide, 'adsb.lol');
  assert.equal(kv('live').aircraft.length, 5);
});

test('if every source is down, the last good data stays and the error is noted; a first failed run is still visible', async () => {
  const saved = globalThis.fetch;
  const down = async (u) => /api\.adsb\.lol/.test(String(u)) ? new Response('', { status: 503 }) : saved(u);
  globalThis.fetch = down;
  await liveTick(env, roster);
  assert.equal(kv('live').updated, null);
  assert.match(kv('live').error, /SoCal adsb\.lol HTTP 503; worldwide adsb\.lol HTTP 503/);
  globalThis.fetch = saved;
  const t0 = Date.now();
  await liveTick(env, roster, new Date(t0));
  globalThis.fetch = down;
  let r = await liveTick(env, roster, new Date(t0 + 5 * 60e3));
  assert.equal(r.ok, false);
  assert.equal(kv('live').error, undefined, 'one failure with fresh data: not marked down');
  r = await liveTick(env, roster, new Date(t0 + 26 * 60e3));
  globalThis.fetch = saved;
  assert.equal(r.ok, false);
  assert.equal(kv('live').aircraft.length, 5);
  assert.match(kv('live').error, /503/);
});

test('every run records how it went, even when the roster cannot load', async () => {
  const { liveRun } = await import('../src/live.js');
  await liveRun(env, async () => { throw new Error('Couldn\'t load the tail list (HTTP 404)'); });
  assert.equal(kv('liverun').ok, false);
  assert.match(kv('liverun').error, /404/);
  await liveRun(env, async () => roster);
  assert.equal(kv('liverun').ok, true);
  assert.equal(kv('liverun').source, 'adsb.lol');
  assert.equal(kv('liverun').history.length, 2);
  assert.equal(kv('liverun').history[0].ok, true);
  assert.ok((await liveView(env)).lastRun.at);
});

test('GET /live is public and the scheduled run does the live check with no AeroDataBox key', async () => {
  env.ROSTER_URL = 'https://raw.example/liveries.json';
  env.LIVE_ON_SCHEDULE = '1';
  let p; await worker.scheduled({}, env, { waitUntil: x => { p = x; } }); await p;
  assert.ok(!calls.some(u => u.includes('aerodatabox')), 'no AeroDataBox calls without a key');
  const r = await worker.fetch(new Request('https://w/live'), env);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.aircraft.length, 5);
  assert.ok(j.visits);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
});

test('plausibility check', () => {
  const r = { from: { lat: 39.86, lon: -104.67 }, to: { lat: AIRPORTS.SNA.lat, lon: AIRPORTS.SNA.lon } };
  assert.equal(plausible(r, 36.5, -111), true);
  assert.equal(plausible(r, 47, -122), false);
});

test('GET /live starts a check when the last good update is over 9 minutes old, and only then', async () => {
  env.ROSTER_URL = 'https://raw.example/liveries.json';
  const waits = [];
  const ctx = { waitUntil: p => waits.push(p) };
  await worker.fetch(new Request('https://w/live'), env, ctx);
  assert.equal(waits.length, 1);
  await Promise.all(waits);
  assert.equal(kv('liverun').ok, true);
  await worker.fetch(new Request('https://w/live'), env, ctx);
  await worker.fetch(new Request('https://w/live'), env, ctx);
  assert.equal(waits.length, 1, 'no extra checks while the last one is fresh');
  const j = await (await worker.fetch(new Request('https://w/live'), env, ctx)).json();
  assert.equal(j.aircraft.length, 5);
});

test('the Cloudflare schedule does not run the live check unless LIVE_ON_SCHEDULE is set', async () => {
  env.ROSTER_URL = 'https://raw.example/liveries.json';
  let p; await worker.scheduled({}, env, { waitUntil: x => { p = x; } }); await p;
  assert.equal(kv('liverun'), null);
  assert.ok(!calls.some(u => u.includes('adsb')));
});

test('positions are only ever asked of adsb.lol', async () => {
  await liveTick(env, roster);
  assert.deepEqual([...new Set(calls.map(u => new URL(u).hostname))].sort(), ['api.adsb.lol', 'api.adsbdb.com']);
});

test('a parked plane seen flying is closed out, across midnight and without a known route', async () => {
  const at = h => new Date(Date.parse('2026-12-28T05:17:00Z') + h * 3600e3);   // 9:17 PM Pacific, Dec 27
  feed = [{ hex: 'abe42c', flight: 'SWA1561', lat: 32.7310, lon: -117.1892, alt_baro: 'ground', gs: 0, seen: 1 }];
  await liveTick(env, roster, at(0));
  feed = [{ hex: 'abe42c', flight: 'SWA9999', lat: 35.5, lon: -119.5, alt_baro: 30000, gs: 430, seen: 1 }];
  await liveTick(env, roster, at(9.5));                                        // 6:47 AM, Dec 28
  const v = kv('visits')['2026-12-27'].find(x => x.reg === 'N8653A');
  assert.equal(v.closed, true);
  assert.equal(v.outFlight, 'SWA9999');
});
