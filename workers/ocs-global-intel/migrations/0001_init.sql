-- ocs-global-intel D1 schema. Apply with:
--   npx wrangler d1 migrations apply ocs-global-intel --remote
-- Items are kept 14 days. Snapshots are rebuilt by the cron and read by the API (one row per preset).

CREATE TABLE IF NOT EXISTS items (
  id          TEXT PRIMARY KEY,
  feed        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  family      TEXT,
  title       TEXT NOT NULL,
  summary     TEXT,
  lat         REAL,
  lon         REAL,
  at          TEXT NOT NULL,
  ends        TEXT,
  source      TEXT,
  outlet      TEXT,
  source_url  TEXT,
  license     TEXT,
  official    INTEGER NOT NULL DEFAULT 0,
  severity    INTEGER NOT NULL DEFAULT 0,
  magnitude   REAL,
  regions     TEXT,          -- JSON array of preset ids
  blocked     INTEGER NOT NULL DEFAULT 0,   -- 1 = protective-operations filter matched
  fetched_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS items_at ON items(at);
CREATE INDEX IF NOT EXISTS items_blocked_at ON items(blocked, at);

CREATE TABLE IF NOT EXISTS feed_health (
  feed          TEXT PRIMARY KEY,
  ok            INTEGER,
  last_attempt  TEXT,
  last_success  TEXT,
  last_error    TEXT,
  items         INTEGER,
  blocked       INTEGER
);

CREATE TABLE IF NOT EXISTS snapshots (
  name      TEXT PRIMARY KEY,   -- preset id, or 'top'
  json      TEXT NOT NULL,
  built_at  TEXT NOT NULL
);
