// D1 access. Every write comes from the cron; the HTTP API only reads.

const COLS = ['id', 'feed', 'kind', 'family', 'title', 'summary', 'lat', 'lon', 'at', 'ends', 'source', 'outlet', 'source_url', 'license', 'official', 'severity', 'magnitude', 'regions', 'blocked', 'fetched_at'];
const UPSERT = `INSERT INTO items (${COLS.join(',')}) VALUES (${COLS.map(() => '?').join(',')})
  ON CONFLICT(id) DO UPDATE SET title=excluded.title, summary=excluded.summary, lat=excluded.lat, lon=excluded.lon,
  at=excluded.at, ends=excluded.ends, source_url=excluded.source_url, severity=excluded.severity, magnitude=excluded.magnitude, regions=excluded.regions,
  blocked=excluded.blocked, fetched_at=excluded.fetched_at`;

export async function upsertItems(db, feed, items, nowIso) {
  const stmts = items.map((i) => db.prepare(UPSERT).bind(
    i.id, feed, i.kind, i.family || null, i.title, i.summary || null, i.lat ?? null, i.lon ?? null, i.at, i.ends || null,
    i.source || null, i.outlet || null, i.sourceUrl || null, i.license || null, i.official ? 1 : 0, i.severity || 0,
    typeof i.magnitude === 'number' ? i.magnitude : null, JSON.stringify(i.regions || []), i.blocked ? 1 : 0, nowIso,
  ));
  for (let k = 0; k < stmts.length; k += 50) await db.batch(stmts.slice(k, k + 50));
}

export function rowToItem(r) {
  let regions = [];
  try { regions = JSON.parse(r.regions || '[]'); } catch (e) {}
  return {
    id: r.id, feed: r.feed, kind: r.kind, family: r.family, title: r.title, summary: r.summary || '',
    lat: r.lat, lon: r.lon, at: r.at, ends: r.ends, source: r.source, outlet: r.outlet, sourceUrl: r.source_url,
    license: r.license, official: !!r.official, severity: r.severity || 0,
    magnitude: r.magnitude === null || r.magnitude === undefined ? undefined : r.magnitude, regions,
  };
}

export async function recentItems(db, sinceIso, limit = 4000) {
  const { results } = await db.prepare('SELECT * FROM items WHERE blocked = 0 AND at >= ? ORDER BY at DESC LIMIT ?').bind(sinceIso, limit).all();
  return (results || []).map(rowToItem);
}

// Slow-moving kinds (CISA vulnerability notices) stay listed for a week, not 48 hours.
export async function recentOfKind(db, kind, sinceIso, limit = 200) {
  const { results } = await db.prepare('SELECT * FROM items WHERE blocked = 0 AND kind = ? AND at >= ? ORDER BY at DESC LIMIT ?').bind(kind, sinceIso, limit).all();
  return (results || []).map(rowToItem);
}

export async function heldItems(db, sinceIso, limit = 200) {
  const { results } = await db.prepare('SELECT * FROM items WHERE blocked = 1 AND at >= ? ORDER BY at DESC LIMIT ?').bind(sinceIso, limit).all();
  return (results || []).map(rowToItem);
}

export async function nearbyItems(db, lat, lon, sinceIso) {
  // Rough box first (D1 has no geo index), exact distance in JS.
  const dLat = 1.5, dLon = 1.5 / Math.max(0.2, Math.cos(lat * Math.PI / 180));
  const { results } = await db.prepare('SELECT * FROM items WHERE blocked = 0 AND at >= ? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? ORDER BY at DESC LIMIT 200')
    .bind(sinceIso, lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
  return (results || []).map(rowToItem);
}

export async function prune(db, beforeIso) {
  await db.prepare('DELETE FROM items WHERE at < ?').bind(beforeIso).run();
}

export async function getHealth(db) {
  const { results } = await db.prepare('SELECT * FROM feed_health').all();
  return results || [];
}
export async function setHealth(db, h) {
  await db.prepare(`INSERT INTO feed_health (feed, ok, last_attempt, last_success, last_error, items, blocked) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(feed) DO UPDATE SET ok=excluded.ok, last_attempt=excluded.last_attempt,
    last_success=COALESCE(excluded.last_success, feed_health.last_success), last_error=excluded.last_error,
    items=COALESCE(excluded.items, feed_health.items), blocked=COALESCE(excluded.blocked, feed_health.blocked)`)
    .bind(h.feed, h.ok ? 1 : 0, h.lastAttempt, h.lastSuccess || null, h.lastError || null, h.items ?? null, h.blocked ?? null).run();
}

export async function putSnapshot(db, name, data, nowIso) {
  await db.prepare('INSERT INTO snapshots (name, json, built_at) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET json=excluded.json, built_at=excluded.built_at')
    .bind(name, JSON.stringify(data), nowIso).run();
}
export async function getSnapshot(db, name) {
  const r = await db.prepare('SELECT json, built_at FROM snapshots WHERE name = ?').bind(name).first();
  if (!r) return null;
  try { return { data: JSON.parse(r.json), builtAt: r.built_at }; } catch (e) { return null; }
}
