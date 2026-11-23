# ADR M17-04: Disposable coordinator proposal-apply proof

## Status

Accepted for a bounded disposable proof only. This change does not own a
numbered migration, a coordinator receipt schema, a route, a worker path, or
the production apply capability.

## Decision

`applyCoordinatorSelectionProofInTransaction` exercises the reviewed M17
selection boundary against the existing M13 workspace tables. The caller must
create `m17_coordinator_apply_proof_receipts` as a temporary table in the same
database session. This makes replay evidence durable only for the disposable
session and fails closed if a production caller has not supplied the proof
table.

The proof takes the logical request advisory lock, returns an exact temporary
receipt replay before rereading mutable rows, then runs coordinator preflight,
locks Library sources followed by the shared M13 graph order (sorted project
advisory locks, quest endpoints, milestones, projects), reruns preflight, and
uses version-qualified updates. A changed request identity or selection is a
conflict; a source or target version change is stale; any transaction failure
rolls back all selected edits and the temporary receipt.

This slice applies only existing project and quest edits that do not move graph
endpoints. It can update bounded project name/description/checkpoint fields and
bounded quest title/notes/estimate/status/blocker fields. It preserves the
quest `source_item_id` and records the existing project event. New projects,
milestones, quests, prerequisite edits, parent/milestone changes, project
state transitions, queue/admission, assignments, equipment, and provider
execution remain explicitly unsupported until transaction-aware M13 helpers
and the additive coordinator schema are reviewed.

## Evidence

`tests/m17-coordinator-apply-proof.test.mjs` uses the deterministic coordinator
fixture and a disposable migrated database. It proves an injected late failure
leaves both project and quest unchanged, applies the selected group once,
preserves the canonical quest source link, replays the exact receipt without
new writes, rejects divergent reuse of the request ID, and rejects a stale
source/target attempt before further writes.

The proof is not a production release. A later implementation must replace the
temporary receipt with the inventoried additive schema and transaction-aware
M13 helpers, then add concurrent graph-writer and new-record/prerequisite
coverage before exposing owner approval or any route.
