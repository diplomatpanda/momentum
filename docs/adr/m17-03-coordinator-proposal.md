# ADR M17-03: Coordinator proposal and reviewed subset apply

## Status

Proposed for M17-03 design review. No runtime, SQL, provider, or schema
change is included in this ADR. The filename is intentionally M17-specific;
numeric ADR 0023 is already occupied by the M20/M23 portable note-relation
recovery decision on the current main line.

## Decision

The coordinator produces one versioned, checksum-protected proposal artifact
and keeps owner edits as validated, versioned run events. Applying a selected
subset reuses the M13 project, quest, milestone, and prerequisite policy inside
one transaction and appends an idempotent receipt. Assignment and equipment
recommendations remain advisory and require separate M21 preflight and owner
confirmation before any enqueue or grant.

The future request target is `assistant_requests.kind = 'coordinator'` and the
future run target is `agent_runs.run_kind = 'assistant_coordinator'` with
`assistant_request_id` as its sole target (`quest_id` and `content_item_id` are
null). This is an additive extension of migration 0018's guide-only checks;
existing `guide` requests, one-target semantics, request-ID idempotency, and
filtered open-run behavior remain unchanged. The current migration baseline is
0018 plus 0019, so activation waits for an inventoried additive migration after
0019 and an explicit compatibility release.

The owner-visible selection is bound to a server-issued fingerprint: canonical
sorted item IDs, every existing record's expected version, each exact command
payload checksum, proposal version, and immutable artifact checksum. Apply
accepts that fingerprint, then transactionally rebuilds and compares it after
locking. It applies server-held payloads only. An exact request replay returns
the original receipt; any changed run, selection, expected version, proposal
version, artifact checksum, or item identity fails closed.

The selection fingerprint uses domain-separated SHA-256 over the UTF-8 bytes of
`momentum:m17-coordinator-selection:v1\0` plus the existing M20
`canonicalJson` output. That implementation sorts object keys by JavaScript
UTF-16 code units, preserves array order, preserves string normalization,
emits explicit `null`, and rejects undefined or non-finite values. Selection
items are pre-sorted by item ID using the same comparator; `null` expected
versions mean new records only.

Coordinator graph writes adopt the existing M13 lock contract, in this order:

1. sorted per-project graph advisory locks;
2. sorted quest endpoint rows;
3. sorted milestone endpoint rows; and
4. sorted project rows.

The prerequisite writer already uses advisory → endpoints → project. M13
milestone writers must join the same graph lock and milestone phase before
coordinator apply is implemented. Cross-project moves sort both project IDs
before any row lock. Cycle, parent, same-project, archive, active-run, and
optimistic-version checks happen after locks, proving that concurrent graph
writers cannot both commit against the same state and that a late failure
rolls back the full subset.

Apply also locks and rechecks every mutable source version. Library rows are
locked first (sorted IDs), then the shared M13 advisory → quest endpoints →
milestones → projects order is taken. Project checkpoints use the project row
version; quest sources use the quest row version; Library sources use the row
version plus the current body checksum. Every selected target uses a
version-qualified CAS and requires one affected row. A source checksum without
its row lock or a lock without CAS is insufficient; all source checks occur
after locks and before the receipt, eliminating TOCTOU.

The first implementation remains deterministic and offline/MockAdapter only.
An additive migration is deferred until the authoritative inventory identifies
a free slot after `0019_quest_grouping`; no migration is filed here.

## Runtime handoff required after this pure slice

The next runtime must treat the codec as a preflight boundary, not as proof
that a referenced row exists. After taking the request-id/run locks, it must
lock and re-read owner-scoped source rows, then acquire the sorted project
graph locks and quest, milestone, and project endpoint rows in the shared M13
order. Only after those locks are held may it recheck owner/project identity,
archive and active-run policy, source version plus server-derived checksum,
and every selected target's optimistic version. Each target mutation must be
a version-qualified CAS requiring one affected row. The immutable artifact and
latest valid edit chain must then rebuild the exact selection descriptor and
compare its selection-body bytes and fingerprint before any helper is called
or a receipt is appended. A stale or external reference is a transaction
conflict, never a reason to infer validity from a UUID-shaped value.

Proposal `itemId` values are deterministic review identities only. They are
never passed as M13 command request IDs or persisted record IDs. For a new
item, the apply transaction allocates a fresh command request ID while holding
the request lock, keeps a local `proposalItemId -> commandRequestId` map, and
passes only that command ID to the transaction-aware M13 helper. The map and
canonical resulting record IDs belong in the idempotent receipt so an exact
replay returns the same outcome; a changed mapping or payload is a conflict.
References that resolve to another item in the same proposal may support a
new-quest dependency chain in the pure codec. References outside the proposal
remain explicitly unresolved and must be checked against locked owner/project
rows by that future runtime; this slice does not mark them valid or enqueue
anything.

## Compatibility and portability consequences

Already-deployed pre-coordinator runtimes are immutable and know only their
shipped allowlist (`quest`, `library_enrichment`, and `assistant_guide` where
the M17 movement release is deployed). They keep unknown and
`assistant_coordinator` runs idle/read-only under the existing rollback fence;
they do not claim, cancel, retry, clean up, or call a provider. Coordinator
support requires an explicit compatibility release whose manifest/readiness
advertises coordinator contract v1, the run kind, the installed 0018/0019
baseline, the future coordinator-migration fingerprint, and the matching M20
export/restore capability. A missing or
mismatched marker is unavailable, never an inferred upgrade.

Until M20 has a matching export and restore contract, its exporter must reject
coordinator or unknown run kinds, coordinator artifacts/events, and any
unsupported referenced kind before producing a partial bundle. The same guard
rejects unsupported record kinds or schema versions at restore. This preserves
round-trip restorability instead of silently dropping coordinator rows.
Negative cases include a terminal or hidden coordinator run, a coordinator
artifact without a matching run, an unknown future run kind, a known run with
an unsupported event, and a bundle containing a coordinator record under an
older schema; each is rejected before output or restore writes.

## Consequences

Proposal review cannot mutate workspace records, and stale source facts, owner
versions, cross-project references, or graph cycles fail before writes. Queue,
admission, assignment, grants, equipment, and provider state are untouched by
coordinator apply. Unknown run-kind fixtures must prove the old worker and
readiness path leave status, next step, version, cleanup state, and provider
calls unchanged; only the explicit compatibility release may process the new
kind.

The detailed v1 payload, selection fingerprint, owner-event allowlist, shared
lock/race proof, M20 guard, test matrix, and rehearsal path are in the
[M17-03 coordinator contract](../planning/m17-coordinator-contract.md).

## Deferred implementation decisions

The exact migration number/name after 0019, serialized compatibility marker
shape, and additive event storage shape require independent inventory and
release review. The codec ceilings are fixed in the coordinator contract;
provider runtime, live/Unraid rehearsal, and assignment/equipment execution
remain outside this slice.
