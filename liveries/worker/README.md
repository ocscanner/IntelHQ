# livery-board Worker

The service behind **News & Weather → Special Liveries** in IntelHQ. It has two layers.

## Live layer (free, always on)

About every 10 minutes (`src/live.js`):

1. **A SoCal sweep:** one request for everything within 250 nm of SoCal, kept only for roster tails. It goes through the IntelHQ radar Worker (`oc-radar-proxy`, reached by the `RADAR` service binding in `wrangler.toml`), using only its adsb.lol answers; if that fails it asks adsb.lol directly. This is what the board depends on, and it's the same kind of request the IntelHQ radar makes.
   **Plus a worldwide lookup:** one request for every roster tail's transponder (hex) code (adsb.lol), so the cards can say where the rest are. From Cloudflare, adsb.lol sometimes refuses this one with "too many requests", so it's a bonus, run at most every 30 minutes and not for an hour after a refusal; in between, the last outside positions are kept (with `asOf`). A run succeeds if either part answers. `/status` and `/live` show the last 36 runs (`lastRun.history`).
2. **Each airborne tail's route from adsbdb.com, by callsign.** Cached 12 hours per callsign, and dropped if it doesn't fit where the plane actually is.
3. **Sorts the tails** into heading to a SoCal airport (with an arrival estimate from distance and speed), on the ground at one, just left one, or in the area. It saves that as `GET /live`.
4. **Logs every SoCal visit by day** (inbound flight, time on the ground, outbound flight), kept 30 days, plus where each tail was last seen. This log is the base for a daily flight queue.
5. **Fills in missing hex codes** over time: three roster jets still have none, so it asks adsb.lol by registration, which works once the plane flies.

**What actually starts each check:** Cloudflare runs the Worker's own schedule in whichever data center is least busy, and the free sources refuse those. So checks are started by requests to `/live` (which runs one in the background if the last good update is over 9 minutes old): the GitHub Actions workflow `.github/workflows/livery-ping.yml` every 10 minutes, plus anyone with the page open. The Cloudflare schedule no longer runs the live check (set `LIVE_ON_SCHEDULE = "1"` to bring it back); it still drives the optional AeroDataBox layer. Each run's data center is in `lastRun.history[].colo`.

No keys and no cost. adsb.lol's data is under the Open Database License (ODbL): any use, including on a public or commercial page, as long as it's credited, which the page does. Don't add adsb.fi or airplanes.live: they're for personal, non-commercial use only.

**Routes are private for now.** adsbdb's route data can't be published without permission from its author, David J Taylor, so origins, destinations and "Heading in" show in IntelHQ but are left out of `/edition`. Once he agrees, set `PUBLIC_ROUTES = "1"` in `wrangler.toml` and credit him on the page. The free alternative (Virtual Radar Server standing data, CC0) was tested on Dec 29, 2026 and matched only 15 of 64 flights the board had logged, so it isn't usable. `/live` still carries routes and has no sign-in.

Routes:

- `GET /live`: public. Live positions, SoCal visits by day (last 7), and last seen per tail.
- `GET /run-live?key=ADMIN_KEY`: runs a live check right away.

## Schedule layer (optional, AeroDataBox, off without a key)

With an AeroDataBox key it also reads each SoCal airport's arrivals and departures board at the `RUN_PLAN` times. That adds tomorrow's planned flights, which the free layer can't see. Without `RAPIDAPI_KEY` it makes no calls and logs nothing, and the page hides the schedule section.

The rest of this file is about the schedule layer.

## When it checks

| Time (Pacific) | Covers | AeroDataBox calls |
|---|---|---|
| 6 AM | today | 14 (7 airports × two 12-hour windows) |
| 6 PM | today and tomorrow | 28 |

A complete check replaces that day's flights, so a plane swapped off a flight drops off the board. Airlines often assign a specific plane only a day ahead or less, so tomorrow fills in more at the 6 PM check.

## Cost

Each call is 2 AeroDataBox units: 42 calls = 84 units a day, **about 2,500 units a month**.

| AeroDataBox plan (RapidAPI) | Units/month | Fits? |
|---|---|---|
| Basic (free) | 400 | About 5 days. Good for testing. Requires crediting AeroDataBox (the page footer does). |
| **Pro, $8/mo** | 5,000 | **Yes**, with room for a midday refresh. |

Cloudflare: runs on the paid Workers plan at a negligible cost.

## One-time setup

1. **AeroDataBox key.** On rapidapi.com, open AeroDataBox → **Pricing** → subscribe (Basic to test, Pro to run). Copy the **X-RapidAPI-Key** from the API's playground.
2. **Worker.** Cloudflare → **Workers & Pages** → **Create** → **Import a repository** → `ocscanner/IntelHQ`.
   - Project name: `livery-board`
   - Root directory: `/liveries/worker`
   - Deploy command: `npx wrangler deploy -c wrangler.toml`

   The `-c` matters: without it Wrangler picks up the IntelHQ site's own `wrangler.jsonc` from the repo root. The first build creates the KV storage and the 15-minute schedule. Then turn off preview builds (Settings → Builds), since a preview has no key or storage.

   You can also paste `src/index.js` into a Hello World Worker and add the KV binding `BOARD`, the variables from `wrangler.toml`, and a `*/15 * * * *` cron by hand.
3. **Secrets** (Settings → Variables and Secrets, type Secret): `RAPIDAPI_KEY` (your key) and `ADMIN_KEY` (any password you choose; unlocks the links below).
4. **Test with one airport** (2 calls), replacing `YOURPASSWORD`:

   ```
   https://livery-board.ocscannernews.workers.dev/run?key=YOURPASSWORD&airports=SNA
   ```

   Then run all airports: `/run?key=YOURPASSWORD&day=both`. Open `/board`, then News → Special Liveries.

## Checking on it

`/status?key=YOURPASSWORD` shows this month's call count, the last run (how many roster flights it matched), which days are fully checked, and the last error:

- **429:** rate limited or out of quota. It retries every 15 minutes and gives up on that check after an hour.
- **401 / 403:** wrong key or no AeroDataBox subscription. The run stops.

## Settings (`wrangler.toml`)

| Name | Default | What it does |
|---|---|---|
| `RUN_PLAN` | `6:today,18:both` | When to check (Pacific hour) and which days: `today`, `tomorrow` or `both`. Add `12:today` for a midday refresh (+14 calls a day). |
| `SUBREQUEST_BUDGET` | `150` | Calls per wake-up. On the free Workers plan set 40; a check then runs in batches 15 minutes apart. |
| `ROSTER_URL` | raw GitHub `liveries.json` | Where the tail list comes from. |

Change settings in `wrangler.toml` and push. Dashboard changes get overwritten by the next build.

## Tests

```bash
cd liveries/worker && npm install && npm test
```

They run the Worker against a fake AeroDataBox airport board and fake storage: matching by tail number and transponder code, SoCal-to-SoCal flights saved once, day replacement, batching, test runs, rate limits, a bad key, and the routes.

## Editions for the public page

`GET /edition` serves the latest twice-daily snapshot for the ocscanner.media Special Liveries page (`/edition?list=1` lists the last 14 days, `/edition?date=YYYY-MM-DD&slot=morning` gets one). The first successful live check after each hour in `EDITION_HOURS` (Pacific, default `6,15`) makes it (`src/edition.js`):

- **Parked**: planes on the ground at a SoCal airport, from the visit log. Parked planes often switch their transponders off, so a plane last seen on the ground (and not seen leaving or flying since) counts for up to 18 hours; `overnight` marks one parked before midnight.
- **Heading in**: inbound right now, with an arrival estimate. Only with `PUBLIC_ROUTES` on.
- **Seen today**: every SoCal stop logged so far today.

