# livery-board Worker

The flight schedule service behind **News → Special Liveries** in IntelHQ.

Twice a day it pulls each SoCal airport's arrivals and departures board from AeroDataBox (LAX, SNA, LGB, BUR, ONT, SAN, PSP), picks out flights flown by a plane on the special-livery roster, and saves them in Cloudflare KV. The tracker page (`liveries/index.html`) reads them from `GET /board`. Page visitors never call AeroDataBox, so the cost doesn't change with traffic.

- **Matching:** by tail number, or by transponder code when the board leaves the tail number out.
- **Cost doesn't depend on the roster.** Adding liveries to `liveries/liveries.json` costs nothing extra.
- **Tail list:** read from GitHub, so updating `liveries.json` updates what gets matched.
- **Address:** `https://livery-board.ocscannernews.workers.dev`. If it's different, change `BOARD_URL` near the top of the script in `liveries/index.html`.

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
