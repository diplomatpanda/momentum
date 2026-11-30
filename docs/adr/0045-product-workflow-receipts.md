# ADR 0045: Local product workflow receipts

## Status

Accepted for the 57a–57j workflow slice.

## Decision

Store user-reviewed workflow drafts and resumable progress in one
`product_workflows` table keyed by workflow kind and an idempotent request ID.
Record workflow changes in the append-only `product_activity_events` ledger.
Keep backup evidence in a separate `verified_backup_receipts` table and expose
only rows that have a SHA-256 checksum, verifier, and verification timestamp.

## Consequences

The ten workflows share optimistic versioning and activity history without
introducing ten bespoke state machines. Payloads are intentionally inert JSON;
they are not prompts and do not trigger agents or external actions. The
workflow pages can be linked from navigation independently of existing Hideout,
camp, and weekly editor ownership. A future workflow that needs strongly typed
domain data must add a focused table rather than treating this payload as a
substitute.
