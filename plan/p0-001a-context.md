# P0-001a context contract

Client-side preview only. No endpoint, MCP transport, credentials, agent activity, or cost accounting is implemented.

`p0-context-1` has this fixed shape (timestamps are ISO 8601 UTC or null):

```json
{
  "schemaVersion": "p0-context-1",
  "builtAt": "2026-11-30T00:00:00.000Z",
  "excluded": ["held", "income", "credentials", "newsroom-local"],
  "digest": {"generatedAt": null, "checkedAt": null, "readStatus": "not-checked"},
  "gi": {
    "snapshotRef": {"id": "socal", "builtAt": "2026-11-30T00:00:00.000Z"},
    "checkedAt": null,
    "readStatus": "not-checked",
    "feeds": [{"id": "usgs", "state": "ok", "lastSuccess": null, "lastAttempt": null}]
  },
  "agents": {"claude": "not-connected", "codex": "not-connected"}
}
```

- snapshotRef is null until a snapshot time is available. `socal` is the existing snapshot name used by /gi/v1/health, paired with builtAt; it is not an invented immutable snapshot UUID. P0-002/003 must reconcile future versioned snapshot IDs with the server contract.
- readStatus: not-checked, ok, failed. Failed checks retain last-known feed metadata but explicitly mark the read failed.
- Feed states: off, limited, stale, ok, failing, in that precedence order.
- Health fetch allowlist: same-origin GET /gi/v1/health only. No /gi/v1/held, /gi/* proxy, or /gi/v1/brief reconstruction.
- Context includes no digest text, feed errors, terms, headlines, newsroom-local data, income, credentials, or held items. It is constructed field-by-field rather than serializing application state.
- Legacy digest `ts` means fetch time, never generation time. Old records display generation time unknown. Worker `timestamp` becomes generatedAt; browser request time becomes checkedAt.
- Digest fetch remains the legacy POST /ai-digest until P0-001b. It can cause a model call when KV is empty. AI Ops health refresh itself calls only GI health; the existing application digest scheduler remains active.

Digest readStatus derives from persisted checkOk: true = ok, false = failed, absent = not-checked (including legacy caches). A recent checkedAt is an attempt time, never evidence of success. UI GI timestamps are local; context timestamps remain ISO. Feed labels are display-only; context keeps IDs.
