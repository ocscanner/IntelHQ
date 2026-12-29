/**
 * Away Mode (roadmap P29): one switch for the weeks the owner is away and checks in by exception.
 * HQ owns the switch. It is saved in the private bucket at health/mode.json, and Command Center only reads `active` there.
 *   - It starts and ends by itself on saved dates (Pacific days, both included), or by hand at any time.
 *   - "Back to normal for 24 hours" is the owner's override. It ends by itself.
 * If the file can't be read, HQ acts as if the mode is off (alerts stay loud) and Command Center as if it is on (automatic posts wait).
 */
import { load, change, deliver, SETTINGS } from './alerts.js';
import { pacific } from './backup.js';

export const MODE = 'health/mode.json', OVERRIDE_FOR = 24 * 3600000;
const dayOf = (at) => pacific(at).day;

/** On right now, leaving the 24-hour override aside. */
function wanted(m, now) {
  const today = dayOf(now), { from, to, manual } = m, dated = !!(from && to && from <= today && today <= to);
  if (manual?.mode === 'on') return !(to && dayOf(manual.at) <= to && today > to); // turned on early: still ends on the last day
  // Turned off before the first day (after a drill): the dates still start it. Turned off during the dates: stays off.
  if (manual?.mode === 'off') return dated && dayOf(manual.at) < from;
  return dated;
}
export const isActive = (m, now) => wanted(m, now) && !(now < (m.overrideUntil || 0));

export async function readMode(bucket, now) {
  const { data: m } = await load(bucket, MODE), on = wanted(m, now), active = isActive(m, now), today = dayOf(now);
  return { active, from: m.from || '', to: m.to || '',
    until: on && m.to && today <= m.to ? m.to : null,
    startsOn: !on && m.from && m.from > today ? m.from : null,
    overrideUntil: on && !active ? m.overrideUntil : null };
}
/** For the alerts: a mode that can't be read must never silence one. */
export const quietNow = (bucket, now) => readMode(bucket, now).catch((e) => { console.error('ops mode', e && e.message); return { active: false }; });

export const niceDay = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' });

/** Every 5 minutes: saves `active` for Command Center when the dates or the override changed it, and says so once. */
export async function applyMode(env, now) {
  const bucket = env.BACKUP_BUCKET;
  if (!bucket) return null;
  const { data } = await load(bucket, MODE);
  if (!!data.active === isActive(data, now)) return null;
  let changed = false;
  const next = await change(bucket, MODE, (m) => { const active = isActive(m, now); changed = !!m.active !== active; return { ...m, active }; });
  if (!changed) return null;
  const { data: settings } = await load(bucket, SETTINGS);
  const sent = await deliver(env, settings, next.active
    ? { title: 'Away Mode is on', body: `You'll only hear about outages, failed publishing and weather warnings${next.to && dayOf(now) <= next.to ? ` until ${niceDay(next.to)}` : ''}.`, tag: 'hq-mode' }
    : { title: 'Away Mode is off', body: 'Alerts and the morning summary are back to normal.', tag: 'hq-mode' });
  return { active: next.active, told: sent.via || 'nobody' };
}

const realDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

/** The owner's changes, from alertsRoute (sign-in and origin are already checked). Returns an error message or null. */
export async function setMode(bucket, b, now) {
  let edit = null;
  if (b.set === 'on' || b.set === 'off') edit = (m) => ({ ...m, manual: { mode: b.set, at: now }, overrideUntil: 0 });
  else if (b.set === 'normal') edit = (m) => (wanted(m, now) ? { ...m, overrideUntil: now + OVERRIDE_FOR } : m);
  else if (b.set === 'quiet') edit = (m) => ({ ...m, overrideUntil: 0 });
  else if (b.set === 'dates') {
    const clear = b.from === '' && b.to === '';
    if (!clear && (!realDay(b.from) || !realDay(b.to))) return 'Pick a first and a last day';
    if (!clear && b.to < b.from) return 'The last day is before the first day';
    if (!clear && b.to < dayOf(now)) return 'The last day has already passed';
    // New dates replace an earlier "off", but never switch off a mode that was turned on by hand.
    edit = (m) => ({ ...m, from: b.from, to: b.to, manual: m.manual?.mode === 'on' ? m.manual : null });
  }
  if (!edit) return 'Bad request';
  await change(bucket, MODE, (m) => { const next = edit(m); return { ...next, active: isActive(next, now) }; });
  return null;
}
