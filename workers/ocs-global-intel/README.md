# ocs-global-intel: Global Intelligence (Layer 1)

Collects public, keyless feeds every 5 minutes, groups duplicates, labels each group
**Official / Corroborated / Unverified**, drops anything matching the protective-operations filter,
and serves read-only snapshots to IntelHQ. Assessment and decisions: Claude Doc
https://claude.ai/artifact/DofGpvdDYapUUPzQbLSrqy (project summary `intelhq/osiris-assessment.md`).

- **No secrets, no AI calls, no writes** through the API. $0 extra: runs on the existing Workers Paid plan.
- **Not public.** No workers.dev address, no route. It's reached only through service bindings:
  `intelhq` (at `hq.ocscanner.media/gi/*`, behind Cloudflare Access, owner only) and `oc-radar-proxy`
  (for the AI Intel Digest). A request from the internet (it carries `CF-Connecting-IP`) gets 403.

## Feeds

| Feed | Every | Source | Terms |
| --- | --- | --- | --- |
| `usgs-world` | 5 min | USGS M2.5+ past day | Public domain |
| `usgs-socal` | 5 min | USGS M2+ in the SoCal box, 24 h | Public domain |
| `nws-socal` | 5 min | NWS active alerts, CA, kept for 9 SoCal counties (SAME codes) | Public domain |
| `nws-us` | 10 min | NWS Severe/Extreme, warnings only | Public domain |
| `gdacs` | 10 min | GDACS RSS | EC JRC, attribution |
| `eonet` | 30 min | NASA EONET open events, 10 days | NASA, citation |
| `nifc` | 10 min | NIFC WFIGS active wildfires (100+ acres, or any in CA) | Public |
| `swpc` | 15 min | NOAA K-index and GOES flares (items only at Kp ≥ 5 or M/X flares) | Public domain |
| `gdelt` | 5 min, one preset per run | GDELT DOC API (US, Middle East, Indo-Pacific, Space queries) | Headlines + links, citation |
| `rss-world` | 10 min | BBC World, Al Jazeera, Guardian World, NPR World, CNA, Times of Israel | Headlines + links |
| `cisa-kev` | 60 min | CISA Known Exploited Vulnerabilities, entries added in the last 14 days (US list, kind `cyber`, kept 7 days; never in `/v1/top` or auto-sent to Discovery) | Public domain |
| `ais` | 5 min, listens 20 s | aisstream.io vessel positions, Point Conception to the border incl. the Ports of LA/Long Beach. **Map layer only** (`ships` snapshot), never items. **Off until the Worker secret `AISSTREAM_KEY` is set** | Free key from aisstream.io |

Not used from OSIRIS (checked Nov 29): `/api/conflicts` and `/api/frontlines` (scrape Liveuamap and DeepStateMap), `/api/country-risk` (hand-assigned list OSIRIS says not to cite), `/api/maritime` (runs on the site owner's aisstream key; we use our own), `/api/cyber-threats` (pull CISA directly instead), `/api/transit` (no OCTA feed), Cloudflare Radar (CC BY-NC).

Not used (licence or method): OpenSky, adsb.fi, OpenSanctions, Liveuamap, DeepStateMap, Telegram.

## Routes (GET only)

`/v1/health` · `/v1/presets` · `/v1/items?preset=socal|us|mideast|indopac|space[&kind=]` ·
`/v1/top?n=10` (official or corroborated, for the digest) · `/v1/brief?preset=` (template, no AI) ·
`/v1/cameras?bbox=w,s,e,n` (Caltrans, California) · `/v1/cameras?near=lat,lon&km=8` (nearest 6) · `/v1/ships` (AIS layer; `off:true` without a key) · `/v1/dossier?lat=&lon=` (Wikipedia + items within 150 km, 72 h) ·
`/v1/held?hours=72` (items the protective-operations filter held back; owner-only reading list)

## Rules built in

- **Verification** is set here only: `official` (USGS, NWS, GDACS, NASA, NIFC, NOAA), `corroborated` (2+ outlets),
  `unverified` (one outlet or a GDELT signal). "Verified" exists only in hq, set by you.
- **Protective-operations filter** (`src/denylist.js`): Secret Service/USSS, protectees, motorcades, VIP movement,
  presidential airlift callsigns and similar. Matches are stored with `blocked = 1`, counted in `/v1/health`, and
  never appear in any list, brief, digest input or Discovery candidate. They are listed only by `/v1/held`, which hq
  shows on its own page (Intel → **Held: Protective Ops**, `held-ops.js`): headlines with source links and the rule that
  matched, no locations, no map, no send/copy/draft buttons, nothing fed to the Briefing or any AI.
- **Public digest bar** (`/v1/top`): official with severity ≥ 2, anything official in SoCal, or a story 3+ outlets carry.
- **NWS times**: `ends` (when the hazard ends), never the message `expires`.

## Turning on ship tracking (AIS)
1. Sign up at aisstream.io (free) and create an API key.
2. Cloudflare dashboard → Workers & Pages → `ocs-global-intel` → Settings → Variables and Secrets → Add → type **Secret**, name `AISSTREAM_KEY`, paste the key → Deploy.
3. Within 5 minutes the Feeds panel shows "Ships (AIS…)" green and the **Ships** box on the SoCal map works. Remove the secret to switch it off again.

## Cameras in hq
Statewide Caltrans (about 2,900). Green dots have live HLS video (wzmedia.dot.ca.gov, CORS open; checked from hq Nov 29: 11 of 12 OC streams answered). Click a dot or a preview for the viewer: live video via hls.js 1.7.4 (light build, vendored at `assets/vendor/hls/`, Apache-2.0) or native HLS on iPhone, falling back to the still (refreshed every minute) when a stream is down. Zoom 12+ shows still previews for the 8 cameras nearest the map centre. Camera wall: up to 9 pinned cameras per device (localStorage `ocs-gi-wall`), up to 4 playing live. "Cameras nearby" on any California item lists the 6 closest within 8 km.

## Tests

```
cd workers/ocs-global-intel
npm test                      # node --test, no dependencies (Node 22.5+ for node:sqlite)
```

## Live (published Nov 29, 2026, ~2:16–2:35 PM PT)

| Piece | Value |
| --- | --- |
| D1 | `ocs-global-intel`, id `a6ccbfdd-20e5-48fc-a0a4-3af06baed755`, migration `0001_init.sql` applied (recorded in `d1_migrations`) |
| Worker | `ocs-global-intel`, modules from `ba61c02`, cron `*/5 * * * *`, workers.dev and preview URLs **off**, binding `DB` |
| intelhq | `main` `ba61c02` (Workers Builds), `hq-worker.js` + `GLOBAL_INTEL` binding; `/gi/*` answers on hq.ocscanner.media only |
| oc-radar-proxy | version `20ed1d32` (code = `ba61c02` `src/index.js`, uploaded through the dashboard API), bindings `ANTHROPIC_API_KEY` (kept), `DIGEST_KV`, `GLOBAL_INTEL`; cron unchanged `0 5,16,22 * * *` |
| First live run | 8 of 10 feeds OK. NASA EONET answered 429 and GDELT 429 then a 20 s timeout: both rate-limit Cloudflare's shared addresses. 429s now back off 4x and show as "limited" |

Deployed from Chrome through the dashboard's own API (no tokens), so the steps below were done by hand; they still
work with Wrangler.

## Deploy steps (reference)

Wrangler looks for `.json/.jsonc` config in parent folders **before** a local `.toml`. This folder therefore uses
`wrangler.jsonc`, so a plain `npx wrangler deploy` here deploys this Worker. (For `oc-radar-proxy` and
`elections/worker`, always pass `-c wrangler.toml`.)

1. **Database:** `npx wrangler d1 create ocs-global-intel`, then put the printed `database_id` into `wrangler.jsonc`
   and commit it (an identifier, not a secret).
2. **Tables:** `npx wrangler d1 migrations apply ocs-global-intel --remote`
3. **Worker:** `npx wrangler deploy` in this folder. It has no public address; the cron starts at once.
4. **Check (5–10 min later):** `npx wrangler tail ocs-global-intel` shows `[global-intel] collected …` with each feed `ok`.
5. **Before merging:** in the dashboard, confirm the `oc-election-wire` build's deploy command passes
   `-c wrangler.toml` (the root `wrangler.jsonc` now has `main` and a service binding).
6. **hq:** merge `global-intel` into IntelHQ `main`. Workers Builds redeploys `intelhq` with `hq-worker.js` and the
   `GLOBAL_INTEL` binding. Step 3 must come first, or that build fails on the missing service.
7. **Digest:** `oc-radar-proxy` → Settings → Bindings → add Service binding `GLOBAL_INTEL` → `ocs-global-intel`,
   then paste the new `workers/oc-radar-proxy/src/index.js` into the editor (or `npx wrangler deploy -c wrangler.toml`
   in that folder). Without the binding the digest keeps working from RSS only.
8. **Look:** hq.ocscanner.media/hq.html#global (desktop and iPhone), Status tab rows "Global Intelligence" and
   "Global Intelligence feeds", Briefing timeline, Discovery Inbox (topic Global). Next scheduled digest.

### Rollback, one line each

| What | Undo |
| --- | --- |
| hq page and `/gi/*` | `git revert` the merge on IntelHQ `main` (restores assets-only `wrangler.jsonc`) |
| Digest inputs | Remove the `GLOBAL_INTEL` binding from oc-radar-proxy (digest falls back to RSS), or roll back its version |
| This Worker | Workers & Pages → ocs-global-intel → Delete (after the two steps above) |
| oc-radar-proxy code | Workers & Pages → oc-radar-proxy → Deployments → roll back to the version before `20ed1d32` (identical to `f769ef4`'s `src/index.js`) |
| Data | `npx wrangler d1 delete ocs-global-intel` (public feed copies only, nothing else stored) |

## Local check

```
npx wrangler d1 migrations apply ocs-global-intel --local
npx wrangler dev --var ALLOW_DIRECT:1 --test-scheduled     # then open /__scheduled, then /v1/health
# hq + this Worker together, from the repo root:
npx wrangler dev -c wrangler.jsonc -c workers/ocs-global-intel/wrangler.jsonc --var ALLOW_LOCAL_GI:1 \
  --persist-to workers/ocs-global-intel/.wrangler/state     # open http://localhost:8787/hq.html#global
```
