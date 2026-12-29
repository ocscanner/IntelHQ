// Health checks, nightly backups and the restore drill, on real SQLite. Made-up data only: this repository is public.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dumpDatabase } from '../hq-ops/dump.js';
import { SOURCES, backupIfDue, listBackups } from '../hq-ops/backup.js';
import { splitSql, drillBackup, drillIfDue, readDrills } from '../hq-ops/drill.js';
import { CHECKS, mergeState, runChecks, checkHealth, readState } from '../hq-ops/checks.js';
import worker, { tick } from '../hq-ops/index.js';

const HOUR = 3600000, DAY = 24 * HOUR;
const T3 = Date.parse('2026-12-29T11:05:00Z'), T4 = T3 + HOUR; // 3:05 and 4:05 AM Pacific

function d1(schema = '') {
  const db = new DatabaseSync(':memory:'); if (schema) db.exec(schema);
  const stmt = (sql) => ({ async all() { return { results: db.prepare(sql).all().map((r) => ({ ...r })), meta: {} }; }, async run() { db.exec(sql); return {}; } });
  return { sqlite: db, prepare: stmt, async batch(list) { db.exec('BEGIN'); try { const out = []; for (const s of list) out.push(await s.all()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}
function r2() {
  const m = new Map();
  return { m, async put(k, b, o = {}) { m.set(k, { b: typeof b === 'string' ? Buffer.from(b) : Buffer.from(b), meta: o.customMetadata, at: this.now || T3 }); },
    async get(k) { const o = m.get(k); return o ? { body: new Blob([o.b]).stream(), async json() { return JSON.parse(o.b.toString()); } } : null; },
    async delete(ks) { for (const k of [].concat(ks)) m.delete(k); },
    async list({ prefix }) { return { truncated: false, objects: [...m].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.b.length, uploaded: new Date(o.at), customMetadata: o.meta })) }; } };
}
const HQ = fs.readFileSync(new URL('../hq-db/schema.sql', import.meta.url), 'utf8');
const ELECTIONS = "CREATE TABLE issue_log (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT); CREATE TABLE feed_unit (unit TEXT PRIMARY KEY);";
let env;
beforeEach(() => {
  env = { HQ_DB: d1(HQ), ELECTION_DB: d1(ELECTIONS), RESTORE_DB: d1(), BACKUP_BUCKET: r2() };
  env.HQ_DB.sqlite.prepare('INSERT INTO hq_records VALUES (?,?,?,0,1,?)').run('deal', 'd1', JSON.stringify({ note: "it's; -- not a comment\nBEGIN" }), 'now');
  env.HQ_DB.sqlite.prepare('INSERT INTO hq_records VALUES (?,?,?,0,2,?)').run('nr_story', 'big', JSON.stringify({ body: 'é"😀'.repeat(40000) }), 'now');
  env.HQ_DB.sqlite.exec("UPDATE hq_records SET data = '{}' WHERE id = 'd1'"); // the trigger keeps the old version
  env.ELECTION_DB.sqlite.exec("INSERT INTO issue_log (kind, title) VALUES ('feed_down','x'),('note','keep'),('feed_up','x')");
});
const [CC, BUSINESS, ELECTION] = SOURCES;
const lines = (db, sql) => db.sqlite.prepare(sql).all().map((r) => ({ ...r }));

test('statements split around quotes, comments and triggers', () => {
  assert.deepEqual(splitSql("-- a; b\nCREATE TABLE t (a TEXT /* x; ' */);\nINSERT INTO t VALUES ('a;''b');"), ["CREATE TABLE t (a TEXT /* x; ' */)", "INSERT INTO t VALUES ('a;''b')"]);
  assert.equal(splitSql("CREATE TRIGGER x AFTER UPDATE ON t BEGIN SELECT CASE WHEN 1 THEN 2 END; SELECT 'end;'; END;\nSELECT 1;").length, 2);
  assert.equal(splitSql('CREATE TABLE "begin" (a);SELECT 1;').length, 2);
  assert.throws(() => splitSql("INSERT INTO t VALUES ('cut off"));
});

test('the first backup runs at once, then only at 3 AM, once a day, keeping 30 days', async () => {
  const noon = T3 + 9 * HOUR;
  assert.equal((await backupIfDue(env, BUSINESS, noon)).key, 'backups/hq-business/2026-12-29.sql.gz');
  assert.equal(await backupIfDue(env, BUSINESS, noon + DAY), null, 'not at noon once there is one');
  assert.ok(await backupIfDue(env, BUSINESS, T3 + DAY)); assert.equal(await backupIfDue(env, BUSINESS, T3 + DAY + 300000), null);
  await env.BACKUP_BUCKET.put('backups/hq-business/notes.txt', 'x');
  await backupIfDue(env, BUSINESS, T3 + 32 * DAY);
  assert.deepEqual((await listBackups(env.BACKUP_BUCKET, BUSINESS.prefix)).map((b) => b.day), ['2027-01-30']);
  assert.ok(env.BACKUP_BUCKET.m.has('backups/hq-business/notes.txt'), 'only dated backups are ever deleted');
  assert.equal(await backupIfDue(env, CC, T3), null, 'Command Center makes its own');
});

test('a backup comes back exactly: long values, quotes, triggers and old versions', async () => {
  await backupIfDue(env, BUSINESS, T3);
  const [b] = await listBackups(env.BACKUP_BUCKET, BUSINESS.prefix);
  assert.deepEqual(await drillBackup(env, b), { tables: 3, rows: 4 });
  assert.deepEqual(lines(env.RESTORE_DB, "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").map((r) => r.name), ['ocs_restore_drill_scratch'], 'scratch is left empty');
  assert.equal(lines(env.HQ_DB, 'SELECT count(*) n FROM hq_records')[0].n, 2, 'the live database is untouched');
});

test('the election backup leaves out feed up/down noise and still restores', async () => {
  assert.equal((await backupIfDue(env, ELECTION, T3)).rows, 1);
  assert.equal((await drillBackup(env, (await listBackups(env.BACKUP_BUCKET, ELECTION.prefix))[0])).rows, 1);
});

test('tables that point at each other and undeletable logs restore, and the scratch copy can still be emptied', async () => {
  const cc = d1(`CREATE TABLE a (id TEXT PRIMARY KEY, b TEXT REFERENCES b(id)); CREATE TABLE b (id TEXT PRIMARY KEY, a TEXT NOT NULL REFERENCES a(id) ON DELETE RESTRICT);
    CREATE TRIGGER keep BEFORE DELETE ON b BEGIN SELECT RAISE(ABORT, 'no'); END;
    BEGIN; PRAGMA defer_foreign_keys = true; INSERT INTO a VALUES ('1','2'); INSERT INTO b VALUES ('2','1'); COMMIT;`);
  env.CC = cc; await backupIfDue(env, { ...CC, binding: 'CC' }, T3);
  const b = (await listBackups(env.BACKUP_BUCKET, CC.prefix))[0];
  for (let i = 0; i < 2; i++) assert.equal((await drillBackup(env, b)).rows, 2);
});

test('damage is caught, and a database that is not the scratch one is never emptied', async () => {
  await backupIfDue(env, BUSINESS, T3);
  const [b] = await listBackups(env.BACKUP_BUCKET, BUSINESS.prefix);
  await assert.rejects(drillBackup(env, { ...b, rows: 99 }), /4 rows came back, 99/);
  const file = env.BACKUP_BUCKET.m.get(b.key), whole = file.b;
  file.b = whole.subarray(0, whole.length / 2); await assert.rejects(drillBackup(env, b), /could not be unzipped/); file.b = whole;
  env.RESTORE_DB = env.HQ_DB;
  await assert.rejects(drillBackup(env, b), /left alone/);
  assert.equal(lines(env.HQ_DB, 'SELECT count(*) n FROM hq_records')[0].n, 2);
});

test('drills: one per run, first as soon as there is a backup, then weekly, daily while failing', async () => {
  for (const s of [BUSINESS, ELECTION]) await backupIfDue(env, s, T3);
  assert.equal((await drillIfDue(env, T3)).source, 'hq-business'); assert.equal((await drillIfDue(env, T3)).source, 'elections');
  assert.equal(await drillIfDue(env, T4 + DAY), null);
  assert.equal(await drillIfDue(env, T3 + 8 * DAY), null, 'not outside 4 AM');
  assert.ok((await drillIfDue(env, T4 + 7 * DAY)).ok);
  const d = await readDrills(env.BACKUP_BUCKET); d['hq-business'].ok = false; await env.BACKUP_BUCKET.put('health/drills.json', JSON.stringify(d));
  assert.equal((await drillIfDue(env, T4 + 8 * DAY)).source, 'hq-business');
});

test('one bad answer is not an outage; two are, and the change is logged once', () => {
  const run = (prev, state, t) => mergeState(prev, [{ id: 'x', group: 'g', label: 'X', state, detail: state }], t);
  let s = run(null, 'ok', 0); s = run(s, 'down', 1);
  assert.equal(s.checks.x.state, 'ok'); assert.equal(s.checks.x.pending, 'down'); assert.equal(s.events.length, 0);
  assert.equal(run(s, 'ok', 2).checks.x.pending, undefined);
  s = run(s, 'down', 2); s = run(s, 'down', 3);
  assert.equal(s.checks.x.state, 'down'); assert.equal(s.checks.x.since, new Date(2).toISOString()); assert.equal(s.checks.x.lastOk, new Date(0).toISOString());
  assert.deepEqual(s.events.map((e) => [e.from, e.to]), [['ok', 'down']]);
});

test('checks read ages correctly, treat rate limits as normal, and turn a crash into "down"', async () => {
  const json = (x) => ({ fetch: async () => new Response(JSON.stringify(x)) });
  env.DIGEST_KV = { get: async () => ({ timestamp: T3 - 14 * HOUR }) };
  env.LIVERY_KV = { get: async (k) => { assert.equal(k, 'live'); return null; } };
  env.GLOBAL_INTEL = json({ snapshotBuiltAt: new Date(T3).toISOString(), feeds: [{ label: 'A', ok: false, limited: true }, { label: 'B', ok: false }] });
  env.RADAR = { fetch: async () => { throw new Error('boom'); } };
  const by = Object.fromEntries((await runChecks(env, T3, CHECKS.filter((c) => c.group !== 'Sites'))).map((r) => [r.id, r]));
  assert.equal(by.digest.state, 'warn'); assert.equal(by.liveries.state, 'down');
  assert.equal(by['global-intel'].state, 'warn'); assert.match(by['global-intel'].detail, /not answering: B$/);
  assert.deepEqual([by['radar-proxy'].state, by['radar-proxy'].detail], ['down', 'boom']);
  assert.equal(by['backup-command-center'].state, 'down'); assert.equal(by['backup-photos'].state, 'off'); assert.equal(by['drill-elections'].state, 'off');
});

test('a full run saves state even when a backup fails, and only the owner on HQ can read it', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('OC Scanner')); t.mock.method(console, 'error', () => {}); t.mock.method(console, 'log', () => {});
  env.HQ_DB = { prepare: () => ({ all: async () => { throw new Error('gone'); } }) };
  await tick(env, T3);
  const s = await readState(env.BACKUP_BUCKET);
  assert.equal(s.checks['hq-db'].state, 'down'); assert.equal(s.checks['backup-hq-business'].state, 'down'); assert.equal(s.checks['backup-elections'].state, 'ok'); assert.equal(s.checks['drill-elections'].state, 'ok');
  const code = async (u, h) => (await worker.fetch(new Request(u, { headers: h }), env)).status;
  assert.equal(await code('https://intelhq.x.workers.dev/ops/health'), 403);
  assert.equal(await code('https://hq.ocscanner.media/ops/health'), 403);
  assert.equal(await code('https://hq.ocscanner.media/ops/health', { 'Cf-Access-Jwt-Assertion': 'a.b.c' }), 403);
  env.ASSETS = { fetch: async () => new Response('page') };
  assert.equal(await (await worker.fetch(new Request('https://hq.ocscanner.media/hq.html'), env)).text(), 'page');
});

test('the panel says plainly what is wrong, and when the checks themselves have stopped', async () => {
  await import('../site-health.js');
  const { summary } = globalThis.SiteHealth, now = Date.now(), at = new Date(now).toISOString();
  const c = (group, label, state) => ({ group, label, state });
  assert.equal(summary({ at, checks: { a: c('Sites', 'HQ', 'ok'), b: c('Backups', 'Photos', 'off') } }, now).text, 'Everything is working.');
  assert.deepEqual(summary({ at, checks: { a: c('Services', 'Digest', 'warn'), b: c('Backups', 'Command Center', 'down') } }, now), { state: 'down', text: '2 things need a look: Digest, Command Center (backup).' });
  assert.match(summary({ at: new Date(now - 3600000).toISOString(), checks: {} }, now).text, /have stopped/);
  assert.equal(summary({ at: null, checks: {} }, now).state, 'off');
});
