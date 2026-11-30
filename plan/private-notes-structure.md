# Proposed private notes repository

Name pending Christian. Claude reviews before creation. This document contains structure only; do not place operational notes in the public IntelHQ repository.

- README.md: purpose, owners, access boundaries, workflow.
- tasks/P0-xxx.md: owner, status, dependencies, acceptance criteria, branch/commit, evidence, next action.
- handoffs/YYYY-MM-DD-task.md: from/to, scope, base/head, changes, tests, limitations, decisions needed, publication gate.
- decisions/YYYY-MM-DD-topic.md: decision, Christian's authorization, rationale, affected tasks, superseded decisions.
- sources/inventory.md: service/repository, owner, canonical location, data classification, freshness, auth mechanism, cost attribution. Never secret values.
- contracts/: versioned context, health, task and agent handoff contracts; links to implementation commits.

One owner per task. No concurrent hq.js edits. Track proposed, built, reviewed, approved-for-publication and deployed separately.

November 30 decisions: P0 is built early without changing gates; IntelHQ then Command Center then public features. Model API spending has a combined $10/month maximum, including the current digest. Future model work requires a shared budget ledger and a fail-closed spending gate before activation. This is an approved budget policy, not yet an implemented enforcement mechanism.

No credentials, income, held or newsroom-local records in context exports. Private repository identity and permissions remain pending; no repo created by this draft.
