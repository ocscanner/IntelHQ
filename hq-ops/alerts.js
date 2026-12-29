/**
 * Exception alerts and the morning summary (roadmap P32). Runs right after the health checks, from the state they saved.
 *   - One phone alert when something goes DOWN. Not again while it stays down, and not when it recovers:
 *     recoveries, warnings and long outages are in the morning summary.
 *   - Phone first (Web Push, free, no outside service). Email is used only if no phone accepted the alert.
 *   - The summary goes out once a day from 7 AM Pacific, even when all is well: if it doesn't come, the checks stopped.
 * Everything private (devices, signing key, email address) is in the private bucket, never in this public repository.
 */
import { newKeys, sendOne, validEndpoint, unb64u } from '../elections/worker/src/push.js';
import { pacific } from './backup.js';
import { quietNow, readMode, setMode, niceDay } from './mode.js';

export const SETTINGS = 'health/alert-settings.json';
const LOG = 'health/alert-log.json';
const HOUR = 3600000, FROM = 'alerts@ocscanner.media', PAGE = 'https://hq.ocscanner.media/hq.html#status';
export const SUMMARY_HOUR = 7, QUIET_FROM = 23, REPEAT_AFTER = 6 * HOUR, PRACTICE = 'practice', PRACTICE_FOR = 25 * 60000;
const MAX_DEVICES = 10;

/* ── Saved files. Writes fail if someone else changed the file first, so two runs can't both send. ── */
export async function load(bucket, key) {
  const o = await bucket.get(key);
  return { data: o ? await o.json() : {}, etag: o ? o.etag : null };
}
const store = (bucket, key, data, etag) => bucket.put(key, JSON.stringify(data), {
  onlyIf: etag ? { etagMatches: etag } : new Headers({ 'If-None-Match': '*' }), // no file yet: only create it
  httpMetadata: { contentType: 'application/json' },
});
/** Read, change, write; tries again if the file changed in between. */
export async function change(bucket, key, edit) {
  for (let i = 0; i < 4; i++) {
    const { data, etag } = await load(bucket, key);
    const next = edit(data);
    if (await store(bucket, key, next, etag)) return next;
  }
  throw new Error('Alert settings are busy');
}

/**
 * The browser allows one push signing key per app, and the Elections desk's phone alerts already use one for HQ.
 * So the first use copies that key; the copy keeps working if the election service is ever switched off.
 */
async function ensureKey(env) {
  const { data } = await load(env.BACKUP_BUCKET, SETTINGS);
  if (data.key) return data;
  let key = null;
  if (env.ELECTION_DB) {
    const has = (await env.ELECTION_DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'push_key'").all()).results;
    const row = has.length && (await env.ELECTION_DB.prepare('SELECT public_key, private_jwk FROM push_key WHERE id = 1').all()).results[0];
    if (row) key = { publicKey: row.public_key, privateJwk: JSON.parse(row.private_jwk) };
  }
  key ||= await newKeys();
  return change(env.BACKUP_BUCKET, SETTINGS, (s) => (s.key ? s : { ...s, key }));
}

export const alertSettings = async (env) => (await load(env.BACKUP_BUCKET, SETTINGS)).data;

/* ── Sending ── */
const pushFetch = (url, init) => fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10000) });

/** To every phone; by email only if no phone took it. Returns { via } or { error }. */
export async function deliver(env, settings, message, { emailFirst = false } = {}) {
  const errors = [], devices = settings.devices || [], results = {};
  const byPush = async () => {
    let ok = false;
    await Promise.all(devices.map(async (d) => {
      let r;
      try { r = await sendOne(d, { title: message.title, body: message.body, url: message.url || PAGE, tag: message.tag, ttl: 86400 }, settings.key, { fetchImpl: pushFetch }); }
      catch (e) { r = { error: String((e && e.message) || e).slice(0, 120) }; }
      results[d.endpoint] = r;
      if (r.ok) ok = true; else errors.push(`${d.label}: ${r.gone ? 'alerts were turned off on it' : r.error}`);
    }));
    return ok;
  };
  const byEmail = async () => {
    if (!settings.email || !env.EMAIL) return false;
    try {
      await env.EMAIL.send({ from: { email: FROM, name: 'OC Scanner HQ' }, to: settings.email, subject: message.title, text: `${message.long || message.body}\n\n${message.url || PAGE}` });
      return true;
    } catch (e) { errors.push('Email: ' + String((e && e.message) || e).slice(0, 160)); return false; }
  };
  let via = null;
  for (const [name, send] of emailFirst ? [['email', byEmail], ['phone', byPush]] : [['phone', byPush], ['email', byEmail]]) if (await send()) { via = name; break; }
  if (Object.keys(results).length) {
    // Best effort: a failure to note this must not look like a failure to send.
    try {
      await change(env.BACKUP_BUCKET, SETTINGS, (s) => ({ ...s, devices: (s.devices || []).filter((d) => !results[d.endpoint]?.gone)
        .map((d) => (results[d.endpoint] ? { ...d, lastError: results[d.endpoint].error || null, ...(results[d.endpoint].ok ? { lastOk: new Date().toISOString() } : {}) } : d)) }));
    } catch (_) { /* tried again next time */ }
  }
  return via ? { via, errors } : { error: errors.join('; ') || 'No phone or email is set up', errors };
}

/* ── What deserves an alert ── */
export const sleeping = (now) => { const { hour } = pacific(now); return hour >= QUIET_FROM || hour < SUMMARY_HOUR; };

/**
 * Whether this problem may interrupt right now. Sites alert at any hour; the rest waits for 7 AM, and says nothing
 * if it fixed itself by then. In Away Mode (P29) only a site outage or failed publishing interrupts, at any hour;
 * the rest is in the summary.
 */
export function mayInterrupt(check, settings, now) {
  if (check.group === 'Sites' || check.id === PRACTICE) return true;
  return settings.quiet ? check.id === 'publishing' : !sleeping(now);
}

/** Checks that are down, confirmed, and not already alerted. A flapping one alerts at most once in 6 hours. */
export function dueAlerts(state, alerted, settings, now) {
  return Object.values(state.checks).filter((c) => {
    if (c.state !== 'down' || c.pending || !mayInterrupt(c, settings, now)) return false;
    const last = alerted[c.id];
    return !last || (last.since !== c.since && (c.id === PRACTICE || now - last.at >= REPEAT_AFTER));
  });
}

export const nameOf = (c) => (c.group === 'Backups' ? `${c.label} backup` : c.group === 'Restore drills' ? `${c.label} restore drill` : c.label);
const clock = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function alertMessage(list) {
  const one = list.length === 1 ? list[0] : null;
  return {
    title: one ? (one.id === PRACTICE ? 'Practice alert: this one worked' : `${nameOf(one)} is down`) : `${list.length} things are down`,
    body: one ? `${one.detail}. Since ${clock(one.since)}.` : list.map(nameOf).join(', '),
    long: list.map((c) => `${nameOf(c)}: ${c.detail}. Since ${clock(c.since)}.`).join('\n'),
    tag: 'hq-down-' + (one ? one.id : 'several'),
  };
}

const WORD = { ok: 'working', warn: 'needs a look', down: 'down', off: 'not set up' };
/** Every morning; in Away Mode only on Sunday, or while something is down. */
export const summaryToday = (state, quiet, now) => !quiet || new Date(now).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }) === 'Sun'
  || Object.values(state.checks).some((c) => c.state === 'down' && c.id !== PRACTICE);

export function summaryMessage(state, now, mode = {}) {
  const checks = Object.values(state.checks).filter((c) => c.id !== PRACTICE);
  const bad = checks.filter((c) => c.state === 'down' || c.state === 'warn').sort((a, b) => (a.state === 'down' ? 0 : 1) - (b.state === 'down' ? 0 : 1));
  const recent = state.events.filter((e) => e.id !== PRACTICE && now - Date.parse(e.at) < 24 * HOUR), good = checks.filter((c) => c.state === 'ok').length;
  const changed = recent.length ? ` ${recent.length} ${recent.length === 1 ? 'change' : 'changes'} in the last day.` : '';
  const backups = checks.filter((c) => c.group === 'Backups' || c.group === 'Restore drills');
  return {
    title: !bad.length ? 'Morning check: everything is working' : `Morning check: ${bad.length === 1 ? 'one thing needs' : bad.length + ' things need'} a look`,
    body: (bad.length ? bad.map((c) => `${nameOf(c)} (${WORD[c.state]})`).join(', ') + '.' : `All ${good} checks passed, backups included.`) + changed,
    long: [
      bad.length ? 'NEEDS A LOOK\n' + bad.map((c) => `- ${nameOf(c)}: ${WORD[c.state]}. ${c.detail}. Since ${clock(c.since)}.`).join('\n') : `Everything is working. ${good} checks passed.`,
      'LAST 24 HOURS\n' + (recent.length ? recent.slice(0, 25).map((e) => `- ${clock(e.at)}: ${nameOf(e)} went from ${WORD[e.from]} to ${WORD[e.to]}. ${e.detail}`).join('\n') : '- No changes.'),
      'BACKUPS\n' + backups.map((c) => `- ${nameOf(c)}: ${c.detail}`).join('\n'),
      mode.active ? `Away Mode is on${mode.until ? ` until ${niceDay(mode.until)}` : ''}. This comes on Sundays, and any morning something is down. If a Sunday passes without it, the checks themselves have stopped.`
        : 'This comes every morning. If it stops coming, the checks themselves have stopped.',
    ].join('\n\n'),
    tag: 'hq-summary',
  };
}

/** Called after every health check. Notes "sent" before sending and takes it back if nothing got through, so a crash can't repeat an alert. */
export async function sendDue(env, state, now) {
  const bucket = env.BACKUP_BUCKET;
  if (!bucket || !state) return null;
  const { data: saved } = await load(bucket, SETTINGS);
  if (!saved.devices?.length && !(saved.email && env.EMAIL)) return null; // nowhere to send yet
  const mode = await quietNow(bucket, now), settings = { ...saved, quiet: mode.active };
  const { data: log, etag } = await load(bucket, LOG);
  const alerted = log.alerted || {}, { day, hour } = pacific(now), out = {};

  const jobs = [];
  const due = dueAlerts(state, alerted, settings, now);
  // The practice alert goes by itself, so it can never hide a real one.
  for (const list of [due.filter((c) => c.id !== PRACTICE), due.filter((c) => c.id === PRACTICE)]) {
    if (list.length) jobs.push({ kind: 'alert', ids: list.map((c) => c.id), message: alertMessage(list) });
  }
  if (settings.summary !== false && log.summaryDay !== day && hour >= SUMMARY_HOUR && hour < SUMMARY_HOUR + 3 && summaryToday(state, mode.active, now)) jobs.push({ kind: 'summary', message: summaryMessage(state, now, mode) });
  if (!jobs.length) return null;

  const claimed = { ...log, alerted: { ...alerted } };
  for (const c of due) claimed.alerted[c.id] = { since: c.since, at: now };
  if (jobs.some((j) => j.kind === 'summary')) claimed.summaryDay = day;
  if (!(await store(bucket, LOG, claimed, etag))) return null; // another run has it

  for (const job of jobs) {
    const r = await deliver(env, settings, job.message, { emailFirst: job.kind === 'summary' });
    out[job.kind] = r.via || 'failed';
    await change(bucket, LOG, (l) => {
      const next = { ...l, alerted: { ...l.alerted }, recent: [{ at: new Date(now).toISOString(), kind: job.kind, title: job.message.title, via: r.via || null, error: r.via ? null : r.error }, ...(l.recent || [])].slice(0, 30) };
      if (!r.via) { // put it back, so the next check tries again
        for (const id of job.ids || []) { if (alerted[id]) next.alerted[id] = alerted[id]; else delete next.alerted[id]; }
        if (job.kind === 'summary') next.summaryDay = log.summaryDay || null;
      }
      return next;
    });
  }
  return out;
}

/** The practice check: "off" unless the owner asked for a practice in the last 25 minutes, then a failure like any other. */
export async function practiceCheck(env, now) {
  if (!env.BACKUP_BUCKET) return { state: 'off', detail: '' };
  const { data } = await load(env.BACKUP_BUCKET, SETTINGS);
  return now < (data.practiceUntil || 0) ? { state: 'down', detail: 'A pretend failure you asked for. Nothing is broken' } : { state: 'off', detail: 'No practice running' };
}

/* ── GET and POST /ops/alerts (the owner's sign-in is checked in index.js) ── */
export async function alertsRoute(request, url, env, reply, now = Date.now()) {
  const bucket = env.BACKUP_BUCKET;
  if (request.method === 'GET') {
    const [s, { data: log }, mode] = await Promise.all([ensureKey(env), load(bucket, LOG), readMode(bucket, now)]);
    return reply({ publicKey: s.key.publicKey, devices: (s.devices || []).map(({ endpoint, label, lastOk, lastError }) => ({ endpoint, label, lastOk, lastError })),
      email: s.email || '', summary: s.summary !== false, practiceUntil: now < (s.practiceUntil || 0) ? s.practiceUntil : null, recent: (log.recent || []).slice(0, 5), mode });
  }
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
  // A page on another site can't set these two.
  if (request.headers.get('Origin') !== url.origin || request.headers.get('X-HQ-Alerts') !== '1') return reply({ error: 'Refused' }, 403);
  let b = null;
  try { const raw = await request.text(); if (raw.length <= 8192) b = JSON.parse(raw); } catch (_) { /* handled below */ }
  if (!b || typeof b !== 'object') return reply({ error: 'Bad request' }, 400);

  if (b.action === 'subscribe') {
    const { endpoint, keys } = b.subscription || {};
    let sizes = false;
    try { sizes = unb64u(keys.p256dh).length === 65 && unb64u(keys.auth).length === 16; } catch (_) { /* refused below */ }
    if (!validEndpoint(endpoint) || !sizes) return reply({ error: "This device's alert address wasn't recognized" }, 400);
    await ensureKey(env);
    const device = { endpoint, p256dh: keys.p256dh, auth: keys.auth, label: String(b.label || 'Device').slice(0, 60), addedAt: new Date(now).toISOString() };
    let full = false;
    await change(bucket, SETTINGS, (s) => {
      const rest = (s.devices || []).filter((d) => d.endpoint !== endpoint && d.endpoint !== b.replaces);
      full = rest.length >= MAX_DEVICES;
      return full ? s : { ...s, devices: [...rest, device] };
    });
    return full ? reply({ error: 'Too many devices. Turn alerts off on one first.' }, 400) : reply({ ok: true });
  }
  if (b.action === 'unsubscribe') {
    await change(bucket, SETTINGS, (s) => ({ ...s, devices: (s.devices || []).filter((d) => d.endpoint !== b.endpoint) }));
    return reply({ ok: true });
  }
  if (b.action === 'settings') {
    const email = typeof b.email === 'string' ? b.email.trim() : undefined;
    if (email && !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(email)) return reply({ error: "That email address doesn't look right" }, 400);
    await change(bucket, SETTINGS, (s) => ({ ...s, ...(email !== undefined ? { email } : {}), ...(typeof b.summary === 'boolean' ? { summary: b.summary } : {}) }));
    return reply({ ok: true });
  }
  if (b.action === 'mode') {
    const problem = await setMode(bucket, b, now);
    return problem ? reply({ error: problem }, 400) : reply({ ok: true });
  }
  if (b.action === 'test') {
    // Checks one path at a time, so a working phone can't hide a broken email.
    const { data: s } = await load(bucket, SETTINGS);
    const only = b.to === 'email' ? { ...s, devices: [] } : { ...s, email: '', devices: (s.devices || []).filter((d) => d.endpoint === b.endpoint) };
    const r = await deliver(env, only, { title: 'OC Scanner alerts are on', body: "You'll hear from HQ when something goes down.", tag: 'hq-test' });
    return r.via ? reply({ ok: true }) : reply({ error: r.error }, 502);
  }
  if (b.action === 'practice') {
    const { data: s } = await load(bucket, SETTINGS);
    if (!s.devices?.length && !s.email) return reply({ error: 'Turn alerts on first' }, 400);
    const next = await change(bucket, SETTINGS, (x) => (now < (x.practiceUntil || 0) ? x : { ...x, practiceUntil: now + PRACTICE_FOR }));
    return reply({ ok: true, practiceUntil: next.practiceUntil });
  }
  return reply({ error: 'Bad request' }, 400);
}
