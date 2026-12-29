// FLETC Mode: the dates, the switch, the override, and what still reaches the owner. Nothing is really sent.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mergeState, runChecks, CHECKS } from '../hq-ops/checks.js';
import { sendDue, alertsRoute, PRACTICE } from '../hq-ops/alerts.js';
import { applyMode, isActive, readMode, MODE } from '../hq-ops/mode.js';
import { b64u } from '../elections/worker/src/push.js';
import '../site-health.js';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR, H = 'https://hq.ocscanner.media';
const at = (day, hour = 12) => Date.parse(`${day}T00:00:00Z`) + (hour + (day > '2027-03-14' ? 7 : 8)) * HOUR; // a Pacific hour
const DATES = { from: '2027-02-25', to: '2027-05-25' };
function r2() {
  const m = new Map(); let n = 0;
  return { m, async get(k) { const o = m.get(k); return o ? { etag: o.etag, async json() { return JSON.parse(o.b); } } : null; },
    async put(k, b, o = {}) { const was = m.get(k), c = o.onlyIf; if (c && (c instanceof Headers ? was : was?.etag !== c.etagMatches)) return null; m.set(k, { b, etag: 'e' + ++n }); return {}; } };
}
let env, sent, mails;
beforeEach(() => {
  sent = []; mails = []; env = { BACKUP_BUCKET: r2(), EMAIL: { async send(m) { mails.push(m); } } };
  globalThis.fetch = async (u) => { sent.push(String(u)); return new Response(null, { status: 201 }); };
});
const reply = (body, status = 200) => ({ ...body, status });
const call = (body, now, headers = { Origin: H, 'X-HQ-Alerts': '1' }) => alertsRoute(new Request(H + '/ops/alerts', body ? { method: 'POST', headers, body: JSON.stringify(body) } : {}), new URL(H + '/ops/alerts'), env, reply, now);
const set = (body, now) => call({ action: 'mode', ...body }, now);
const file = () => env.BACKUP_BUCKET.get(MODE).then((o) => o && o.json());
async function phone(now, email) {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const keys = { p256dh: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), auth: b64u(new Uint8Array(16)) };
  await call({ action: 'subscribe', subscription: { endpoint: 'https://web.push.apple.com/a', keys }, label: 'iPhone' }, now);
  await call({ action: 'settings', summary: !!email, ...(email ? { email } : {}) }, now);
}
const FEED = { id: 'radar-proxy', group: 'Services', label: 'Radar' }, SITE = { id: 'site', group: 'Sites', label: 'ocscanner.media' }, PUB = { id: 'publishing', group: 'Services', label: 'Publishing schedule' };
async function run(check, states, from, prev = null) {
  let s = prev, t = from;
  for (const state of states) { s = mergeState(s, [{ ...check, state, detail: state }], t); await sendDue(env, s, t); t += 5 * MIN; }
  return { s, t };
}

test('the dates start and end it by themselves, both days included', () => {
  assert.equal(isActive(DATES, at('2027-02-24', 23)), false); assert.equal(isActive(DATES, at('2027-02-25', 0)), true);
  assert.equal(isActive(DATES, at('2027-05-25', 23)), true); assert.equal(isActive(DATES, at('2027-05-26', 0)), false);
  assert.equal(isActive({}, at('2027-03-01')), false);
});
test('a drill before the dates does not cancel them, and off during them stays off', async () => {
  await set({ set: 'dates', ...DATES }, at('2027-01-10')); assert.equal((await file()).active, false);
  await set({ set: 'on' }, at('2027-02-15')); assert.equal((await file()).active, true);
  await set({ set: 'off' }, at('2027-02-21')); assert.equal((await file()).active, false);
  assert.equal(isActive(await file(), at('2027-02-26')), true);
  await set({ set: 'off' }, at('2027-03-10')); assert.equal(isActive(await file(), at('2027-04-10')), false);
});
test('turned on by hand it ends on the last day; with no dates it lasts until turned off', async () => {
  await set({ set: 'on' }, at('2027-02-20')); assert.equal(isActive(await file(), at('2028-01-01')), true);
  await set({ set: 'dates', ...DATES }, at('2027-02-20')); const m = await file();
  assert.equal(m.active, true, 'saving dates never switches it off');
  assert.equal(isActive(m, at('2027-05-25')), true); assert.equal(isActive(m, at('2027-05-26')), false);
});
test('the override lasts 24 hours, can end early, and does nothing when the mode is off', async () => {
  const t = at('2027-03-01'); await set({ set: 'normal' }, t); assert.equal((await readMode(env.BACKUP_BUCKET, t)).overrideUntil, null);
  await set({ set: 'on' }, t); await set({ set: 'normal' }, t);
  assert.equal((await file()).active, false); assert.equal((await call(null, t)).mode.overrideUntil, t + DAY);
  assert.equal(isActive(await file(), t + DAY - 1), false); assert.equal(isActive(await file(), t + DAY), true);
  await set({ set: 'quiet' }, t + HOUR); assert.equal((await file()).active, true);
});
test('DRILL: routine trouble is quiet, an outage and failed publishing still arrive, once each, even at 2 AM', async () => {
  const t = at('2027-03-01', 2); await phone(t); await set({ set: 'on' }, t);
  await run(FEED, ['ok', ...Array(150).fill('down')], t); assert.equal(sent.length, 0);
  await run(SITE, ['ok', ...Array(20).fill('down')], t); assert.equal(sent.length, 1);
  await run(PUB, ['ok', ...Array(20).fill('down')], t); assert.equal(sent.length, 2);
});
test('DRILL: the override brings back the alert that was held, and turning the mode off does too', async () => {
  const t = at('2027-03-01', 10);
  for (const back of ['normal', 'off']) {
    env.BACKUP_BUCKET = r2(); sent.length = 0; await phone(t); await set({ set: 'on' }, t);
    const r = await run(FEED, ['ok', 'down', 'down', 'down'], t); assert.equal(sent.length, 0);
    await set({ set: back }, r.t); await run(FEED, ['down', 'down', 'down'], r.t, r.s); assert.equal(sent.length, 1, back);
  }
});
test('DRILL: a practice failure sends exactly one alert in FLETC Mode', async () => {
  let s = null, t = at('2027-03-01', 2); await phone(t); await set({ set: 'on' }, t); await call({ action: 'practice' }, t);
  for (let i = 0; i < 12; i++, t += 5 * MIN) { s = mergeState(s, await runChecks(env, t, CHECKS.filter((c) => c.id === PRACTICE)), t); await sendDue(env, s, t); }
  assert.equal(sent.length, 1);
});
test('the summary comes on Sundays, or on a morning something is down, and says so', async () => {
  const t = at('2027-03-01', 9); await phone(t, 'me@example.com'); mails.length = 0; await set({ set: 'dates', ...DATES }, t); // a Monday
  const day = async (d, state) => { const n = at(d, 7), s = { checks: { x: { ...FEED, state, detail: 'd', since: new Date(n).toISOString() } }, events: [] }; await sendDue(env, s, n); };
  for (const d of ['2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05', '2027-03-06', '2027-03-07']) await day(d, d === '2027-03-04' ? 'down' : 'warn');
  assert.equal(mails.length, 2); assert.match(mails[1].text, /FLETC Mode is on until May 25.*Sundays/);
});
test('the schedule says once that it changed, and saves it for Command Center', async () => {
  const t = at('2027-02-20'); await phone(t); await set({ set: 'dates', ...DATES }, t);
  assert.equal(await applyMode(env, at('2027-02-24')), null); assert.equal(sent.length, 0);
  await applyMode(env, at('2027-02-25', 0)); await applyMode(env, at('2027-02-25', 1)); assert.equal(sent.length, 1); assert.equal((await file()).active, true);
  await applyMode(env, at('2027-05-26', 0)); assert.equal(sent.length, 2); assert.equal((await file()).active, false);
});
test('a mode that cannot be read never silences an alert', async () => {
  const t = at('2027-03-01'); await phone(t); const get = env.BACKUP_BUCKET.get;
  env.BACKUP_BUCKET.get = async (k) => { if (k === MODE) throw new Error('R2 is having a moment'); return get(k); };
  await run(FEED, ['ok', 'down', 'down'], t); assert.equal(sent.length, 1);
});
test('bad dates and other sites are refused', async () => {
  const t = at('2027-01-10');
  for (const d of [{ from: '2027-02-30', to: '2027-05-25' }, { from: '2027-05-25', to: '2027-02-25' }, { from: '2026-01-01', to: '2026-02-01' }, { from: '2027-02-25', to: '' }, {}]) assert.equal((await set({ set: 'dates', ...d }, t)).status, 400);
  assert.equal((await set({ set: 'nope' }, t)).status, 400);
  assert.equal((await call({ action: 'mode', set: 'on' }, t, { Origin: 'https://evil.example', 'X-HQ-Alerts': '1' })).status, 403);
  assert.equal(await file(), null); assert.equal((await set({ set: 'dates', from: '', to: '' }, t)).status, 200);
});
test("Command Center's report: off until it exists, down when a story failed or the reports stop, a warning when one is held", async () => {
  const t = at('2027-03-01'), check = CHECKS.filter((c) => c.id === 'publishing'), state = async (r) => { if (r) await env.BACKUP_BUCKET.put('health/command-center.json', JSON.stringify(r)); return (await runChecks(env, t, check))[0]; };
  assert.equal((await state()).state, 'off'); const now = new Date(t).toISOString();
  assert.match((await state({ at: now, fletc: true, failed: 0, held: 0 })).detail, /FLETC Mode on there/);
  assert.equal((await state({ at: now, fletc: true, failed: 1, held: 0 })).state, 'down');
  assert.equal((await state({ at: now, fletc: false, failed: 0, held: 2 })).state, 'warn');
  assert.equal((await state({ at: new Date(t - 4 * HOUR).toISOString(), failed: 0, held: 0 })).state, 'down');
});
test('the panel says plainly which state it is in', () => {
  const { modeText } = globalThis.SiteHealth, m = { active: false, from: '', to: '', until: null, startsOn: null, overrideUntil: null };
  assert.equal(modeText(m).name, 'Off'); assert.match(modeText({ ...m, ...DATES, startsOn: DATES.from }).detail, /Feb 25.*May 25/);
  assert.equal(modeText({ ...m, active: true, until: DATES.to }).name, 'On until May 25'); assert.match(modeText({ ...m, overrideUntil: Date.now() }).name, /normal/);
});
