# ADR 0036 — Separate owner-approved HQ graph migration ledger

## Decision

Authored note relations and gallery occurrences use a dedicated graph migration
ledger, separate from the record migration ledger. The approved graph plan is
derived only from `dryRunEvidence.relationships` and `dryRunEvidence.attachments`
and binds every occurrence to the source manifest checksum and canonical note
destination. Repeated media occurrences get distinct attachment rows while
their bytes are deduplicated by the existing content-addressed blob ledger.

## Consequences

Graph rehearsal and apply can verify source bytes before opening the write
transaction, replay the exact approved scope, preserve unresolved candidate
source keys in ledger metadata, and refuse rollback after an owner edit. Asset
publication requires a verified private asset root unless an already-published
matching blob exists. The operator CLI owns orchestration and confirmation;
`scripts/vault/hq-graph.mjs` exposes the pure plan and database boundaries.
