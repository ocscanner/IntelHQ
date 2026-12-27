# Income (P08)

IntelHQ → 💼 Business → 💵 Income, or full screen at `income/`.

Owner income in one place: X payouts (ad revenue share, subscriptions), X Money, Ko-fi, Venmo,
Fourthwall merch, sponsorships, other. Totals, change vs the previous period, revenue by month,
by source, by where it was paid, X payout periods (per-day average), CSV import and export, backups.

## Where the data lives
In HQ's private database (Cloudflare D1 `hq-business`, schema in `hq-db/schema.sql`), reached only through
`hq.ocscanner.media/business/sync` in `hq-worker.js`. That route verifies the Cloudflare Access sign-in itself
(signature, issuer, expiry) and refuses every other address. Brand Deals (`deals/`) uses the same route.

- Each browser keeps a working copy in localStorage, so the page opens at once and works offline.
  `hq-sync.js` sends changes and brings in what other devices changed: on open, after each save, when the tab
  comes back into view and every 5 minutes. The line under the title says whether everything is saved.
- If two devices change the same entry, the later edit wins. Replaced and deleted versions stay in `hq_versions`.
- Clearing a browser's data deletes nothing at HQ; the copy comes back at the next visit.
- On any other address (`ocscanner.github.io/IntelHQ`) nothing is sent and data stays on that device.
- Follower goals, marks and firsts (Growth → X) are one `growth` record, id `x-milestones`.
- **Never commit income, analytics or deal data here. This repository is public.**

## Rules
- Every entry has a kind: revenue, expense, tax or transfer. **Only revenue is counted.** Expenses,
  taxes and transfers (e.g. Venmo → bank) are kept for the record and shown separately.
- Amounts are whole cents. Net = what arrived; if only gross and fees are given, net = gross − fees.
- CSV import never reads payer names or messages; a sponsor name is kept only for sponsorships.
- Text that looks like an account or card number (9+ digits) is refused.
- Imports skip rows already saved (transaction ID, or date + amounts), skip pending/failed rows, and
  can be undone as a batch. Our own CSV export imports back exactly.
- Exported CSV cells starting with = + - @ are prefixed with ' so spreadsheets don't run them.
- Every add, edit, delete, import, undo, export, backup and restore is written to History.

## Files
| File | What |
|---|---|
| `income-core.js` | All the math and CSV handling (no page code), tested |
| `app.js` | The page |
| `hq-sync.js` | Saving to HQ, tested in `test/business.test.mjs` |
| `growth-core.js`, `growth.js` | Growth view: followers and views by month next to income |
| `page.css` | Styles, shared with Brand Deals |
| `index.html` | Layout |
| `theme.js` | Light/dark before first paint |
| `test/income-core.test.js` | `node --test income/test/*.test.js` (also runs on GitHub: "Income tests") |

## Deploy and roll back
Goes live with IntelHQ when the branch is merged to `main` (GitHub Pages and the `intelhq` Worker).
The Worker needs the D1 binding `HQ_DB` (in `wrangler.jsonc`). Optional: set `HQ_ACCESS_AUD` to the HQ Access
application's audience tag. Roll back with `git revert` of the merge; the database and each device's copy are untouched.

## X analytics (Nov 21, 2026)
Income → **X analytics**. Pairs X's account analytics with the X payouts in Income to learn what a payout is
worth per 1,000 **verified** views, then shows this period's pace, a per-payout goal, the 90-day
eligibility count, and which posting habits get more verified views. Math in `x-core.js`, page in `x-app.js`.

- Import: x.com/i/account_analytics → Overview → Export, once with the Verified filter on and once off.
  The importer reads X's columns (Date, Impressions, … Create Post, Video views, Media views) and detects
  the Verified file (file name, or blank video/media columns); the dialog lets you correct it.
- Stored on this device (`ocs-xanalytics-v1`) and included in the Income backup file.
- Payout windows: Revenue Sharing entries carry their period. Original Content Rewards entries only have a
  pay date (always a Friday); the window is the 14 days ending the Tuesday before it (`endBefore` = 3 days,
  Christian, Nov 21, 2026; changeable in Settings).
- Rate = median $ per 1,000 verified views over the last N complete payouts (default 6). Estimates only:
  X pays on unique Premium Home-timeline views of original posts, which the export doesn't separate out.
- Never commit real analytics exports to this public repo; tests use made-up data.
