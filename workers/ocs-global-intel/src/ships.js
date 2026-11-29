// Ships (AIS) for the SoCal map: the Ports of Los Angeles and Long Beach and the coast from
// Point Conception to the border. Source: aisstream.io, a free WebSocket service that needs
// the owner's own free key (Worker secret AISSTREAM_KEY). With no key this never runs.
//
// Each cron run listens for LISTEN_MS, merges what it heard into the 'ships' snapshot and
// drops vessels not heard from for STALE_MIN minutes. Positions are a map layer only: they
// never become items, so they never reach lists, briefs, Discovery or the AI digest.

import { getSnapshot, putSnapshot } from './store.js';
import { clip, num } from './util.js';

export const SHIP_BOX = [[32.5, -120.6], [34.6, -117.0]];   // aisstream order: [[lat, lon], [lat, lon]]
const LISTEN_MS = 20000;
const STALE_MIN = 30;
const MAX_SHIPS = 1500;

// ITU ship-type codes → a short category for the map.
export function shipCategory(type) {
  const t = num(type);
  if (t === null) return 'other';
  if (t >= 70 && t <= 79) return 'cargo';
  if (t >= 80 && t <= 89) return 'tanker';
  if (t >= 60 && t <= 69) return 'passenger';
  if (t === 30) return 'fishing';
  if (t === 31 || t === 32 || t === 52) return 'tug';
  if (t === 36 || t === 37) return 'pleasure';
  if (t === 35 || t === 55 || t === 51) return 'government';   // military, law enforcement, search and rescue
  if (t === 50 || t === 53 || t === 54 || t === 58) return 'service';
  return 'other';
}

// Fold one aisstream message into the vessel map. Exported for tests.
export function applyAisMessage(ships, msg, nowIso) {
  if (!msg || !msg.MetaData) return false;
  const m = msg.MetaData;
  const mmsi = String(m.MMSI || '').trim();
  if (!/^\d{9}$/.test(mmsi)) return false;
  const v = ships.get(mmsi) || { mmsi };
  const name = clip(String(m.ShipName || '').replace(/@+$/, '').trim(), 40);
  if (name) v.name = name;
  if (msg.MessageType === 'PositionReport' && msg.Message && msg.Message.PositionReport) {
    const p = msg.Message.PositionReport;
    const lat = num(m.latitude ?? p.Latitude), lon = num(m.longitude ?? p.Longitude);
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
    v.lat = Math.round(lat * 1e5) / 1e5; v.lon = Math.round(lon * 1e5) / 1e5;
    v.sog = num(p.Sog); v.cog = num(p.Cog);
    v.heading = num(p.TrueHeading) === 511 ? null : num(p.TrueHeading);
    v.nav = num(p.NavigationalStatus);
    v.seen = nowIso;
  } else if (msg.MessageType === 'ShipStaticData' && msg.Message && msg.Message.ShipStaticData) {
    const s = msg.Message.ShipStaticData;
    v.type = num(s.Type); v.cat = shipCategory(s.Type);
    if (s.Destination) v.dest = clip(String(s.Destination).replace(/@+$/, '').trim(), 30);
    if (s.Name && !v.name) v.name = clip(String(s.Name).replace(/@+$/, '').trim(), 40);
    if (s.Dimension) { const d = s.Dimension; const len = (num(d.A) || 0) + (num(d.B) || 0); if (len) v.len = len; }
  } else return false;
  ships.set(mmsi, v);
  return true;
}

export function pruneShips(ships, now) {
  const cutoff = now - STALE_MIN * 60e3;
  for (const [k, v] of ships) if (!v.seen || new Date(v.seen) < cutoff) ships.delete(k);
  if (ships.size > MAX_SHIPS) {
    const keep = [...ships.values()].sort((a, b) => new Date(b.seen) - new Date(a.seen)).slice(0, MAX_SHIPS);
    ships.clear(); for (const v of keep) ships.set(v.mmsi, v);
  }
  return ships;
}

function listen(key, ms, onMessage) {
  return new Promise((resolve, reject) => {
    let ws, done = false, heard = 0;
    const finish = (err) => {
      if (done) return; done = true;
      try { ws && ws.close(1000, 'done'); } catch (e) { /* already closed */ }
      err && !heard ? reject(err) : resolve(heard);
    };
    try { ws = new WebSocket('wss://stream.aisstream.io/v0/stream'); } catch (e) { reject(e); return; }
    const timer = setTimeout(() => finish(), ms);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ APIKey: key, BoundingBoxes: [SHIP_BOX], FilterMessageTypes: ['PositionReport', 'ShipStaticData'] }));
    });
    ws.addEventListener('message', (ev) => {
      try {
        const text = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data);
        const msg = JSON.parse(text);
        if (msg.error) { clearTimeout(timer); finish(new Error('aisstream: ' + clip(String(msg.error), 80))); return; }
        heard++; onMessage(msg);
      } catch (e) { /* skip a bad frame */ }
    });
    ws.addEventListener('error', () => { clearTimeout(timer); finish(new Error('aisstream connection failed')); });
    ws.addEventListener('close', () => { clearTimeout(timer); finish(heard ? null : new Error('aisstream closed with no data')); });
  });
}

export async function collectShips(env, now = Date.now(), { listenMs = LISTEN_MS, listenFn = listen } = {}) {
  const key = env.AISSTREAM_KEY;
  if (!key) return { items: [], count: 0 };
  const nowIso = new Date(now).toISOString();
  const prev = await getSnapshot(env.DB, 'ships');
  const ships = new Map(((prev && prev.data && prev.data.ships) || []).map((v) => [v.mmsi, v]));
  await listenFn(key, listenMs, (msg) => applyAisMessage(ships, msg, nowIso));
  pruneShips(ships, now);
  const list = [...ships.values()].filter((v) => v.lat !== undefined);
  await putSnapshot(env.DB, 'ships', { builtAt: nowIso, source: 'aisstream.io', ships: list }, nowIso);
  return { items: [], count: list.length };
}
