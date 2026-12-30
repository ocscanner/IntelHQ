/**
 * Tells the owner's phone that a weather post is waiting for approval (roadmap P37).
 * Command Center (OCScanner-Admin worker/alerts/notify.ts) leaves one small file per draft in the private bucket and
 * removes it if the draft is withdrawn. This sends each one once, through the same devices as the health alerts.
 */
import { alertSettings, deliver, sleeping } from './alerts.js';
import { quietNow } from './mode.js';

export const NOTES = 'alerts/weather/';
const APPROVE = 'https://admin.ocscanner.media/social';
/** A warning is worth waking up for. Watches and advisories wait for 7 AM, and in Away Mode for the override or its end. */
const urgent = (note) => /Warning$/.test(note.event);

export function draftMessage(notes) {
  const one = notes.length === 1 ? notes[0] : null;
  const line = (n) => `${n.event} for ${n.area}${n.when ? ` ${n.when}` : ''}.`;
  return {
    title: one ? `${one.event}: post ready to approve` : `${notes.length} weather posts ready to approve`,
    body: one ? line(one) : notes.map((n) => n.event).join(', '),
    long: `${notes.map(line).join('\n')}\n\nNothing goes out until you approve it.`,
    url: APPROVE,
    tag: 'hq-weather-' + (one ? one.key.slice(NOTES.length, -5) : 'several'),
  };
}

export async function sendWeatherDrafts(env, now) {
  const bucket = env.BACKUP_BUCKET;
  if (!bucket) return null;
  const { objects } = await bucket.list({ prefix: NOTES, limit: 20 });
  if (!objects.length) return null;
  const away = (await quietNow(bucket, now)).active, due = [], drop = [];
  for (const { key } of objects) {
    let note = null;
    const file = await bucket.get(key);
    if (!file) continue;                                      // withdrawn a moment ago
    try { note = await file.json(); } catch (_) { /* dropped below */ }
    if (!note || typeof note.event !== 'string' || typeof note.area !== 'string' || !(Date.parse(note.notAfter) > now)) drop.push(key);
    else if (urgent(note) || !(away || sleeping(now))) due.push({ ...note, key });
  }
  if (drop.length) await bucket.delete(drop);
  if (!due.length) return null;
  const settings = await alertSettings(env);
  if (!settings.devices?.length && !(settings.email && env.EMAIL)) return null; // nowhere to send yet
  const result = await deliver(env, settings, draftMessage(due));
  if (!result.via) return { drafts: due.length, failed: result.error };           // kept, so the next check tries again
  await bucket.delete(due.map((n) => n.key));
  return { drafts: due.length, via: result.via };
}
