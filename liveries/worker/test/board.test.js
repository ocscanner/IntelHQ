import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { slim, runPlan, addDays, pacificParts, SOCAL } from '../src/index.js';

const roster = JSON.parse(readFileSync(new URL('../../liveries.json', import.meta.url)));
const today = pacificParts(new Date()).date;
const tomorrow = addDays(today, 1);

// In-memory stand-in for the BOARD KV namespace
function memoryKV() {
  const m = new Map();
  return { m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } };
}

// A fake AeroDataBox airport board (FIDS, withLeg=true).
// California One (N8653A) flies DEN→SNA→SJC; the Lufthansa 747 (D-ABYN, matched by hex only) lands at LAX;
// an Alaska jet flies SAN→LAX (appears on both boards); plus ordinary jets that must be ignored.
const leg = (iata, t, extra = {}) => ({ airport: { iata, shortName: iata, municipalityName: iata + ' City' }, scheduledTime: { local: t }, ...extra });
function fids(apt, date, from) {
  const am = from === '00:00';
  const arrivals = [], departures = [];
  if (apt === 'SNA' && !am) {
    arrivals.push({ number: 'WN 1234', status: 'Expected', aircraft: { reg: 'N8653A', modeS: 'ABE42C' },
      departure: leg('DEN', `${date} 12:10-07:00`), arrival: leg('SNA', `${date} 13:42-08:00`, { revisedTime: { local: `${date} 13:55-08:00` } }) });
    departures.push({ number: 'WN 88', status: 'Expected', aircraft: { reg: 'N8653A' },
      departure: leg('SNA', `${date} 14:30-08:00`), arrival: leg('SJC', `${date} 15:45-08:00`) });
    arrivals.push({ number: 'WN 9', status: 'Expected', aircraft: { reg: 'N7700A' },
      departure: leg('OAK', `${date} 13:00-08:00`), arrival: leg('SNA', `${date} 14:20-08:00`) });
  }
  if (apt === 'LAX' && am) {
    arrivals.push({ number: 'LH 456', status: 'EnRoute', aircraft: { reg: '', modeS: '3c4b2e' },
      departure: leg('FRA', `${date} 09:00+01:00`), arrival: leg('LAX', `${date} 11:30-08:00`) });
    arrivals.push({ number: 'AS 1', status: 'Expected', aircraft: { reg: 'N492AS' },
      departure: leg('SAN', `${date} 07:00-08:00`), arrival: leg('LAX', `${date} 08:00-08:00`) });
    arrivals.push({ number: 'AA 1', status: 'Expected', departure: leg('JFK', `${date} 06:00-05:00`), arrival: leg('LAX', `${date} 09:10-08:00`) }); // no aircraft yet
  }
  if (apt === 'SAN' && am) {
    departures.push({ number: 'AS 1', status: 'Expected', aircraft: { reg: 'N492AS' },
      departure: leg('SAN', `${date} 07:00-08:00`), arrival: leg('LAX', `${date} 08:00-08:00`) });
  }
  return { arrivals, departures };
}
// The test relies on matching the Lufthansa 747 by transponder code
roster.aircraft.find(a => a.reg === 'D-ABYN').hex = '3c4b2e';

let calls = [];
let reply = null;
let override = null;
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('liveries.json')) return new Response(JSON.stringify(roster));
  if (url.includes('aerodatabox')) {
    const [, apt, date, from] = url.match(/\/flights\/airports\/iata\/([A-Z]{3})\/(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)\//);
    calls.push(`${apt} ${date} ${from}`);
    assert.match(url, /withLeg=true/);
    if (reply) { const r = reply(apt, calls.length); if (r) return r; }
    if (override) { const o = override(apt, date, from); if (o) return new Response(JSON.stringify(o)); }
    return new Response(JSON.stringify(fids(apt, date, from)));
  }
  throw new Error('unexpected fetch ' + url);
};

let env;
const ctx = () => { let p; return { waitUntil: x => { p = x; }, done: () => p }; };
async function cron() { const c = ctx(); await worker.scheduled({}, env, c); await c.done(); }
const get = async path => worker.fetch(new Request('https://w' + path), env);
const state = () => JSON.parse(env.BOARD.m.get('state') || '{}');
const board = () => JSON.parse(env.BOARD.m.get('board') || '{}');

beforeEach(() => {
  calls = []; reply = null; override = null;
  env = { BOARD: memoryKV(), RAPIDAPI_KEY: 'k', ADMIN_KEY: 'pw', API_GAP_MS: 0, SUBREQUEST_BUDGET: '150', RUN_PLAN: '0:today' };
});

test('a check pulls two 12-hour boards per airport and keeps only roster tails', async () => {
  await cron();
  assert.equal(calls.length, SOCAL.length * 2);
  const b = board();
  assert.deepEqual(Object.keys(b.aircraft).sort(), ['D-ABYN', 'N492AS', 'N8653A']);
  const ca = b.aircraft.N8653A.dates[today].flights;
  assert.deepEqual(ca.map(f => `${f.dep.iata}-${f.arr.iata}`), ['DEN-SNA', 'SNA-SJC']);
  assert.equal(ca[0].arr.rev, `${today} 13:55-08:00`);
  assert.ok(b.checked[today]);
  await cron();
  assert.equal(calls.length, SOCAL.length * 2, 'nothing more until the next planned time');
});

test('a jet with no tail number on the board is matched by its transponder code', async () => {
  await cron();
  const lh = board().aircraft['D-ABYN'].dates[today].flights;
  assert.equal(lh.length, 1);
  assert.equal(lh[0].dep.iata, 'FRA');
});

test('a flight between two SoCal airports is saved once', async () => {
  await cron();
  assert.equal(board().aircraft.N492AS.dates[today].flights.length, 1);
});

test('"both" covers today and tomorrow; a new full run replaces the day so swapped planes drop off', async () => {
  env.RUN_PLAN = '0:both';
  await cron();
  assert.equal(calls.length, SOCAL.length * 4);
  assert.ok(board().aircraft.N8653A.dates[tomorrow]);
  // Next run: California One has been swapped off its SNA flights
  env.BOARD.m.set('state', JSON.stringify({ done: [] }));
  override = apt => apt === 'SNA' ? { arrivals: [], departures: [] } : null;
  await cron();
  assert.equal(board().aircraft.N8653A, undefined);
  assert.ok(board().aircraft.N492AS.dates[tomorrow]);
});

test('free plan: a check runs in batches across wake-ups and writes when done', async () => {
  env.RUN_PLAN = '0:both'; env.SUBREQUEST_BUDGET = '20';
  await cron();
  assert.equal(calls.length, 20);
  assert.equal(board().aircraft.N8653A, undefined, 'nothing written until the run finishes');
  await cron();
  assert.equal(calls.length, 28);
  assert.ok(board().aircraft.N8653A.dates[tomorrow]);
});

test('a test run with fewer airports adds flights but does not mark the day checked', async () => {
  const r = await (await get('/run?key=pw&airports=SNA')).json();
  assert.equal(r.started.calls, 2);
  assert.ok(board().aircraft.N8653A);
  assert.equal(board().checked[today], undefined);
});

test('rate limiting pauses and retries the same window; gives up after 4 tries', async () => {
  reply = (apt, n) => n === 3 ? new Response('', { status: 429 }) : null;
  await cron();
  assert.equal(calls.length, 3);
  assert.equal(state().job.i, 2);
  await cron();
  assert.equal(calls[3], calls[2], 'retries the window that was refused');

  calls = []; env.BOARD = memoryKV();
  reply = () => new Response('', { status: 429 });
  for (let i = 0; i < 5; i++) await cron();
  assert.equal(calls.length, 4);
  assert.equal(state().job, undefined);
  assert.match(board().lastError.note, /Gave up/);
  assert.equal(board().checked[today], undefined, 'a failed run does not mark the day checked');
});

test('a bad key stops the run right away', async () => {
  reply = () => new Response('', { status: 403 });
  await cron();
  assert.equal(calls.length, 1);
  assert.match(board().lastError.note, /RAPIDAPI_KEY/);
});

test('routes: /board is public, admin routes need the key', async () => {
  assert.equal((await get('/board')).status, 200);
  assert.deepEqual(await (await get('/board')).json(), { updated: null, checked: {}, aircraft: {} });
  assert.equal((await get('/status')).status, 404);
  assert.equal((await get('/run?key=wrong')).status, 404);
  delete env.ADMIN_KEY;
  assert.equal((await get('/status?key=')).status, 404, 'admin routes off until ADMIN_KEY is set');
  env.ADMIN_KEY = 'pw';
  assert.equal((await (await get('/status?key=pw')).json()).tails, 0);
  assert.equal((await get('/board')).headers.get('Access-Control-Allow-Origin'), '*');
});

test('saved flights keep only what the page needs, and fill in the home airport', () => {
  const s = slim({ number: 'WN 5', status: 'Expected', airline: { name: 'Southwest' },
    departure: { scheduledTime: { local: '2026-11-30 10:00-08:00' } },
    arrival: { airport: { iata: 'PHX', shortName: 'Phoenix', municipalityName: 'Phoenix' }, scheduledTime: { local: '2026-11-30 12:00-07:00' } } }, 'BUR', 'dep');
  assert.equal(s.dep.iata, 'BUR');
  assert.equal(s.arr.city, 'Phoenix');
  assert.equal(s.socal, true);
  const m = slim({ number: 'X', movement: { airport: { iata: 'ONT' }, scheduledTime: { local: 't' } } }, 'ONT', 'arr');
  assert.equal(m.arr.iata, 'ONT');
});

test('run plan parsing', () => {
  assert.deepEqual(runPlan({}), [{ hour: 6, day: 'today' }, { hour: 18, day: 'both' }]);
  assert.deepEqual(runPlan({ RUN_PLAN: '18:tomorrow' }), [{ hour: 18, day: 'tomorrow' }]);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});
