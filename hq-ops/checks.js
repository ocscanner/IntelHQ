/**
 * The health checks, run every 5 minutes whether or not HQ is open.
 * Each check answers { state: 'ok' | 'warn' | 'down' | 'off', detail }, or throws (= down).
 * "off" means not set up yet; it never counts as a problem.
 */
import { SOURCES, listBackups } from './backup.js';
import { readDrills, DRILL_EVERY_DAYS } from './drill.js';
import { practiceCheck, PRACTICE } from './alerts.js';

const HOUR = 3600000;
const ok = (detail) => ({ state: 'ok', detail }), warn = (detail) => ({ state: 'warn', detail }), down = (detail) => ({ state: 'down', detail }), off = (detail) => ({ state: 'off', detail });

export function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`;
}
const byAge = (when, now, warnAfter, downAfter, what) => {
  const t = Date.parse(when || '');
  if (!Number.isFinite(t)) return down(`${what}: no time recorded`);
  const age = now - t;
  return (age > downAfter ? down : age > warnAfter ? warn : ok)(`${what} ${ago(age)}`);
};
async function get(fetcher, url, init = {}) {
  const r = await fetcher.fetch(url, { ...init, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`answered HTTP ${r.status}`);
  return r;
}
const web = { fetch: (url, init) => fetch(url, init) };

export const CHECKS = [
  { id: 'site', group: 'Sites', label: 'ocscanner.media', async run() {
    const text = await (await get(web, 'https://ocscanner.media/', { headers: { 'User-Agent': 'OC-Scanner-Health/1.0' } })).text();
    return /OC Scanner/i.test(text) ? ok('Home page loads') : down("Home page loads but isn't the OC Scanner page");
  } },
  { id: 'admin', group: 'Sites', label: 'Command Center', async run() {
    const { items } = await (await get(web, 'https://admin.ocscanner.media/api/v1/articles?pageSize=1')).json();
    return Array.isArray(items) && items.length ? ok('Story feed and database answer') : down('Story feed is empty');
  } },
  { id: 'hq-db', group: 'Sites', label: 'HQ database', async run(env) {
    if (!env.HQ_DB) return off('Not connected');
    await env.HQ_DB.prepare("SELECT value FROM hq_meta WHERE key = 'rev'").all();
    return ok('Answers');
  } },
  { id: 'elections', group: 'Services', label: 'Election results database', async run(env) {
    if (!env.ELECTION_DB) return off('Not connected');
    const { meta } = await env.ELECTION_DB.prepare('SELECT 1 FROM feed_unit LIMIT 1').all();
    return ok(meta?.size_after ? `Answers · ${(meta.size_after / 1e6).toFixed(1)} MB` : 'Answers');
  } },
  { id: 'radar-proxy', group: 'Services', label: 'Radar and feeds service', async run(env) {
    if (!env.RADAR) return off('Not connected');
    await get(env.RADAR, 'https://oc-radar-proxy.internal/', { headers: { Origin: 'https://hq.ocscanner.media' } });
    return ok('Answers');
  } },
  { id: 'digest', group: 'Services', label: 'AI digest', async run(env, now) {
    if (!env.DIGEST_KV) return off('Not connected');
    const record = await env.DIGEST_KV.get('digest', 'json');
    // Made at 05:00, 16:00 and 22:00 UTC, so 11 hours is the longest normal gap.
    return byAge(record?.timestamp && new Date(record.timestamp).toISOString(), now, 13 * HOUR, 25 * HOUR, 'Last edition');
  } },
  { id: 'global-intel', group: 'Services', label: 'Global Intelligence', async run(env, now) {
    if (!env.GLOBAL_INTEL) return off('Not connected');
    const h = await (await get(env.GLOBAL_INTEL, 'https://ocs-global-intel.internal/v1/health')).json();
    const fresh = byAge(h.snapshotBuiltAt, now, 0.4 * HOUR, HOUR, 'Last update');
    // A rate-limited source is expected and retried, so it isn't counted.
    const failing = (h.feeds || []).filter((f) => !f.ok && !f.off && !f.limited).map((f) => f.label || f.id);
    if (fresh.state !== 'ok' || !failing.length) return fresh;
    return warn(`${fresh.detail} · not answering: ${failing.join(', ')}`);
  } },
  { id: 'liveries', group: 'Services', label: 'Special Liveries board', async run(env, now) {
    if (!env.LIVERY_KV) return off('Not connected');
    // Read from storage: opening its /live page would start a check of its own.
    const live = await env.LIVERY_KV.get('live', 'json');
    return byAge(live?.updated, now, 3 * HOUR, 24 * HOUR, 'Last good check');
  } },
  { id: 'publishing', group: 'Services', label: 'Publishing schedule', async run(env, now) {
    // Written by Command Center (worker/fletc-mode.ts there) every hour, and at once when any of it changes.
    const object = env.BACKUP_BUCKET && (await env.BACKUP_BUCKET.get('health/command-center.json'));
    if (!object) return off('Not turned on yet');
    const s = await object.json(), r = byAge(s.at, now, 2 * HOUR, 3 * HOUR, 'Last report');
    const mode = s.fletc ? ' · FLETC Mode on there' : '', stories = (n) => `${n} ${n === 1 ? 'story' : 'stories'}`;
    if (s.failed) return down(`${stories(s.failed)} failed to publish in the last day${mode}`);
    if (r.state === 'ok' && s.held) return warn(`${stories(s.held)} held back in the last day${mode}`);
    return { ...r, detail: r.detail + mode };
  } },
  { id: PRACTICE, group: 'Services', label: 'Practice alert', run: practiceCheck },
  ...SOURCES.map((s) => ({ id: 'backup-' + s.id, group: 'Backups', label: s.label, async run(env, now) {
    if (!env.BACKUP_BUCKET) return off('No backup storage connected');
    const list = await listBackups(env.BACKUP_BUCKET, s.prefix), last = list.at(-1), before = list.at(-2);
    if (!last) return down('No backup yet');
    const r = byAge(last.at, now, 26 * HOUR, 50 * HOUR, 'Last copy');
    const detail = `${r.detail} · ${list.length} kept${Number.isFinite(last.rows) ? ` · ${last.rows.toLocaleString('en-US')} rows` : ''}`;
    if (r.state === 'ok' && before && last.size < before.size / 2) return warn(`${detail} · less than half the size of the one before`);
    return { ...r, detail };
  } })),
  { id: 'backup-photos', group: 'Backups', label: 'Story photos', async run(env, now) {
    // Written by Command Center after each nightly photo copy.
    const object = env.BACKUP_BUCKET && (await env.BACKUP_BUCKET.get('backups/media-status.json'));
    if (!object) return off('Not turned on yet');
    const s = await object.json(), r = byAge(s.at, now, 26 * HOUR, 50 * HOUR, 'Last copy');
    return s.failed ? warn(`${r.detail} · ${s.failed} photos could not be copied`) : { ...r, detail: `${r.detail} · ${s.total} photos` };
  } },
  ...SOURCES.map((s) => ({ id: 'drill-' + s.id, group: 'Restore drills', label: s.label, async run(env, now) {
    if (!env.RESTORE_DB || !env.BACKUP_BUCKET) return off('No scratch database connected');
    const d = (await readDrills(env.BACKUP_BUCKET))[s.id];
    if (!d) return off('Waiting for the first backup');
    if (!d.ok) return down(`Restore failed ${ago(now - Date.parse(d.at))}: ${d.error}`);
    const r = byAge(d.at, now, (DRILL_EVERY_DAYS + 2) * 24 * HOUR, 14 * 24 * HOUR, 'Restored exactly');
    return { ...r, detail: `${r.detail} · ${d.tables} tables, ${d.rows.toLocaleString('en-US')} rows` };
  } })),
];

const STATE_KEY = 'health/state.json', KEEP_EVENTS = 200;

export async function readState(bucket) {
  const object = await bucket.get(STATE_KEY);
  return object ? object.json() : null;
}

/**
 * Folds fresh results into the saved state. A change counts only when two checks in a row agree, so one slow answer
 * isn't an outage. `events` lists confirmed changes, newest first. Phone alerts (alerts.js) are sent from this state.
 */
export function mergeState(prev, results, now) {
  const at = new Date(now).toISOString(), events = [], checks = {};
  for (const r of results) {
    const was = prev?.checks?.[r.id];
    const next = { id: r.id, group: r.group, label: r.label, state: r.state, detail: r.detail, since: at, lastOk: r.state === 'ok' ? at : was?.lastOk || null };
    if (was && was.state === r.state) next.since = was.since;
    else if (was && was.pending !== r.state) Object.assign(next, { state: was.state, since: was.since, pending: r.state });
    else if (was) events.push({ at, id: r.id, label: r.label, group: r.group, from: was.state, to: r.state, detail: r.detail });
    checks[r.id] = next;
  }
  return { version: 1, at, checks, events: [...events, ...(prev?.events || [])].slice(0, KEEP_EVENTS) };
}

export async function runChecks(env, now, checks = CHECKS) {
  return Promise.all(checks.map(async ({ id, group, label, run }) => {
    try { return { id, group, label, ...(await run(env, now)) }; }
    catch (e) { return { id, group, label, state: 'down', detail: String(e?.name === 'TimeoutError' ? 'no answer in 10 seconds' : e?.message || e).slice(0, 200) }; }
  }));
}

export async function checkHealth(env, now) {
  if (!env.BACKUP_BUCKET) return null;
  const [prev, results] = await Promise.all([readState(env.BACKUP_BUCKET), runChecks(env, now)]);
  const state = mergeState(prev, results, now);
  await env.BACKUP_BUCKET.put(STATE_KEY, JSON.stringify(state), { httpMetadata: { contentType: 'application/json' } });
  return state;
}
