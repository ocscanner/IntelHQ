import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEdition, publicEdition, dueSlot, maybeEdition, editionView, nextEdition, slots } from '../src/edition.js';
import worker from '../src/index.js';

function memoryKV() { const m = new Map(); return { m, get: async k => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; }
const tails = [
  { reg: 'N8710M', livery: 'Imua One', airline: 'Southwest', type: 'Boeing 737 MAX 8', category: 'State / tribute', hex: 'abfc71' },
  { reg: 'N522DZ', livery: 'LA28 Olympics', airline: 'Delta', type: 'Airbus A350-900', category: 'Sports', hex: 'a6d3c1' },
  { reg: 'N208HA', livery: 'Moana 2', airline: 'Hawaiian', type: 'Airbus A321neo', category: 'Disney / entertainment', hex: 'a1b2c3', status: 'Verify' },
  { reg: 'N8653A', livery: 'California One', airline: 'Southwest', type: 'Boeing 737-800', category: 'State flag', hex: 'abcdef' },
  { reg: 'N917NN', livery: 'AirCal heritage', airline: 'American', type: 'Boeing 737-800', category: 'Heritage', hex: 'c0ffee' },
];
// 6:05 AM Pacific on Dec 24 = 14:05 UTC
const now = new Date('2026-12-24T14:05:00Z');
const visits = {
  '2026-12-23': [
    // parked last night at SAN, transponder off since (not in live): overnight
    { reg: 'N8710M', apt: 'SAN', groundFrom: '2026-12-24T05:41:00Z', groundTo: '2026-12-24T06:30:00Z' },
    // left LAX last night: closed, not parked
    { reg: 'N917NN', apt: 'LAX', groundFrom: '2026-12-24T03:00:00Z', groundTo: '2026-12-24T04:00:00Z', closed: true, outFlight: 'AAL1', departedSeen: '2026-12-24T04:20:00Z', to: 'PHX' },
    // parked at LAX but seen flying since: not parked
    { reg: 'N208HA', apt: 'LAX', groundFrom: '2026-12-24T02:00:00Z', groundTo: '2026-12-24T03:00:00Z' },
  ],
  '2026-12-24': [
    // arrived at LAX this morning and seen on the ground now
    { reg: 'N522DZ', apt: 'LAX', inFlight: 'DAL7', from: 'NRT', groundFrom: '2026-12-24T13:40:00Z', groundTo: '2026-12-24T14:00:00Z' },
    // inbound to SNA
    { reg: 'N8653A', apt: 'SNA', inFlight: 'SWA100', from: 'DEN', eta: '2026-12-24T14:35:00Z' },
  ],
};
const live = { updated: '2026-12-24T14:00:00Z', source: 'radar', aircraft: [
  { reg: 'N522DZ', status: 'ground', apt: 'LAX', flight: 'DAL7' },
  { reg: 'N208HA', status: 'elsewhere', apt: null, flight: 'HAL20' },
  { reg: 'N8653A', status: 'inbound', apt: 'SNA', flight: 'SWA100', route: { from: 'DEN', fromCity: 'Denver' }, eta: '2026-12-24T14:35:00Z', dist: 60 },
] };

test('parked includes an overnight plane with its transponder off, skips closed and flown-since visits', () => {
  const ed = buildEdition({ now, slot: { slot: 'morning', hour: 6 }, live, visits, tails });
  const p = Object.fromEntries(ed.parked.map(x => [x.reg, x]));
  assert.deepEqual(Object.keys(p).sort(), ['N522DZ', 'N8710M']);
  assert.equal(p.N8710M.overnight, true);
  assert.equal(p.N8710M.seenNow, false);
  assert.equal(p.N8710M.livery, 'Imua One');
  assert.equal(p.N8710M.hex, 'abfc71');
  assert.equal(p.N522DZ.overnight, false);
  assert.equal(p.N522DZ.from, 'NRT');
  assert.equal(ed.inbound.length, 1);
  assert.equal(ed.inbound[0].fromCity, 'Denver');
  assert.equal(ed.seen.length, 2);
  assert.equal(ed.counts.parked, 2);
  assert.equal(ed.date, '2026-12-24');
});

test('a parked plane last seen over 18 hours ago drops off', () => {
  const later = new Date('2026-12-25T01:00:00Z');
  const ed = buildEdition({ now: later, slot: { slot: 'afternoon', hour: 15 }, live: { aircraft: [] }, visits, tails });
  assert.ok(!ed.parked.some(x => x.reg === 'N8710M'));
});

test('unconfirmed paint is flagged', () => {
  const ed = buildEdition({ now, slot: { slot: 'morning', hour: 6 }, live: { aircraft: [] }, visits: { '2026-12-24': [{ reg: 'N208HA', apt: 'LGB', groundFrom: '2026-12-24T13:00:00Z', groundTo: '2026-12-24T14:00:00Z' }] }, tails });
  assert.equal(ed.parked[0].unconfirmed, true);
});

test('slots and due times: 6 AM morning, 3 PM afternoon, once each', () => {
  const env = {};
  assert.deepEqual(slots(env).map(s => s.slot), ['morning', 'afternoon']);
  assert.equal(dueSlot(env, new Date('2026-12-24T13:55:00Z'), {}), null);                  // 5:55 AM: nothing yet
  assert.equal(dueSlot(env, now, {}).slot, 'morning');                                     // 6:05 AM
  assert.equal(dueSlot(env, now, { '2026-12-24': { morning: {} } }), null);                // already made
  assert.equal(dueSlot(env, new Date('2026-12-24T23:10:00Z'), { '2026-12-24': { morning: {} } }).slot, 'afternoon'); // 3:10 PM
  assert.equal(dueSlot(env, new Date('2026-12-25T07:00:00Z'), {}), null);                  // 11 PM: too late for the 3 PM one
  assert.deepEqual(nextEdition(env, new Date('2026-12-25T02:00:00Z')), { date: '2026-12-25', slot: 'morning', hour: 6 }); // 6 PM → tomorrow
});

test('maybeEdition stores the edition once; /edition serves it publicly', async () => {
  const env = { BOARD: memoryKV() };
  const ed = await maybeEdition(env, { now, live, visits, tails });
  assert.equal(ed.slot, 'morning');
  assert.equal(await maybeEdition(env, { now: new Date(now.getTime() + 600e3), live, visits, tails }), null);
  const r = await worker.fetch(new Request('https://w/edition'), env, {});
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
  const j = await r.json();
  assert.equal(j.edition.slot, 'morning');
  assert.equal(j.edition.parked.length, 2);
  const listed = await editionView(env, new URL('https://w/edition?list=1'));
  assert.deepEqual(listed.editions['2026-12-24'], ['morning']);
  const one = await editionView(env, new URL('https://w/edition?date=2026-12-24&slot=morning'));
  assert.equal(one.edition.generatedAt, ed.generatedAt);
});

test('not parked if it was logged somewhere else afterwards (Louisiana One, Dec 28)', () => {
  const v = {
    '2026-12-27': [{ reg: 'N8710M', apt: 'SAN', groundFrom: '2026-12-28T05:17:24Z', groundTo: '2026-12-28T05:52:21Z', lastAt: '2026-12-28T05:52:21Z' }],
    '2026-12-28': [{ reg: 'N8710M', apt: 'LAX', outFlight: 'SWA3412', to: 'OAK', departedSeen: '2026-12-28T14:51:56Z', closed: true, lastAt: '2026-12-28T14:51:56Z' }],
  };
  const ed = buildEdition({ now: new Date('2026-12-28T23:03:00Z'), slot: { slot: 'afternoon', hour: 15 }, live: { aircraft: [] }, visits: v, tails });
  assert.equal(ed.parked.length, 0);
});

test('the public edition leaves out route data unless PUBLIC_ROUTES is on', () => {
  const ed = buildEdition({ now, slot: { slot: 'morning', hour: 6 }, live, visits, tails });
  const pub = publicEdition({}, ed);
  assert.equal(pub.parked.length, ed.parked.length);
  assert.deepEqual(pub.inbound, []);
  assert.deepEqual(pub.seen.map(x => x.reg), ['N522DZ']);
  assert.ok(!/NRT|DEN|Denver|"eta"/.test(JSON.stringify(pub)));
  assert.equal(publicEdition({ PUBLIC_ROUTES: '1' }, ed), ed);
  assert.equal(publicEdition({}, null), null);
});
