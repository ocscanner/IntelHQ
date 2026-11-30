# P0-001a regression list

Automated: `node --test test/ai-ops.test.cjs`; syntax-check ai-ops.js, hq.js, briefing.js, sw.js.

Before publish, browser review on the proposed branch:
- AI Ops appears in sidebar, legacy navigation, and #aiops deep link; Status and Live News remain usable.
- AI Ops health refresh calls GET /gi/v1/health only; missing/failed/limited/off feeds are distinguishable.
- Context preview references the existing socal snapshot and contains only contract fields.
- Claude and Codex show Not connected, without invented costs/activity.
- Live News fetches with zero displayed headlines; shows Generated from Worker time and Last checked separately.
- Legacy cached digest shows generation time unknown. HTTP/JSON/network failure marks AI Digest (Worker) failing in Status, while retaining saved digest.
- New service-worker cache includes ai-ops.js; changed scripts have new ?v= values.
- Narrow navigation smoke check: Briefing, Global Intelligence, Status, Live News, AI Ops; mobile sidebar and context wrapping.

No live digest refresh is required for review: use mocked responses to avoid empty-KV model calls. Worker, config, Access, deployment, income and newsroom changes are out of scope.
