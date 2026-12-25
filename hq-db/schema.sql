-- HQ business data (D1 database "hq-business"): income, analytics and brand deals.
-- Reached only through hq-worker.js /business/sync, behind the owner's Cloudflare Access sign-in.
-- Never commit data exports from this database: the IntelHQ repository is public.
CREATE TABLE IF NOT EXISTS hq_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT OR IGNORE INTO hq_meta (key, value) VALUES ('rev', 0);
CREATE TABLE IF NOT EXISTS hq_records (
  kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (kind, id));
CREATE INDEX IF NOT EXISTS hq_records_rev ON hq_records (rev);
-- Every overwritten or deleted version is kept, so a mistake can be undone.
CREATE TABLE IF NOT EXISTS hq_versions (
  n INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, rev INTEGER NOT NULL, saved_at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS hq_keep_version AFTER UPDATE ON hq_records WHEN OLD.deleted = 0 AND OLD.data <> NEW.data
BEGIN INSERT INTO hq_versions (kind, id, data, rev, saved_at) VALUES (OLD.kind, OLD.id, OLD.data, OLD.rev, OLD.updated_at); END;
