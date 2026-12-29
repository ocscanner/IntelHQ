/**
 * Writes a whole D1 database as SQL text that can be replayed into an empty one.
 * The same code as OCScanner-Admin worker/backup/dump.ts (Command Center's own backup), as plain JavaScript,
 * plus `only` (a WHERE clause per table, to leave out rows that aren't worth keeping) and `skip` (one table to leave out). Keep the two in step:
 * the restore drill (drill.js) checks both backups by dumping the restored copy and comparing the text.
 */
// Writes the whole D1 database as SQL text that `wrangler d1 execute --file`
// can replay into an empty database. D1 has no export call inside a Worker,
// so this reads sqlite_master and every row itself.
export function quoteIdent(name) {
  return `"${name.replaceAll('"', '""')}"`;
}
export function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Cannot write ${value} as SQL.`);
    return String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'string') {
    // A NUL can't sit inside a SQL string literal, so write those as UTF-8 bytes.
    if (value.includes('\0')) return `CAST(${hexBlob(new TextEncoder().encode(value))} AS TEXT)`;
    return `'${value.replaceAll("'", "''")}'`;
  }
  const bytes = asBytes(value);
  if (!bytes) throw new Error(`Cannot write a ${typeof value} as SQL.`);
  return hexBlob(bytes);
}
function hexBlob(bytes) {
  return `X'${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}'`;
}
/** D1 rejects any one imported statement over 100,000 bytes; stay well under. */
export const MAX_STATEMENT_BYTES = 90_000;
/** D1 can return at most 50 MB from one query, so refuse a table near that. */
export const MAX_TABLE_BYTES = 40_000_000;
/**
 * The rows, the SQL text and the joined copy all sit in memory before gzip, about
 * 3 to 4 times the data, and a Worker gets 128 MB. So cap the whole database too.
 */
export const MAX_TOTAL_BYTES = 25_000_000;
/** A value longer than this is moved out of a too-long INSERT and rebuilt first. */
const SPLIT_OVER_BYTES = 2_000;
/** Text chunk size in characters: at most 80 KB even as hex with 4-byte characters. */
const TEXT_CHUNK = 10_000;
/** Byte chunk size for blobs: 80 KB once written as hex. */
const BLOB_CHUNK = 40_000;
/**
 * Long values are rebuilt here before their row goes in, so the row is inserted
 * whole and its CHECK constraints (such as json_valid) see the complete value.
 */
export const STAGING_TABLE = '__ocs_restore_parts';
const encoder = new TextEncoder();
const byteLength = (text) => encoder.encode(text).length;
function asBytes(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value) && value.every((item) => Number.isInteger(item) && item >= 0 && item <= 255)) return Uint8Array.from(value);
  return null;
}
/** Splits one long value into SQL literals of at most about 80 KB each. */
export function splitValue(value) {
  if (typeof value === 'string') {
    const chars = Array.from(value); // whole characters, so no piece ends mid-character
    const pieces = [];
    for (let at = 0; at < chars.length; at += TEXT_CHUNK) pieces.push(sqlValue(chars.slice(at, at + TEXT_CHUNK).join('')));
    return { blob: false, pieces };
  }
  const bytes = asBytes(value);
  if (!bytes) return null;
  const pieces = [];
  for (let at = 0; at < bytes.length; at += BLOB_CHUNK) pieces.push(hexBlob(bytes.subarray(at, at + BLOB_CHUNK)));
  return { blob: true, pieces };
}
/**
 * The SQL for one row. Normally one INSERT. When that would pass D1's statement
 * limit, each long value is first built up in the staging table, then the row is
 * inserted whole, reading those values back, so no constraint sees a partial value.
 */
export function rowStatements(table, row, staging = { next: 1, used: false }) {
  const columns = Object.keys(row);
  const values = columns.map((column) => sqlValue(row[column]));
  const insert = (literals) => `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES (${literals.join(', ')});`;
  const whole = insert(values);
  if (byteLength(whole) <= MAX_STATEMENT_BYTES) return [whole];
  const stage = quoteIdent(STAGING_TABLE);
  const out = [];
  const keys = [];
  if (!staging.used) {
    out.push(`CREATE TABLE IF NOT EXISTS ${stage} (k INTEGER PRIMARY KEY, v);`);
    staging.used = true;
  }
  const literals = columns.map((column, index) => {
    if (byteLength(values[index]) <= SPLIT_OVER_BYTES) return values[index];
    const split = splitValue(row[column]);
    if (!split) return values[index];
    const key = staging.next++;
    keys.push(key);
    out.push(`INSERT INTO ${stage} (k, v) VALUES (${key}, ${split.pieces[0]});`);
    for (const piece of split.pieces.slice(1)) {
      const joined = split.blob ? `CAST(v || ${piece} AS BLOB)` : `v || ${piece}`;
      out.push(`UPDATE ${stage} SET v = ${joined} WHERE k = ${key};`);
    }
    return `(SELECT v FROM ${stage} WHERE k = ${key})`;
  });
  if (!keys.length) return [whole];
  out.push(insert(literals));
  out.push(`DELETE FROM ${stage} WHERE k IN (${keys.join(', ')});`);
  return out;
}
export async function dumpDatabase(db, { label = 'database', only = {}, skip = '' } = {}) {
  const where = (table) => (only[table] ? ` WHERE ${only[table]}` : '');
  const master = await db
    .prepare(
      `SELECT type, name, sql FROM sqlite_master
   WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
   ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, name`,
    )
    .all();
  const tableEntries = master.results.filter((item) => item.type === 'table' && item.name !== skip);
  // Column lists, to find each table's key and to size it before reading it.
  const infos = tableEntries.length
    ? await db.batch(tableEntries.map((entry) => db.prepare(`PRAGMA table_info(${quoteIdent(entry.name)})`)))
    : [];
  const columnsOf = (index) => infos[index]?.results ?? [];
  // A table too big for one D1 result would fail the read; say so plainly instead.
  const sized = tableEntries.map((entry, index) => ({ entry, columns: columnsOf(index) })).filter((item) => item.columns.length);
  const sizes = sized.length
    ? await db.batch(
        sized.map(({ entry, columns }) =>
          db.prepare(
            `SELECT SUM(${columns.map((column) => `IFNULL(length(CAST(${quoteIdent(column.name)} AS BLOB)), 0)`).join(' + ')}) AS bytes FROM ${quoteIdent(entry.name)}${where(entry.name)}`,
          ),
        ),
      )
    : [];
  let total = 0;
  sized.forEach(({ entry }, index) => {
    const bytes = Number(sizes[index]?.results?.[0]?.bytes ?? 0);
    if (bytes > MAX_TABLE_BYTES) {
      throw new Error(
        `Table ${entry.name} holds about ${Math.round(bytes / 1_000_000)} MB, more than a backup can read at once (${MAX_TABLE_BYTES / 1_000_000} MB). Use D1 Time Travel or \`wrangler d1 export\` instead.`,
      );
    }
    total += bytes;
  });
  if (total > MAX_TOTAL_BYTES) {
    throw new Error(
      `The database holds about ${Math.round(total / 1_000_000)} MB, more than a nightly backup can hold in Worker memory (${MAX_TOTAL_BYTES / 1_000_000} MB). Use D1 Time Travel or \`wrangler d1 export\` instead.`,
    );
  }
  // One batch runs as one D1 transaction, so every table is read from the
  // same moment and a write landing mid-backup can't split related rows.
  const reads = tableEntries.length
    ? await db.batch(tableEntries.map((entry) => db.prepare(`SELECT * FROM ${quoteIdent(entry.name)}${where(entry.name)}`)))
    : [];
  const out = [`-- OC Scanner ${label} backup, ${new Date().toISOString()}`, 'PRAGMA defer_foreign_keys = true;', ''];
  // Every table exists before any row goes in, so foreign keys always resolve.
  for (const entry of tableEntries) out.push(`${entry.sql};`);
  let rows = 0;
  const staging = { next: 1, used: false };
  tableEntries.forEach((entry, index) => {
    const results = reads[index]?.results ?? [];
    if (results.length) out.push('');
    for (const row of results) {
      out.push(...rowStatements(entry.name, row, staging));
      rows += 1;
    }
  });
  if (staging.used) out.push(`DROP TABLE IF EXISTS ${quoteIdent(STAGING_TABLE)};`);
  const rest = master.results.filter((item) => item.type !== 'table');
  if (rest.length) out.push('');
  for (const entry of rest) out.push(`${entry.sql};`);
  out.push('');
  return { sql: out.join('\n'), tables: tableEntries.length, rows };
}
