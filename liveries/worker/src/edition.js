/**
 * Twice-daily editions for the public OC Scanner page (ocscanner.media/liveries).
 *
 * The live board changes every 10 minutes; the public page shows a snapshot instead, taken by the
 * first successful live check after each edition time (default 6 AM and 3 PM Pacific, EDITION_HOURS).
 *
 * An edition lists:
 *   - parked:  special liveries sitting at a SoCal airport, from the visit log. Parked planes often
 *              switch their transponders off, so a plane last seen on the ground at a SoCal airport
 *              (and not seen leaving or flying elsewhere since) still counts, for up to 18 hours.
 *              `overnight` = it was parked before midnight.
 *   - inbound: heading to a SoCal airport right now, with an arrival estimate.
 *   - seen:    every SoCal stop logged today so far (arrived / on the ground / left).
 */

const TZ = 'America/Los_Angeles';
const PARKED_MAX_H = 18;
const KEEP_DAYS = 14;
const LATE_H = 6;           // an edition can still be made up to 6 hours after its time (checks were down)

const pacificDate = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const pacificHour = d => Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(d));
function addDays(date, n) { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

// Slots from EDITION_HOURS ("6,15"): the first is "morning", the next "afternoon", any more "evening".
export function slots(env) {
  const hours = String(env.EDITION_HOURS || '6,15').split(',').map(Number).filter(h => h >= 0 && h < 24).sort((a, b) => a - b);
  const names = ['morning', 'afternoon', 'evening', 'night'];
  return hours.map((h, i) => ({ slot: names[i] || `edition${i + 1}`, hour: h }));
}

// The slot due now, if its edition hasn't been made today.
export function dueSlot(env, now, made) {
  const h = pacificHour(now), today = pacificDate(now);
  const past = slots(env).filter(s => h >= s.hour);
  const s = past[past.length - 1];
  if (!s || (made[today] && made[today][s.slot])) return null;
  if (h >= s.hour + LATE_H) return null;          // too late for this one: wait for the next

  return s;
}

function detail(tail) {
  if (!tail) return {};
  const out = { livery: tail.livery, airline: tail.airline, type: tail.type, category: tail.category, paint: tail.paint, hex: tail.hex || null };
  if (tail.status === 'Verify') out.unconfirmed = true;
  return out;
}

export function buildEdition({ now, slot, live, visits, tails }) {
  const t = now.getTime(), today = pacificDate(now), yesterday = addDays(today, -1);
  const byReg = new Map(tails.map(a => [a.reg, a]));
  const liveByReg = new Map((live.aircraft || []).map(a => [a.reg, a]));

  // Parked: the latest open visit with time on the ground, per tail
  const parked = [];
  const latest = new Map();
  for (const d of [yesterday, today]) for (const v of visits[d] || []) {
    if (!v.groundFrom || v.closed) continue;
    const prev = latest.get(v.reg);
    if (!prev || Date.parse(v.groundTo) > Date.parse(prev.v.groundTo)) latest.set(v.reg, { v, d });
  }
  for (const [reg, { v, d }] of latest) {
    const now_ = liveByReg.get(reg);
    if (now_ && now_.status !== 'ground') continue;                  // seen flying since: not parked
    if (now_ && now_.status === 'ground' && now_.apt !== v.apt) continue;
    if (t - Date.parse(v.groundTo) > PARKED_MAX_H * 3600e3) continue;
    // Logged anywhere else since: it left, even if nobody saw it go
    if ([yesterday, today].some(x => (visits[x] || []).some(o => o !== v && o.reg === reg && Date.parse(o.lastAt || o.departedSeen || o.groundTo || 0) > Date.parse(v.groundTo)))) continue;
    const since = v.groundFrom;
    parked.push({ reg, apt: v.apt, since, lastSeen: v.groundTo, seenNow: !!now_,
      overnight: pacificDate(new Date(since)) < today, inFlight: v.inFlight || null, from: v.from || null, ...detail(byReg.get(reg)) });
  }
  parked.sort((a, b) => a.apt.localeCompare(b.apt) || Date.parse(a.since) - Date.parse(b.since));

  // Heading in now
  const inbound = (live.aircraft || []).filter(a => a.status === 'inbound').map(a => ({
    reg: a.reg, apt: a.apt, flight: a.flight, from: a.route && a.route.from, fromCity: a.route && a.route.fromCity,
    eta: a.eta, dist: a.dist ?? null, ...detail(byReg.get(a.reg)),
  })).sort((a, b) => Date.parse(a.eta || 0) - Date.parse(b.eta || 0));

  // Seen today: every logged stop
  const seen = (visits[today] || []).map(v => ({
    reg: v.reg, apt: v.apt, arrived: v.groundFrom || null, eta: v.groundFrom ? null : (v.eta || null), left: v.departedSeen || null,
    from: v.from || null, to: v.to || null, inFlight: v.inFlight || null, outFlight: v.outFlight || null, ...detail(byReg.get(v.reg)),
  })).sort((a, b) => Date.parse(a.arrived || a.eta || a.left || 0) - Date.parse(b.arrived || b.eta || b.left || 0));

  return {
    date: today, slot: slot.slot, hour: slot.hour, generatedAt: now.toISOString(), dataAsOf: live.updated,
    parked, inbound, seen, counts: { parked: parked.length, inbound: inbound.length, seen: new Set(seen.map(s => s.reg)).size },
    sources: { positions: live.source || null },
  };
}

// Called after each successful live check. Makes the edition that's due, if any.
export async function maybeEdition(env, { now, live, visits, tails }) {
  const made = JSON.parse(await env.BOARD.get('editions') || '{}');
  const s = dueSlot(env, now, made);
  if (!s) return null;
  const ed = buildEdition({ now, slot: s, live, visits, tails });
  const today = pacificDate(now);
  (made[today] ||= {})[s.slot] = ed;
  for (const d of Object.keys(made)) if (d < addDays(today, -KEEP_DAYS)) delete made[d];
  await env.BOARD.put('editions', JSON.stringify(made));
  await env.BOARD.put('edition', JSON.stringify(ed));
  return ed;
}

// What the public page may show. Origins, destinations and "heading in" come from adsbdb's route data, which can't be
// republished without its author's permission (David J Taylor, Edinburgh). With permission, set PUBLIC_ROUTES = "1"
// in wrangler.toml and credit him on the page. Applied when served, so it covers stored editions too.
export function publicEdition(env, ed) {
  if (!ed || env.PUBLIC_ROUTES === '1') return ed;
  const plain = ({ from, fromCity, to, eta, ...x }) => x;
  const seen = (ed.seen || []).filter(v => v.arrived).map(plain);
  return { ...ed, parked: (ed.parked || []).map(plain), inbound: [], seen,
    counts: { ...ed.counts, inbound: 0, seen: new Set(seen.map(s => s.reg)).size } };
}

// GET /edition (latest), /edition?date=2026-12-24&slot=morning, /edition?list=1 (what exists)
export async function editionView(env, url) {
  const made = JSON.parse(await env.BOARD.get('editions') || '{}');
  if (url.searchParams.get('list')) return { editions: Object.fromEntries(Object.entries(made).map(([d, x]) => [d, Object.keys(x)])), slots: slots(env) };
  const date = url.searchParams.get('date'), slot = url.searchParams.get('slot');
  let ed = date && slot ? made[date]?.[slot] : JSON.parse(await env.BOARD.get('edition') || 'null');
  const next = nextEdition(env, new Date());
  return { edition: publicEdition(env, ed) || null, next, slots: slots(env) };
}

export function nextEdition(env, now) {
  const h = pacificHour(now), today = pacificDate(now);
  const s = slots(env).find(x => x.hour > h);
  return s ? { date: today, slot: s.slot, hour: s.hour } : { date: addDays(today, 1), slot: slots(env)[0]?.slot, hour: slots(env)[0]?.hour };
}
