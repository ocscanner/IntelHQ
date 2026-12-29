# hq-ops: site health, alerts, backups and restore drills

Roadmap P13, P29 and P32. Part of the `intelhq` Worker (`index.js` wraps `hq-worker.js`), so merging to `main` publishes it. It runs
every 5 minutes whether or not HQ is open. No AI calls, no secrets. Shown in HQ under System → Status → **Site health**.

| What | When (Pacific) | Where |
| --- | --- | --- |
| Health checks | Every 5 minutes | `checks.js`; saved to `health/state.json` in the private bucket `ocscanner-backups` |
| Phone alerts and the morning summary | After each check; summary from 7 AM | `alerts.js`; settings and devices in `health/alert-settings.json`, what was sent in `health/alert-log.json` |
| Phone alert for a weather post waiting for approval | After each check | `weather-drafts.js`; reads and deletes Command Center's notes in `alerts/weather/` |
| Backup of `hq-business` and `oc-election-wire` | 3 AM nightly, kept 30 days | `backup.js`; `backups/hq-business/`, `backups/elections/` |
| Backup of Command Center and its photos | 3 AM nightly | OCScanner-Admin `worker/backup/`; `backups/d1/`, `backups/media/` |
| Restore drill, one database at a time | 4 AM weekly; daily while one is failing | `drill.js`; results in `health/drills.json` |

The first backup and first drill don't wait for the hour: they run within minutes of publishing.

- **A state changes only after two checks in a row agree**, so one slow answer isn't an outage. `events` in
  `health/state.json` lists confirmed changes, newest first.
- **The election backup leaves out** `feed_down`, `feed_up` and `feed_dark` rows of `issue_log` (about 7,000 a day).
- **Not backed up on purpose**, because they refill themselves: Global Intelligence, the AI digest, the liveries board.
- **The drill** loads the newest backup into the scratch database `ocs-restore-drill`, checks the links between tables,
  dumps it again and compares the text with the backup, then empties it. It refuses to touch a database that has tables but
  not its own marker table, so a wrong id in `wrangler.jsonc` can't wipe real data.
- `/ops/health` answers only on hq.ocscanner.media with a valid Cloudflare Access sign-in.
- The Worker can't check its own address (it's behind the sign-in). If the schedule stops, the panel says so after 20 minutes.

## Phone alerts

Turned on per device under Status → Site health → **Phone alerts**. On an iPhone, HQ must be opened from its Home Screen icon.

- **One alert when a check is confirmed DOWN** (5 to 10 minutes after it breaks). Nothing more while it stays down, nothing
  when it recovers, and at most one in 6 hours if it keeps flapping. Several failures at once make one alert.
- **11 PM to 7 AM, only `Sites` failures alert.** Anything else waits for 7 AM, and is dropped if it fixed itself.
- **Warnings and recoveries** are only in the morning summary, which goes by email if one is set, otherwise as a phone alert.
- **Email is the backup path**, used only when no phone accepted the alert. It must be a verified destination address in
  Cloudflare Email Routing, which makes it free.
- **Practice** makes a pretend check fail for 25 minutes, through the same path as a real one. This is the drill's
  "a forced feed failure sends exactly one alert".
- **What it can't tell you:** if HQ's Worker or the private bucket itself stops, no alert can be sent. The missing morning
  summary is the sign.
- The signing key is copied once from the election database, because a browser allows one key per app and the Elections desk
  alerts already use it. The sending code is `elections/worker/src/push.js`; keep that file if the election service is retired.
- **Weather drafts** (P37): Command Center leaves a note for each new draft and removes it if the draft is withdrawn. Warnings
  alert at any hour; watches and advisories wait for 7 AM. Tapping the alert opens the approval page.
- Away Mode narrows this further: see below.

## Away Mode

The switch for the weeks the owner is away (`mode.js`, saved in `health/mode.json`). Status → Site health → **Away Mode**.

| | Normal | Away Mode |
| --- | --- | --- |
| Alert at once | Anything down (11 PM to 7 AM, only sites) | Only a site outage or failed publishing, at any hour |
| Weather post waiting for approval | Phone alert for each | Phone alert for warnings only |
| Morning summary | Every day | Sundays, and any morning something is down |
| Command Center emails | Approval reminder daily, agent recap twice a week | Both on Sunday only. The failed-post email is unchanged |
| Automatic social posts | As set in Command Center | Wait for the owner's approval |
| AI-written stories on a schedule | Publish on time | Publish only if a person approved that exact version, otherwise held |
| Posts and stories already approved | Go out on time | Go out on time |

- **Dates** start and end it by themselves (Pacific days, both included). Nothing starts until dates are saved or it is turned on.
- **By hand** always wins: on before the dates (for the drill) still ends on the last day; off before them doesn't cancel them;
  off during them stays off.
- **Override:** "Normal for 24 hours" brings everything back, then it goes quiet again by itself. The owner can also publish a held
  story, approve or pause posts, or put up the banner at any time without touching the mode.
- **Command Center** reads `active` every few minutes (OCScanner-Admin `worker/away-mode.ts`) and reports back in
  `health/command-center.json`, shown as **Publishing schedule**. A failed scheduled story, or 3 hours without a report, is a real alert.
- If the mode can't be read, HQ stays loud and Command Center holds automatic posts.
- **Drill:** turn it on, press Practice (exactly one alert should arrive), press "Normal for 24 hours", then turn it off.

## Restoring for real

1. Cloudflare → R2 → `ocscanner-backups` → download the day's `.sql.gz`, then `gunzip` it.
2. `npx wrangler d1 create hq-business-restore`
3. `npx wrangler d1 execute hq-business-restore --remote --file=YYYY-MM-DD.sql`, then check a few counts.
4. Put the new database's id in `wrangler.jsonc` (`HQ_DB`) and publish. For elections, also change `elections/worker/wrangler.toml`.

For a mistake made in the last 30 days, D1 Time Travel on the live database is quicker. For Command Center, follow
OCScanner-Admin `docs/BACKUPS.md`: social posting must be turned off first.

Never commit a backup: this repository is public. The election one holds the phone-alert signing key.

## Undo

Revert the merge. Backups already made stay in the bucket. Tests: `node --test test/hq-ops.test.mjs test/hq-alerts.test.mjs test/hq-mode.test.mjs test/weather-drafts.test.mjs`.
