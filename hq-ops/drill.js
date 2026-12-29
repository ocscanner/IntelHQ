/**
 * Restore drill: loads the newest backup of each database into a scratch database (RESTORE_DB, "ocs-restore-drill"),
 * dumps that copy again and compares the two texts. A match means every table, row, index and trigger came back.
 * The scratch database is emptied before and after. Nothing here ever writes to a live database.
 */
import { dumpDatabase, quoteIdent } from './dump.js';
import { SOURCES, listBackups, pacific } from './backup.js';

export const DRILL_HOUR = 4; // Pacific, after the 3 AM backups
export const DRILL_EVERY_DAYS = 7;
const DRILLS_KEY = 'health/drills.json';

/** Splits SQL text into statements. Knows quotes, comments and CREATE TRIGGER … BEGIN … END. */
export function splitSql(sql) {
  const out = [];
  let start = 0, i = 0, words = [], depth = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === '`') {
      i++;
      while (i < sql.length) { if (sql[i] === c) { if (sql[i + 1] === c) i += 2; else break; } else i++; }
      i++;
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      if (!words.length) start = i; // a comment before a statement isn't part of it
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 2;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < sql.length && /\w/.test(sql[j])) j++;
      const word = sql.slice(i, j).toUpperCase();
      if (words.length < 4) words.push(word);
      if (words[0] === 'CREATE' && words.includes('TRIGGER')) {
        if (word === 'BEGIN' || word === 'CASE') depth++;
        else if (word === 'END') depth--;
      }
      i = j;
    } else if (c === ';' && depth === 0) {
      if (words.length) out.push(sql.slice(start, i).trim());
      i++; start = i; words = [];
    } else i++;
  }
  if (words.length) throw new Error('the file ends in the middle of a statement');
  return out;
}

// Proves a database is the scratch one. A database that has tables but not this one is never emptied.
const MARKER = 'ocs_restore_drill_scratch';

async function emptyScratch(db) {
  const { results: found } = await db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view', 'trigger') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all();
  if (!found.length) await db.prepare(`CREATE TABLE ${MARKER} (note TEXT)`).run();
  else if (!found.some((r) => r.name === MARKER)) throw new Error("RESTORE_DB holds tables the drill didn't make, so it was left alone");
  const results = found.filter((r) => r.name !== MARKER);
  if (!results.length) return;
  const names = (type) => results.filter((r) => r.type === type).map((r) => r.name);
  const tables = names('table');
  // Triggers first: Command Center's stop its audit log from being deleted. Then the rows, with links checked at the end.
  await db.batch(['trigger', 'view'].flatMap((type) => names(type).map((n) => db.prepare(`DROP ${type.toUpperCase()} ${quoteIdent(n)}`)))
    .concat(db.prepare('PRAGMA defer_foreign_keys = true'), tables.map((n) => db.prepare(`DELETE FROM ${quoteIdent(n)}`))));
  // SQLite can't drop a table while one it's linked to is already gone, so the table fewest others point at goes next.
  const links = tables.length ? await db.batch(tables.map((n) => db.prepare(`PRAGMA foreign_key_list(${quoteIdent(n)})`))) : [];
  const left = new Map(tables.map((n, i) => [n, new Set(links[i].results.map((l) => l.table).filter((t) => t !== n))]));
  const drops = [];
  while (left.size) {
    const pointedAt = (n) => [...left.values()].filter((to) => to.has(n)).length;
    const next = [...left.keys()].reduce((best, n) => (pointedAt(n) < pointedAt(best) ? n : best));
    drops.push(db.prepare(`DROP TABLE ${quoteIdent(next)}`));
    left.delete(next);
  }
  if (drops.length) await db.batch(drops);
}

const body = (sql) => sql.replace(/^--.*\n/, ''); // the first line names the database and the time

/** Restores one backup and compares. Throws with a reason when it isn't an exact copy. */
export async function drillBackup(env, backup) {
  const db = env.RESTORE_DB;
  const object = await env.BACKUP_BUCKET.get(backup.key);
  if (!object) throw new Error('the backup file is missing');
  let sql;
  try { sql = await new Response(object.body.pipeThrough(new DecompressionStream('gzip'))).text(); }
  catch (_) { throw new Error('the backup file could not be unzipped'); }
  await emptyScratch(db);
  try {
    await db.batch(splitSql(sql).map((statement) => db.prepare(statement)));
    const broken = (await db.prepare('PRAGMA foreign_key_check').all()).results;
    if (broken.length) throw new Error(`${broken.length} broken links between tables`);
    const copy = await dumpDatabase(db, { skip: MARKER });
    if (Number.isFinite(backup.rows) && copy.rows !== backup.rows) throw new Error(`${copy.rows} rows came back, ${backup.rows} were backed up`);
    if (body(copy.sql) !== body(sql)) throw new Error('the restored copy differs from the backup');
    return { tables: copy.tables, rows: copy.rows };
  } finally {
    await emptyScratch(db);
  }
}

export async function readDrills(bucket) {
  const object = await bucket.get(DRILLS_KEY);
  return object ? object.json() : {};
}

/** Runs at most one drill per call: the first one as soon as a backup exists, then weekly; daily while failing. */
export async function drillIfDue(env, now) {
  if (!env.RESTORE_DB || !env.BACKUP_BUCKET) return null;
  const drills = await readDrills(env.BACKUP_BUCKET);
  for (const source of SOURCES) {
    const last = drills[source.id];
    const age = last ? (now - Date.parse(last.at)) / 86400000 : Infinity;
    if (last && (pacific(now).hour !== DRILL_HOUR || age < (last.ok ? DRILL_EVERY_DAYS : 1) - 0.1)) continue;
    const backup = (await listBackups(env.BACKUP_BUCKET, source.prefix)).at(-1);
    if (!backup) continue;
    const record = { at: new Date(now).toISOString(), day: backup.day, lastOk: last?.lastOk || null };
    try {
      Object.assign(record, { ok: true, ...(await drillBackup(env, backup)) });
      record.lastOk = record.at;
    } catch (e) {
      Object.assign(record, { ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
    drills[source.id] = record;
    await env.BACKUP_BUCKET.put(DRILLS_KEY, JSON.stringify(drills), { httpMetadata: { contentType: 'application/json' } });
    return { source: source.id, ...record };
  }
  return null;
}
