# M17 coordinator owner review HTTP boundary

This held slice defines the owner-only HTTP boundary for the already reviewed
coordinator admission, acceptance, and apply DAL. It is not a release
capability: the routes return the ordinary unavailable response unless both
configuration values below are present and the held 0033/0034 schema contract
is verified in the same transaction.

```text
MOMENTUM_ENABLE_COORDINATOR_HTTP=1
MOMENTUM_COORDINATOR_SCHEMA_MARKER=held-0033-0034
```

The canonical review is `GET /api/movement/coordinator/:runId`. It returns the
owner-scoped run, request, selection metadata, and immutable proposal artifact
after the typed reader verifies the artifact checksum and persistence recipe.
Run events, raw database rows, and source excerpts are not returned.

Acceptance and apply are separate explicit writes:

- `POST /api/movement/coordinator/:runId/accept` accepts the selected item IDs
  with the server-issued expected version, proposal version, artifact
  checksum, and selection fingerprint.
- `POST /api/movement/coordinator/:runId/apply` applies the previously accepted
  selection with a new request ID and returns the immutable apply result. Exact
  replays return the same result; stale or conflicting requests return 409.

Both writes require the existing same-origin check and `Cache-Control:
no-store`. The route does not admit coordinator requests, dispatch workers,
enqueue runs, expose a UI, or call providers. The held SQL files remain
outside the default migration runner; the runtime marker and same-transaction
table/constraint/trigger probe prevent accidental activation on the ordinary
schema.
