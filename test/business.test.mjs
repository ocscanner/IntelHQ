// The real route, the real SQL and the real sync engine together. Made-up data only: this repository is public.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../income/hq-sync.js');
const H = 'https://hq.ocscanner.media', TEAM = 'https://ocscanner-media.cloudflareaccess.com';
const worker = (await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync('hq-worker.js', 'utf8')).toString('base64'))).default;
const b64 = (x) => Buffer.from(x).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
globalThis.fetch = async (u) => { assert.equal(String(u), TEAM + '/cdn-cgi/access/certs'); return new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'k1' }] })); };
async function token(claims = {}, key = pair.privateKey) {
  const t = b64(JSON.stringify({ alg: 'RS256', kid: 'k1' })) + '.' + b64(JSON.stringify({ iss: TEAM, aud: ['hq'], exp: Date.now() / 1000 + 600, ...claims }));
  return t + '.' + b64(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(t))));
}
const good = await token();
function d1() {
  const db = new DatabaseSync(':memory:'); db.exec(fs.readFileSync('hq-db/schema.sql', 'utf8'));
  const stmt = (sql, a = []) => ({ bind: (...x) => stmt(sql, x), async all() { return { results: db.prepare(sql).all(...a).map((r) => ({ ...r })) }; } });
  return { sqlite: db, prepare: (q) => stmt(q), async batch(list) { db.exec('BEGIN'); try { const out = []; for (const s of list) out.push(await s.all()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}
let env;
beforeEach(() => { env = { HQ_DB: d1() }; });
const req = (path, init = {}, tok = good, host = H) => worker.fetch(new Request(host + path, { ...init, headers: { ...(tok ? { 'Cf-Access-Jwt-Assertion': tok } : {}), ...init.headers } }), env);
const post = (body, headers = { Origin: H, 'X-HQ-Business': '1' }) => req('/business/sync', { method: 'POST', body: JSON.stringify(body), headers });
function device(initial = {}) {
  const m = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  const storage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };
  const engine = S.create({ storage, origin: H, fetch: (u, i = {}) => worker.fetch(new Request(u, { method: i.method, body: i.body, headers: { 'Cf-Access-Jwt-Assertion': good, Origin: H, ...i.headers } }), env) });
  return { m, sync: engine.sync, get: (k) => JSON.parse(m.get(k) || 'null'), set: (k, v) => m.set(k, JSON.stringify(v)) };
}
const inc = (...entries) => ({ version: 1, entries, batches: [], destinations: [], mappings: {} });
const e = (id, net, updatedAt = '2026-01-01T00:00:00.000Z', fingerprint = 'manual|' + id) => ({ id, net, kind: 'revenue', updatedAt, fingerprint });

test('only the signed-in owner on hq.ocscanner.media gets in', async () => {
  const code = async (t, host) => (await req('/business/sync', {}, t, host)).status;
  assert.equal(await code(good), 200);
  assert.equal(await code(good, 'https://intelhq.x.workers.dev'), 403);
  assert.equal(await code(''), 403); assert.equal(await code('x'), 403); assert.equal(await code('a.b.c'), 403);
  assert.equal(await code(await token({}, other.privateKey)), 403);
  assert.equal(await code(await token({ exp: 1 })), 403);
  assert.equal(await code(await token({ iss: 'https://evil.cloudflareaccess.com' })), 403);
  env.HQ_ACCESS_AUD = 'admin'; assert.equal(await code(good), 403); env.HQ_ACCESS_AUD = 'hq'; assert.equal(await code(good), 200);
  const none = `${b64('{"alg":"none"}')}.${good.split('.')[1]}.`; assert.equal(await code(none), 403);
});
test('saves are refused from other sites and when malformed', async () => {
  const ok = { cursor: 0, changes: [{ kind: 'deal', id: 'a', data: { name: 'x' } }] };
  assert.equal((await post(ok, { Origin: 'https://evil.example', 'X-HQ-Business': '1' })).status, 403);
  assert.equal((await post(ok, { Origin: H })).status, 403);
  for (const bad of [{}, { cursor: -1, changes: ok.changes }, { cursor: 0, changes: [] }, { cursor: 0, changes: [{ kind: 'nope', id: 'a', data: {} }] }, { cursor: 0, changes: [{ kind: 'deal', id: 'a b', data: {} }] }, { cursor: 0, changes: [{ kind: 'deal', id: 'a' }] }, { cursor: 0, changes: [...ok.changes, ...ok.changes] }]) assert.equal((await post(bad)).status, 400);
  assert.equal(env.HQ_DB.sqlite.prepare('SELECT count(*) n FROM hq_records').get().n, 0);
  assert.equal((await post(ok)).status, 200);
  env = {}; assert.equal((await req('/business/sync')).status, 503);
});
test('what is entered on one device shows up on another, with edits and deletes', async () => {
  const a = device({ 'ocs-income-v1': { ...inc(e('1', 100), e('2', 200)), destinations: ['Chase'] }, 'ocs-xanalytics-v1': { days: { '2026-01-01': { all: { impressions: 5 } } }, settings: { goalCents: 9 } }, 'ocs-growth-v1': { months: { '2026-01': { xFollowers: 7, updatedAt: 'a' } } }, 'ocs-deals-v1': { deals: [{ id: 'd', name: 'Acme', updatedAt: 'a' }], posts: [{ id: 'p', updatedAt: 'a' }] } });
  const b = device();
  await a.sync(); await b.sync();
  for (const k of ['ocs-income-v1', 'ocs-xanalytics-v1', 'ocs-growth-v1', 'ocs-deals-v1']) assert.deepEqual(S.hash(b.get(k)[Object.keys(b.get(k)).find((x) => ['entries', 'days', 'months', 'deals'].includes(x))]), S.hash(a.get(k)[Object.keys(a.get(k)).find((x) => ['entries', 'days', 'months', 'deals'].includes(x))]));
  assert.deepEqual(b.get('ocs-income-v1').destinations, ['Chase']); assert.equal(b.get('ocs-xanalytics-v1').settings.goalCents, 9);
  const d = b.get('ocs-income-v1'); d.entries = [e('1', 150, '2026-02-01T00:00:00.000Z')]; b.set('ocs-income-v1', d);
  await b.sync(); await a.sync();
  assert.deepEqual(a.get('ocs-income-v1').entries.map((x) => [x.id, x.net]), [['1', 150]]);
  assert.equal(env.HQ_DB.sqlite.prepare('SELECT count(*) n FROM hq_versions').get().n, 2, 'old versions are kept');
});
test('an edit right after a save, and a delete right after a save, both hold', async () => {
  const a = device({ 'ocs-xanalytics-v1': { days: {}, settings: { goalCents: 600 } }, 'ocs-deals-v1': { deals: [{ id: 'd', name: 'A', updatedAt: '1' }], posts: [] } });
  await a.sync();
  a.set('ocs-xanalytics-v1', { days: {}, settings: { goalCents: 700 } }); a.set('ocs-deals-v1', { deals: [], posts: [] });
  await a.sync(); await a.sync();
  assert.equal(a.get('ocs-xanalytics-v1').settings.goalCents, 700); assert.deepEqual(a.get('ocs-deals-v1').deals, []);
  const b = device(); await b.sync(); assert.equal(b.get('ocs-xanalytics-v1').settings.goalCents, 700); assert.deepEqual((b.get('ocs-deals-v1') || { deals: [] }).deals, []);
});
test('both devices edit the same entry offline: the later edit wins on both', async () => {
  const a = device({ 'ocs-income-v1': inc(e('1', 100)) }), b = device();
  await a.sync(); await b.sync();
  a.set('ocs-income-v1', inc(e('1', 111, '2026-03-02T00:00:00.000Z'))); b.set('ocs-income-v1', inc(e('1', 222, '2026-03-01T00:00:00.000Z')));
  await b.sync(); await a.sync(); await b.sync();
  assert.equal(a.get('ocs-income-v1').entries[0].net, 111); assert.equal(b.get('ocs-income-v1').entries[0].net, 111);
});
test('clearing a browser never deletes anything at HQ, and unreadable data stops the sync', async () => {
  const a = device({ 'ocs-income-v1': inc(e('1', 100), e('2', 200)) }); await a.sync();
  a.m.delete('ocs-income-v1'); await a.sync(); assert.equal(a.get('ocs-income-v1').entries.length, 2);
  a.m.set('ocs-income-v1', '{oops'); await assert.rejects(a.sync());
  const b = device(); await b.sync(); assert.equal(b.get('ocs-income-v1').entries.length, 2);
});
test('the same file imported on two devices is not counted twice', async () => {
  const a = device({ 'ocs-income-v1': inc(e('a1', 100, 'x', 'kofi|ref|T1')) }), b = device({ 'ocs-income-v1': inc(e('b1', 100, 'x', 'kofi|ref|T1'), e('b2', 5)) });
  await a.sync(); await b.sync(); await a.sync();
  for (const d of [a, b]) assert.deepEqual(d.get('ocs-income-v1').entries.map((x) => x.id).sort(), ['a1', 'b2']);
});
test('a restored backup brings a deleted entry back everywhere', async () => {
  const a = device({ 'ocs-income-v1': inc(e('1', 100)) }), b = device(); await a.sync(); await b.sync();
  a.set('ocs-income-v1', inc()); await a.sync(); await b.sync(); assert.equal(b.get('ocs-income-v1').entries.length, 0);
  a.set('ocs-income-v1', inc(e('1', 100))); await a.sync(); await b.sync(); assert.equal(b.get('ocs-income-v1').entries.length, 1);
});
test('large histories go through in parts', async () => {
  const a = device({ 'ocs-income-v1': inc(...Array.from({ length: 2300 }, (_, i) => e('n' + i, i))) }), b = device();
  const r = await a.sync(); assert.equal(r.left, 0); await b.sync(); assert.equal(b.get('ocs-income-v1').entries.length, 2300);
});

test('newsroom stories reach a new device in a shape the page accepts, and a lost copy never empties HQ', async () => {
  const story = (id) => ({ id, title: id, deskArticle: 'é"'.repeat(40000), updatedAt: '1' });
  const a = device({ 'intelHQ-newsroom-v1': { version: 2, stories: [story('s1'), story('s2'), story('s3')], tasks: [{ id: 't1', title: 'x' }], briefings: [], publicationLog: [], reviews: { '2026-01-05': { wins: 'w' } }, candidates: [{ id: 'c' }] } }), b = device();
  assert.equal((await a.sync()).left, 0); await b.sync();
  const n = b.get('intelHQ-newsroom-v1');
  assert.equal(n.stories.length, 3); assert.equal(n.tasks.length, 1); assert.equal(n.reviews['2026-01-05'].wins, 'w'); assert.equal(n.candidates, undefined);
  a.set('intelHQ-newsroom-v1', { version: 2, stories: [], tasks: [] }); await a.sync(); await b.sync();
  assert.equal(a.get('intelHQ-newsroom-v1').stories.length, 3); assert.equal(b.get('intelHQ-newsroom-v1').stories.length, 3);
  const c = a.get('intelHQ-newsroom-v1'); c.stories = c.stories.filter((x) => x.id !== 's2'); a.set('intelHQ-newsroom-v1', c); await a.sync(); await b.sync();
  assert.deepEqual(b.get('intelHQ-newsroom-v1').stories.map((x) => x.id).sort(), ['s1', 's3']);
  const only = device({ 'ocs-deals-v1': { deals: [], posts: [] } }); await only.sync(); assert.ok(Array.isArray(only.get('intelHQ-newsroom-v1').tasks));
});
