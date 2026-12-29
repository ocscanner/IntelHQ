/** Nightly copies of HQ's own databases, and the list of every backup in the private bucket (Command Center's too). */
import { dumpDatabase } from './dump.js';

export const KEEP_DAYS = 30;
export const BACKUP_HOUR = 3; // Pacific, the same hour as Command Center's own backup

/**
 * Every database with a backup. Command Center writes its own (OCScanner-Admin worker/backup/), so it has no `binding`:
 * HQ only checks that the file is there and drills it.
 * Left out on purpose, because they refill themselves: ocs-global-intel (14 days of public feeds), the AI digest
 * and livery-board KV stores.
 */
export const SOURCES = [
  { id: 'command-center', label: 'Command Center', prefix: 'backups/d1/' },
  { id: 'hq-business', label: 'HQ business (income, deals, newsroom)', prefix: 'backups/hq-business/', binding: 'HQ_DB' },
  // issue_log gains about 7,000 "feed down / feed back" lines a day, so only the entries a person would read are kept.
  { id: 'elections', label: 'Election results and calls', prefix: 'backups/elections/', binding: 'ELECTION_DB',
    only: { issue_log: "kind NOT IN ('feed_down', 'feed_up', 'feed_dark')" } },
];

export function pacific(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

const dayOf = (key, prefix) => (key.startsWith(prefix) && /^(\d{4}-\d{2}-\d{2})\.sql\.gz$/.exec(key.slice(prefix.length))?.[1]) || null;

/** The dated backups under one prefix, oldest first. */
export async function listBackups(bucket, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix, cursor, include: ['customMetadata'] });
    for (const o of page.objects) {
      const day = dayOf(o.key, prefix);
      if (day) out.push({ key: o.key, day, size: o.size, at: new Date(o.uploaded).toISOString(), rows: Number(o.customMetadata?.rows ?? NaN), tables: Number(o.customMetadata?.tables ?? NaN) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/** Backs up one database if today's copy is due and missing. The very first copy doesn't wait for 3 AM. */
export async function backupIfDue(env, source, now) {
  const db = source.binding && env[source.binding];
  if (!db || !env.BACKUP_BUCKET) return null;
  const { day, hour } = pacific(now);
  const have = await listBackups(env.BACKUP_BUCKET, source.prefix);
  if (have.some((b) => b.day === day) || (have.length && hour !== BACKUP_HOUR)) return null;

  const dump = await dumpDatabase(db, { label: source.label, only: source.only });
  const body = await new Response(new Blob([dump.sql]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const key = `${source.prefix}${day}.sql.gz`;
  await env.BACKUP_BUCKET.put(key, body, {
    httpMetadata: { contentType: 'application/gzip' },
    customMetadata: { tables: String(dump.tables), rows: String(dump.rows), createdAt: new Date(now).toISOString() },
  });
  // Only after the new copy is stored, and only dated files older than 30 days.
  const cutoff = new Date(Date.parse(day + 'T00:00:00Z') - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const old = have.filter((b) => b.day < cutoff).map((b) => b.key);
  if (old.length) await env.BACKUP_BUCKET.delete(old);
  return { key, tables: dump.tables, rows: dump.rows, bytes: body.byteLength };
}
