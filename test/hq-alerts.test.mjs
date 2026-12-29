// Phone alerts and the morning summary. A pretend push service stands in for Apple's; nothing is really sent.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mergeState, runChecks, CHECKS } from '../hq-ops/checks.js';
import { sendDue, alertsRoute, summaryMessage, PRACTICE } from '../hq-ops/alerts.js';
import { newKeys, b64u } from '../elections/worker/src/push.js';
import worker from '../hq-ops/index.js';

const MIN = 60000, HOUR = 60 * MIN, H = 'https://hq.ocscanner.media';
const NOON = Date.parse('2026-12-29T20:00:00Z'), NIGHT = Date.parse('2026-12-29T10:00:00Z'); // noon and 2 AM Pacific
function r2() {
  const m = new Map(); let n = 0;
  return { m, async get(k) { const o = m.get(k); return o ? { etag: o.etag, async json() { return JSON.parse(o.b); } } : null; },
    async put(k, b, o = {}) { const was = m.get(k), c = o.onlyIf; if (c && (c instanceof Headers ? was : was?.etag !== c.etagMatches)) return null; m.set(k, { b, etag: 'e' + ++n }); return {}; } };
}
const phone = async (id = 'a') => { // the shape a real iPhone subscription has
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return { endpoint: 'https://web.push.apple.com/' + id, keys: { p256dh: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), auth: b64u(new Uint8Array(16)) } };
};
let env, sent, mails, answer;
beforeEach((t) => {
  sent = []; mails = []; answer = () => 201;
  env = { BACKUP_BUCKET: r2(), EMAIL: { async send(m) { mails.push(m); } } };
  globalThis.fetch = async (u) => { sent.push(String(u)); return new Response(null, { status: answer(String(u)) }); };
});
const reply = (body, status = 200) => ({ ...body, status });
const call = (body, now = NOON, headers = { Origin: H, 'X-HQ-Alerts': '1' }) => alertsRoute(new Request(H + '/ops/alerts', body ? { method: 'POST', headers, body: JSON.stringify(body) } : {}), new URL(H + '/ops/alerts'), env, reply, now);
const setUp = async ({ email } = {}) => { await call({ action: 'subscribe', subscription: await phone(), label: 'iPhone' }); await call({ action: 'settings', summary: false, ...(email ? { email } : {}) }); };
/** Runs the 5-minute schedule over a list of states for one check. */
const X = { id: 'x', group: 'Services', label: 'Radar feed' };
async function run(states, { from = NOON, check = X, prev = null } = {}) {
  let s = prev, t = from;
  for (const state of states) { s = mergeState(s, [{ ...check, state, detail: state }], t); await sendDue(env, s, t); t += 5 * MIN; }
  return { s, t };
}
const settings = () => env.BACKUP_BUCKET.get('health/alert-settings.json').then((o) => o.json());

test('a forced feed failure sends exactly one alert, however long it lasts, and none when it recovers', async () => {
  await setUp();
  await run(['ok', 'ok', ...Array(200).fill('down'), 'ok', 'ok', 'ok']);
  assert.equal(sent.length, 1); assert.equal(mails.length, 0);
});
test('one slow answer or a warning sends nothing', async () => { await setUp(); await run(['ok', 'down', 'ok', 'warn', 'warn', 'warn', 'ok']); assert.equal(sent.length, 0); });
test('a flapping feed alerts once in 6 hours, then again if it is still going', async () => {
  await setUp(); const flap = ['down', 'down', 'ok', 'ok'];
  const r = await run(['ok', ...Array(17).fill(flap).flat()]); assert.equal(sent.length, 1);
  await run(['down', 'down', 'down', 'down', 'down', 'down', 'down', 'down'], { prev: r.s, from: r.t }); assert.equal(sent.length, 2);
});
test('several failures at once make one alert', async () => {
  await setUp(); let s = null;
  for (const [i, st] of ['ok', 'down', 'down', 'down'].entries()) { s = mergeState(s, ['a', 'b', 'c'].map((id) => ({ ...X, id, state: st, detail: st })), NOON + i * 5 * MIN); await sendDue(env, s, NOON + i * 5 * MIN); }
  assert.equal(sent.length, 1);
});
test('overnight, a site wakes you; a service waits for 7 AM and says nothing if it fixed itself', async () => {
  await setUp();
  await run(['ok', 'down', 'down'], { from: NIGHT, check: { ...X, group: 'Sites' } }); assert.equal(sent.length, 1);
  env.BACKUP_BUCKET = r2(); await setUp(); sent.length = 0;
  const r = await run(['ok', 'down', 'down', 'down', 'ok', 'ok'], { from: NIGHT }); assert.equal(sent.length, 0);
  await run(['down', ...Array(70).fill('down')], { from: r.t, prev: r.s }); assert.equal(sent.length, 1, 'still down at 7 AM');
});
test('email is used only when no phone takes it, and a failed send is tried again until one gets through', async () => {
  await setUp({ email: 'me@example.com' });
  answer = () => 500; await run(['ok', 'down', 'down', 'down']); assert.equal(mails.length, 1); assert.match(mails[0].subject, /Radar feed is down/);
  env.BACKUP_BUCKET = r2(); await setUp(); sent.length = 0;
  const r = await run(['ok', 'down', 'down', 'down']); assert.equal(sent.length, 2, 'tried on each check');
  answer = () => 201; await run(['down', 'down', 'down'], { prev: r.s, from: r.t }); assert.equal(sent.length, 3, 'then once');
  assert.equal((await call()).recent[0].via, 'phone');
});
test('a phone that turned alerts off is forgotten, and two runs at once send once', async () => {
  await setUp({ email: 'me@example.com' }); answer = () => 410; await run(['ok', 'down', 'down']);
  assert.equal((await settings()).devices.length, 0); assert.equal(mails.length, 1);
  env.BACKUP_BUCKET = r2(); answer = () => 201; await setUp(); sent.length = 0;
  const s = { checks: { x: { ...X, state: 'down', detail: 'd', since: new Date(NOON).toISOString() } }, events: [] };
  await Promise.all([sendDue(env, s, NOON), sendDue(env, s, NOON)]); assert.equal(sent.length, 1);
});
test('nothing set up: nothing is sent or marked as sent', async () => { await run(['ok', 'down', 'down']); assert.equal(sent.length + mails.length, 0); assert.equal(env.BACKUP_BUCKET.m.size, 0); });
test('the morning summary goes once a day from 7 AM, by email if there is one', async () => {
  await setUp({ email: 'me@example.com' }); await call({ action: 'settings', summary: true });
  await run(Array(576).fill('ok'), { from: Date.parse('2026-12-30T02:00:00Z') }); // two days from 6 PM Pacific
  assert.equal(mails.length, 2); assert.equal(sent.length, 0); assert.match(mails[0].subject, /everything is working/);
  await call({ action: 'settings', email: '' }); await run(Array(12).fill('ok'), { from: Date.parse('2027-01-02T15:00:00Z') }); assert.equal(sent.length, 1);
});
test('the summary lists what is wrong and what changed, in Pacific time', () => {
  let s = null; for (const [i, st] of ['ok', 'down', 'down'].entries()) s = mergeState(s, [{ ...X, state: st, detail: 'no answer' }], NOON + i * MIN);
  const m = summaryMessage(s, NOON + HOUR);
  assert.equal(m.title, 'Morning check: one thing needs a look'); assert.match(m.long, /Radar feed went from working to down/); assert.match(m.long, /Dec 29, 12:02/);
});
test('a practice sends exactly one alert, even at night and twice in a day, then clears itself', async () => {
  await setUp(); const list = CHECKS.filter((c) => c.id === PRACTICE); let s = null, t = NIGHT;
  const ticks = async (n) => { while (n--) { s = mergeState(s, await runChecks(env, t, list), t); await sendDue(env, s, t); t += 5 * MIN; } };
  await ticks(2); assert.equal(sent.length, 0);
  for (const total of [1, 2]) { await call({ action: 'practice' }, t); await ticks(12); assert.equal(sent.length, total); assert.equal(s.checks[PRACTICE].state, 'off'); }
});
test('the Elections desk key is reused, so both kinds of alert work on one phone', async () => {
  const k = await newKeys(); env.ELECTION_DB = { prepare: (q) => ({ all: async () => ({ results: /sqlite_master/.test(q) ? [{ name: 'push_key' }] : [{ public_key: k.publicKey, private_jwk: JSON.stringify(k.privateJwk) }] }) }) };
  const info = await call(); assert.equal(info.publicKey, k.publicKey); assert.ok(!JSON.stringify(info).includes(k.privateJwk.d), 'the private half never leaves');
  delete env.ELECTION_DB; assert.equal((await call()).publicKey, k.publicKey);
});
test('only the signed-in owner, from HQ itself, can change anything', async () => {
  const code = async (host, h) => (await worker.fetch(new Request(host + '/ops/alerts', { headers: h }), env)).status;
  assert.equal(await code('https://intelhq.x.workers.dev'), 403); assert.equal(await code(H), 403); assert.equal(await code(H, { 'Cf-Access-Jwt-Assertion': 'a.b.c' }), 403);
  const sub = await phone();
  assert.equal((await call({ action: 'subscribe', subscription: sub }, NOON, { Origin: 'https://evil.example', 'X-HQ-Alerts': '1' })).status, 403);
  assert.equal((await call({ action: 'subscribe', subscription: { ...sub, endpoint: 'https://evil.example/x' } })).status, 400);
  assert.equal((await call({ action: 'subscribe', subscription: { endpoint: sub.endpoint, keys: { p256dh: 'x' } } })).status, 400);
  assert.equal((await call({ action: 'settings', email: 'a@b.co, c@d.co' })).status, 400); assert.equal((await call({ action: 'nope' })).status, 400);
  assert.equal(env.BACKUP_BUCKET.m.size, 0);
});
test('a new address for the same phone replaces the old one, and a test checks only the path asked for', async () => {
  await setUp({ email: 'me@example.com' }); await call({ action: 'subscribe', subscription: await phone('b'), replaces: 'https://web.push.apple.com/a' });
  assert.deepEqual((await settings()).devices.map((d) => d.endpoint), ['https://web.push.apple.com/b']);
  answer = () => 500; assert.equal((await call({ action: 'test', endpoint: 'https://web.push.apple.com/b' })).status, 502); assert.equal(mails.length, 0);
  assert.equal((await call({ action: 'test', to: 'email' })).status, 200); assert.equal(mails.length, 1);
});
