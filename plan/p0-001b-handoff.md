# P0-001b handoff — prepared, not published

Owner Codex; reviewer Claude. Branch p0-digest-read builds on P0-001a; review/merge a first or review this cumulative diff explicitly.

GET /ops/digest on canonical HQ reads only DIGEST_KV key digest. Returns status ok or no-data; missing binding/storage error fails closed. No Anthropic calls, proxy fallback, generation, KV writes or local-host exceptions. Live News switches to this route; AI Ops receives its metadata.

The KV binding is NOT capability-level read-only: Cloudflare exposes write methods, but this handler uses only get. Access is enforced by the existing Cloudflare edge policy, not hostname checks alone. Before Christian says publish, Claude must verify Access covers /ops/digest, alternate host denial, the live namespace identity, and the existing digest cron/version. No changes to the existing generator or its external endpoint/auth are included.

$10/month combined model budget includes digest. This patch adds no model calls but does not enforce the generator's budget or repair its existing public endpoint. Those remain explicit follow-up work before future model calls are added.

Validation: node --test test/ai-ops.test.cjs test/ops-digest.test.mjs; syntax and diff checks. Live Access/deployment and browser checks remain pending. No deploy, merge or tracker edits. P0-001a documents describe its original milestone; this note supersedes their legacy-read limitation only after b is published.

Review follow-up: F1–F3 carried forward. Service worker explicitly bypasses /ops/ (including offline); test verifies no interception. Rollback: revert b's frontend route and Worker binding/config together to the reviewed a commit, bump the service-worker cache/version and deploy only with Christian's authorization. Do not delete or overwrite shared KV. A rollback reintroduces a's legacy seeding limitation. No Anthropic key is bound in intelhq configuration.
