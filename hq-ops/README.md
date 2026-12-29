# hq-ops: site health, backups and restore drills

Roadmap P13. Part of the `intelhq` Worker (`index.js` wraps `hq-worker.js`), so merging to `main` publishes it. It runs
every 5 minutes whether or not HQ is open. No AI calls, no secrets. Shown in HQ under System → Status → **Site health**.

| What | When (Pacific) | Where |
| --- | --- | --- |
| Health checks | Every 5 minutes | `checks.js`; saved to `health/state.json` in the private bucket `ocscanner-backups` |
| Backup of `hq-business` and `oc-election-wire` | 3 AM nightly, kept 30 days | `backup.js`; `backups/hq-business/`, `backups/elections/` |
| Backup of Command Center and its photos | 3 AM nightly | OCScanner-Admin `worker/backup/`; `backups/d1/`, `backups/media/` |
| Restore drill, one database at a time | 4 AM weekly; daily while one is failing | `drill.js`; results in `health/drills.json` |

The first backup and first drill don't wait for the hour: they run within minutes of publishing.

- **A state changes only after two checks in a row agree**, so one slow answer isn't an outage. `events` in
  `health/state.json` lists confirmed changes, newest first. P32 (exception alerts) can read that list.
- **The election backup leaves out** `feed_down`, `feed_up` and `feed_dark` rows of `issue_log` (about 7,000 a day).
- **Not backed up on purpose**, because they refill themselves: Global Intelligence, the AI digest, the liveries board.
- **The drill** loads the newest backup into the scratch database `ocs-restore-drill`, checks the links between tables,
  dumps it again and compares the text with the backup, then empties it. It refuses to touch a database that has tables but
  not its own marker table, so a wrong id in `wrangler.jsonc` can't wipe real data.
- `/ops/health` answers only on hq.ocscanner.media with a valid Cloudflare Access sign-in.
- The Worker can't check its own address (it's behind the sign-in). If the schedule stops, the panel says so after 20 minutes.

## Restoring for real

1. Cloudflare → R2 → `ocscanner-backups` → download the day's `.sql.gz`, then `gunzip` it.
2. `npx wrangler d1 create hq-business-restore`
3. `npx wrangler d1 execute hq-business-restore --remote --file=YYYY-MM-DD.sql`, then check a few counts.
4. Put the new database's id in `wrangler.jsonc` (`HQ_DB`) and publish. For elections, also change `elections/worker/wrangler.toml`.

For a mistake made in the last 30 days, D1 Time Travel on the live database is quicker. For Command Center, follow
OCScanner-Admin `docs/BACKUPS.md`: social posting must be turned off first.

Never commit a backup: this repository is public. The election one holds the phone-alert signing key.

## Undo

Revert the merge. Backups already made stay in the bucket. Tests: `node --test test/hq-ops.test.mjs`.
