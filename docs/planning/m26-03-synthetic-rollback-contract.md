# M26-03 — Owner-confirmed synthetic rollback contract

Status: additive apply-proof, owner-admission, and first note-relation inverse
foundations implemented. Migrations `0029`, `0031`, and `0032` provide proof
readback, owner authority, and append-only rollback receipt evidence;
project/quest/note/attachment inverse phases, vault access, provider access,
and asset deletion remain future work.

This contract defines how an owner may explicitly roll back an already applied
synthetic batch. It is limited to the M26 fixture ledger and the canonical rows
named by that ledger. A rollback is a fenced, compare-before-mutate operation;
it is never a general-purpose delete or an automatic cleanup job.

## Exact fixture scope and choice points

The contract covers only the checked-in M26 synthetic union: `project`,
`quest`, `note`, resolved `link` (the M23 note relation), `attachment`
metadata/lease, and unresolved entries. The source-relative identity,
destination IDs, permission snapshot, checksums, and mapping must come from
the authoritative M26 descriptor and persisted ledger. There is no
`workspace-link` entry, no workspace-link inverse, and no real-vault/provider
variant hidden behind this contract.

The current project-task fixture keeps project/quest provenance in the ledger
`provenance` object and creation events; it does not infer a `content_items`
source from a Markdown path or title. If a later fixture needs a quest's
`source_item_id`, the plan must include the source-note entry and an explicit
source-key/destination mapping in the same authoritative batch. The apply
receipt must prove that note was created or reused before the quest is bound;
title/path guessing is never an option. This rollback contract remains valid
for either explicit binding choice because the source-item identity and
creation proof must be in the immutable snapshots.

## Held invariants and the terminal-state gap

The current `0026_synthetic_import_ledger.sql` and `lib/db/m26-import.ts`
already provide the following invariants:

- `import_batches.state` includes `pending`, `applying`, `applied`,
  `reconciling`, `rolled_back`, and `blocked`.
- `applied`, `rolled_back`, and `blocked` are terminal to the generic
  transition map. `assertSyntheticBatchLeaseInTransaction` rejects a terminal
  batch, and a completed apply clears its lease owner and expiry.
- Ledger entries retain deterministic destination IDs, `before_snapshot`,
  `after_snapshot`, `reason_evidence`, `canonical_relation_id`, and the
  attachment checksum. Entry status already has `conflict` and `rolled_back`.
- `import_operation_receipts` is unique by `(batch_id, operation, entry_id)`
  and `(batch_id, operation, sequence)`, and `request_id` is globally unique.
  The existing insert/replay helper accepts an existing receipt only when its
  checksum and request ID match.
- That helper currently validates the active lease before it can replay a
  receipt, so it cannot replay a rollback after the batch reaches terminal
  `rolled_back`; the rollback command must inspect and return an exact existing
  rollback proof before requiring a live mutation lease.
- The batch has an `apply_receipt_checksum` and a
  `rollback_receipt_checksum`, but no persisted rollback request/owner
  confirmation. `operation_receipt_checksum` on an entry is not an
  operation-specific append-only history and must not be treated as the sole
  rollback proof.
- The migration and schema expose `apply_receipt_checksum`; the fenced apply
  finalizer writes that proof before rollback can be enabled. A rollback
  request must fail closed when it is null.

### Apply finalization is a separate gate

An apply worker must not declare a batch `applied` as a side effect of the
last entry write. A fenced finalization transaction must first lock the batch
and every entry in sequence order and verify all of the following:

1. The persisted entry set and expected counts exactly match the authoritative
   plan, including unresolved entries.
2. Every entry has an immutable, non-null `before_snapshot` and
   `after_snapshot`. An absent canonical row is represented by a typed
   `present: false` snapshot, not SQL `NULL`; an unresolved entry carries a
   bounded typed outcome snapshot rather than an empty placeholder.
3. Every entry has one immutable apply receipt whose request ID, result,
   fingerprints, and receipt checksum agree with the ledger row. A replay may
   return this receipt but may never replace its snapshots or result.
4. Each snapshot has the bounded identity, owner, destination, creation proof,
   version, and canonical mutable-field fingerprint needed by rollback. Asset
   snapshots additionally contain the immutable byte checksum, byte length,
   media type, and source identity. Raw vault bytes are never embedded.
5. Actual counts and statuses are complete for the plan; no planned or staged
   entry is silently treated as applied.

The finalizer derives a deterministic apply proof from the sorted sequence of
entry ID, request ID, result, status, before/after fingerprints, immutable
snapshot checksums, and per-entry receipt checksums, together with the batch
ID and permission snapshot checksum. It stores that proof in
`import_batches.apply_receipt_checksum` and changes `applying` to `applied`
only in the same transaction that clears the lease. A batch already marked
`applied` with a null checksum, a missing receipt, or an incomplete/mismatched
snapshot is an old incomplete batch and is not rollback-eligible; reject it
with a bounded `incomplete-apply-proof`/`batch-conflict` outcome. Never infer,
backfill, or trust a proof from mutable rows after the fact.

On an interrupted apply, a new active lease can finish the batch using
immutable entry proofs inserted under earlier fences of the same batch. An
entry still needs exact receipt, snapshot, and plan identity. The finalization
transaction requires the current active fence and rejects proof fences beyond
it. The generic state transition cannot mark a batch applied.

Therefore a rollback cannot call the current generic transition or lease
assertion while the batch is `applied`. The smallest safe evolution is a
dedicated owner-confirmed rollback-request command that locks an `applied`
batch, validates the exact apply receipt, records the rollback authorization,
increments the fence, installs a bounded rollback lease, and moves the batch to
`reconciling`. The normal apply path remains terminal for `applied`; this is a
separate command boundary, not a general reopening of applied work.

### Compatibility with already-applied `0026` rows

Migration `0026` is already present in some environments, so its existing
`applied` rows are a legacy population for proof purposes. The implementation
review must choose one explicit additive migration: the preferred shape is a
separate immutable proof table keyed by `(batch_id, operation)`; a nullable
transition on `import_batches` is acceptable only if the proof fields are
required for every newly finalized row. Neither shape may backfill an apply
proof from mutable canonical rows, current ledger values, or a newly computed
permission snapshot.

An old `applied` batch with a null, partial, or otherwise unverifiable proof is
permanently ineligible for rollback and fails closed with
`incomplete-apply-proof` (or the bounded `batch-conflict` equivalent). It must
not be reopened merely to manufacture a proof. New applies must write the
complete proof, terminal batch state, and cleared lease atomically in the
fenced finalization transaction; a failed transaction leaves the batch
non-terminal and proof-less for recovery rather than claiming `applied`.

## Owner confirmation and rollback fencing

Only a server-side application service may invoke rollback. There is no parser,
source-reader, agent, provider, or generic HTTP route authority. The command
must receive:

```text
requestRollback(batchId, rollbackRequestId, expectedApplyReceiptChecksum,
  ownerConfirmation, leaseOwner, leaseMs)
```

`ownerConfirmation` is an explicit owner action bound to the batch ID, exact
apply receipt checksum, permission version, and rollback request ID. A bare
boolean supplied by an agent is not sufficient authority. Until a richer
account identity exists, the server-side local-owner boundary is the only
accepted owner; no personal identity or secret is stored in the ledger.

The accepted input is a typed intent, not a caller-provided proof:

```ts
type SyntheticRollbackOwnerConfirmation = {
  kind: "owner-confirmed-synthetic-rollback";
  ownerKey: "local";
  batchId: string;
  rollbackRequestId: string;
  expectedApplyReceiptChecksum: string; // lowercase SHA-256
  permissionVersion: typeof M26_PERMISSION_VERSION;
};
```

The server derives and persists the immutable authorization proof. It binds
the exact batch ID, rollback request ID, apply checksum, permission version,
the approved local-owner boundary, and a server-generated UTC confirmation
timestamp, then computes `confirmationChecksum` over that canonical typed
record. Callers cannot supply or alter the timestamp, checksum, permission
snapshot, owner key, or raw authorization material. Persist only the typed
record and bounded checksum; never persist chat text, bearer material, or a
secret.

The request command must, in one transaction:

1. Lock the batch and require `owner_key='local'`, `state='applied'`, no active
   lease, the expected apply checksum, the approved M26 permission snapshot,
   and an accepted owner confirmation.
2. Reject a second request with a different batch identity, apply checksum,
   permission snapshot, or rollback request ID.
3. Persist an immutable authorization proof containing the request ID, batch
   identity, apply checksum, permission version, confirmation checksum,
   approved permission snapshot checksum, and server confirmation timestamp.
   Do not persist a raw chat, token, or secret.
4. Increment `lease_fence`, set `lease_owner` and bounded `lease_expires_at`,
   and change `state` to `reconciling`.

The rollback worker then uses the current owner/fence and the existing
reconciling lease checks. A stale owner or expired lease aborts before any
canonical inverse mutation. It returns an attempt-level `stale-fence` or
`lease-expired` result; it does not write a per-entry receipt, ledger status,
batch proof, or reconciliation result. Recovery may claim a `reconciling`
batch only through a rollback-specific fenced command; it must not route
through apply claim logic.

Lease recovery changes only the worker lease identity. A recovered worker must
reuse the original persisted `rollback_request_id`, authorization checksum,
approved permission snapshot/version and checksum, and exact apply receipt
checksum; it must also reuse the deterministic per-entry request IDs derived
from that rollback request. It receives a new, higher `lease_fence`, and every
database write, receipt replay, and status transition must present that new
owner/fence. The old worker may finish a read-only check, but it cannot write a
receipt, inverse, lease state, batch proof, or any filesystem/quarantine
operation after losing its fence. Recovery must not mint a replacement request
or re-evaluate authorization against mutable current permissions.

`rolled_back` remains terminal. A repeated rollback with the same request ID,
apply checksum and authorization checksum returns the immutable prior batch and
per-entry receipts without mutating canonical rows. A different request or
authorization for a completed rollback returns `batch-conflict`.

## Lock order and compare-before-mutate rule

Rollback uses the existing ascending lock order and retains all locks through
the inverse transaction:

1. batch;
2. ledger entries by `sequence` and ID;
3. blob leases by checksum;
4. existing content items by destination ID;
5. existing projects by ID;
6. existing quests by ID;
7. M23 relation rows by canonical relation ID; and
8. M24 blob-ledger rows by checksum.

Before an inverse mutation, compare the current owner-scoped row to the
immutable ledger `after_snapshot` and require the expected version/fingerprint.
The comparison includes every mutable field needed to identify a later owner
edit, not only row existence. A missing row, changed version, changed payload,
different owner, or different batch ownership is a non-applied outcome; it is
never silently recreated or deleted.

For each managed attachment, perform a read-only verification before the
database inverse: hash the managed bytes and check byte length and media type
against the immutable snapshot and lease identity. This check may stat/read
and hash only; it must not open a write handle, rename, move, delete, or
quarantine a file. A missing or changed file becomes a bounded `conflict`, and
the canonical metadata and bytes remain untouched. The verification evidence
is carried into the transaction; it is not a reason to infer ownership from a
current filesystem scan.

The bounded synthetic batch is one atomic inverse transaction. After the
batch, entries, and required canonical rows are locked, all inverse writes,
ledger status changes, per-entry receipt outcomes, and the batch proof happen
in that one transaction. There is no per-entry commit, background cleanup,
filesystem step, inline quarantine, or partial terminal transition. A crash,
SQL error, or fence loss rolls back every inverse write and leaves the batch in
`reconciling` for a later fenced attempt; it cannot leave a mixture of
archived rows, retired relations, removed metadata, or changed blob leases.
If a later cleanup policy ever needs to quarantine managed bytes, it is a
separate, explicitly fenced safe operation after this receipt commits, with
its own read-only verification and idempotent proof. It is never part of the
rollback transaction or a rollback receipt.

## Inverse actions by entry kind

Process committed entries in descending apply sequence. Unresolved entries
have no inverse action but still receive a proof outcome. An inverse is
permitted only when the immutable apply receipt says `created` (or the
entry-specific equivalent), the after-snapshot says `createdByBatch: true`,
and the current row/reference still matches that snapshot. A `reused` or
`unchanged` result is never inverseable and is `skipped` because there is no
positive creation proof. Any shared or otherwise unproven reference is also
`skipped`, even when the batch originally created one of several references.
Later edits, missing created rows, changed payloads, and changed attachment
bytes are `conflict`, not `skipped`, because they are observable drift from
the immutable post-apply proof.
The scope is exactly projects, quests, notes, note links, attachment metadata,
managed attachment bytes, and unresolved entries. There is no M26
`workspace-link` entry or inverse action.

| entry | inverse permitted only when unchanged and positively batch-created | otherwise |
| --- | --- | --- |
| project | Archive the project through its reversible state behavior only when the batch created it and it has no shared/non-batch reference. Do not delete. | `skipped` for reused/unchanged or shared projects; `conflict` if the created row changed. Preserve the project and all references. |
| quest | Archive the quest through the existing reversible status behavior only when the batch created it and it has no shared/non-batch reference. Do not delete or alter later edits. | `skipped` for reused/unchanged or shared quests; `conflict` on version/payload change. |
| note | Archive the imported Note only when the batch created it, its current version/fingerprint equals `after_snapshot`, and no shared/non-batch reference requires it to remain available. Never hard-delete. | `skipped` for reused/unchanged or shared notes; `conflict` on a later edit or missing row. |
| note relation | Retire only a relation created by this batch with `import_id=batch.id`, exact canonical relation ID, unchanged relation version, and unchanged source version/checksum. Use the M23 transaction-aware helper; never delete or recreate a graph edge. | `skipped` for a reused/pre-existing/shared relation or unproven ownership; `conflict` on edit/version/source drift. |
| attachment metadata | Remove only the exact `content_item_attachments` row created by this batch and unchanged by version, owner, source key, item, checksum, byte size, and position. | `skipped` for reused/pre-existing/shared metadata or unproven ownership; `conflict` on metadata edit or missing row. |
| managed bytes | Never mutate bytes or lease state during rollback. A separate fenced safe operation may quarantine only after a committed rollback receipt and a fresh read-only verification. | `skipped` for shared/reused/unknown ownership; `conflict` if the immutable byte is missing, checksum/length/media type differs, or the lease identity changed. Preserve bytes in every rollback outcome. |

Archiving is reversible and must preserve `archived_from_state` semantics.
Detaching is narrower than archiving: it affects only a proven batch-created
reference. A later owner edit or a shared reference always survives rollback.

### Note inverse boundary in this slice

The first note inverse is entry-level and leaves the batch in `reconciling`.
It locks the batch and ledger entry through the rollback lease, then locks the
owner-scoped `content_items` row by destination ID before inspecting reverse
references. Every declared reverse-reference row is locked in a stable order,
including retired relations and rows whose parent owner is not local; the
inverse must preserve any such foreign/shared reference. Active relation
status is counted only after the complete relation lock set is held. The note
is archived only when its active version and snapshot fingerprint still match
the immutable apply proof.

The inverse fails closed when it cannot prove that every reference is either
batch-owned or absent. Current reference families include quest
`source_item_id`, project/quest library links, enrichment runs, suggestions,
previews, discover decisions, active note relations, and attachments. Note
relations already have an entry-level inverse. Attachments, suggestions,
previews, discover decisions, and other reference families do not yet carry a
complete M26 creation proof, so any present row in those families yields a
`skipped` receipt and leaves the note active. No attachment metadata, blob,
relation outside the proven entry, or other canonical row is changed by this
slice.

This list is a release boundary: if a migration adds another foreign key to
`content_items`, the note inverse must remain disabled until its owner-scoped
reference query and creation-proof policy are added here. A content-item row
lock prevents concurrent inserts through the currently declared foreign keys;
it cannot prove safety for an undeclared future reference family.

## Conflict, skipped, and receipt outcomes

Each entry that reaches a valid fenced decision receives exactly one rollback
result and bounded evidence. A lease or transaction failure is an
attempt-level outcome and produces no per-entry result:

- `rolled_back`: inverse completed and the row/reference now has the expected
  reversible state.
- `conflict`: current version/fingerprint/payload, ownership, or relation
  source identity differs from the immutable post-apply snapshot. A missing
  managed byte, checksum/length/media-type mismatch, or missing canonical row
  that the snapshot says was created is also a conflict. Leave the canonical
  row, metadata, and bytes untouched.
- `skipped`: inverse was intentionally not applicable because the target was
  reused/pre-existing, shared, unproven as batch-created, or unresolved/no
  destination. Leave the canonical row, metadata, and bytes untouched.
- `failed` (attempt-level only): a bounded transaction or lease failure
  prevented a decision. Do not emit a per-entry receipt or status; keep the
  batch in `reconciling` for fenced recovery.

`archived` is the operation-receipt result for a successful note archive; the
ledger entry status is still `rolled_back`. `skipped` is an operation-receipt
result, not a new ledger-entry status. When
an inverse is intentionally not applicable, keep the entry's apply lifecycle
status as `committed`, `unchanged`, or `unresolved` (as appropriate) and write
one immutable rollback receipt with `result='skipped'`. Only a completed
inverse changes the ledger status to `rolled_back`; later-edited, missing, or
changed targets change it to `conflict`. A transaction or fence failure makes
no per-entry status or receipt change. The batch proof counts receipt results,
so reviewers can distinguish a skipped inverse from an unapplied or unresolved
entry without pretending that the canonical row changed.

The per-entry rollback receipt includes batch ID, rollback request ID,
sequence, entry ID, result, reason code, expected and observed fingerprints or
versions, canonical destination identity, lease fence, and receipt checksum.
It is written only after the valid fenced transaction decides that entry;
`failed`, `stale-fence`, and `lease-expired` are never per-entry receipt
results. A later recovery worker may persist a bounded attempt-level recovery
record containing the failed fence, reason, and newly claimed fence in the
same transaction that claims the lease. The stale worker itself cannot write
that record.
Reason evidence is bounded to source key/path, locator, checksums, IDs,
versions, fingerprints, and lease/receipt identifiers. It contains no raw
vault content or secrets.

The receipt evidence is append-only and size-bounded. The preferred additive
schema is a separate immutable proof/evidence table keyed by the existing
receipt identity, so all already-applied `0026` receipts remain readable and
unchanged. It must not synthesize proof rows from mutable canonical state. If
the implementation instead extends `import_operation_receipts` directly, the
migration is an explicit nullable transition for legacy rows:

```text
lease_fence BIGINT NULL
evidence JSONB NULL
  CHECK (octet_length(evidence::text) <= 8192)
```

Existing rows remain nullable and readable forever; there is no synthetic
backfill and no global `NOT NULL` conversion that would rewrite legacy
receipts. New rollback receipt writes require non-null `lease_fence` and
`evidence` in the writer/constraint path, together with an append-only trigger
that rejects `UPDATE` and `DELETE`. The evidence object is a typed,
allowlisted record containing only the result-specific fields above; it cannot
contain arbitrary source text, bytes, secrets, or unbounded arrays. Keep the
existing unique identity and receipt checksum, adding `skipped` to the
receipt-result constraint. The apply and rollback proofs must hash the
canonical evidence bytes before insertion, so a receipt replay returns the
exact original evidence and cannot overwrite a richer snapshot with a poorer
one.

Because `import_operation_receipts.request_id` is globally unique, the command
derives one deterministic per-entry request ID from the owner-confirmed
rollback request ID and entry ID. Replaying the same rollback therefore uses
the same per-entry keys; a different request or payload cannot masquerade as
the prior receipt.

The per-batch rollback proof is the checksum of the sorted immutable
per-entry rollback receipts plus the owner authorization checksum, exact apply
receipt checksum, final batch result, final lease fence, and counts of
`rolled_back`, `conflict`, and `skipped` entries. Store that checksum in
`import_batches.rollback_receipt_checksum` and set `rolled_back` only when all
entries have terminal rollback outcomes (`rolled_back`, `conflict`, or
`skipped`) and the inverse transaction has committed. An attempt-level
`failed`, `stale-fence`, or lease-loss result is never included as a durable
per-entry receipt or batch proof; it leaves `reconciling` for a later valid
recovery fence.

### Terminal rollback finalizer

`finalizeSyntheticRollbackInTransaction` is the only terminal rollback path.
It requires the original owner confirmation, active rollback lease, current
lease fence, and complete apply proof. It locks every ledger entry and its
rollback receipt/proof in sequence order, requires exactly one deterministic
rollback request ID and one immutable proof per entry, validates the proof
evidence and receipt checksum, and derives sorted `rolled_back`, `conflict`,
and `skipped` counts. Successful receipt results (`archived`, `retired`, or
`quarantined`) move the ledger entry to `rolled_back`; conflicts move it to
`conflict`; skipped entries retain their apply status. The derived checksum is
written to `import_batches.rollback_receipt_checksum` in the same transaction
that publishes `state='rolled_back'` and clears the lease. Missing or
contradicted receipts fail without mutation and leave `reconciling` for a
fenced retry. A repeated finalization verifies the stored checksum and returns
the exact prior result without requiring a live lease. The generic transition
helper rejects direct attempts to enter `rolled_back`.

## Smallest additive evolution before implementation

The staged finalizer covers the apply proof boundary. The remaining rollback
implementation and release review must cover the following additive surface:

1. Add a dedicated rollback-request/recovery DAL command. It must special-case
   `applied -> reconciling`, preserve generic `applied` terminal behavior, and
   use a rollback-specific claim/renew/fence path.
2. Add an explicit fenced apply-finalization command. It must validate the
   complete immutable snapshot/receipt set, derive and persist
   `apply_receipt_checksum`, and reject old `applied` batches whose proof is
   null or incomplete. Do not infer a final proof from mutable canonical rows.
3. Add immutable batch-level rollback authorization fields: a rollback request
   ID, typed authorization checksum, approved permission snapshot checksum,
   and server confirmation timestamp (or one equivalently constrained JSON
   authorization record). Enforce that they cannot be replaced after the
   first accepted request and bind them to the apply checksum.
4. Add bounded append-only receipt evidence and `lease_fence` to the
   operation-receipt surface, preferably in a separate immutable proof table.
   If the existing table is extended, keep both fields nullable for legacy
   `0026` rows and require them only for new rollback receipt writes; never
   synthesize or backfill them. Use an allowlisted JSON shape and an 8 KiB
   limit, add `skipped` to receipt results, and keep receipt identity as
   `(batch_id, operation='rollback', entry_id)`. Retain the existing
   request/checksum replay rules and report lease failures at attempt level,
   not as durable per-entry receipts. Do not overload mutable
   `operation_receipt_checksum` as rollback history.
5. Require apply-time snapshots to carry positive creation/ownership evidence
   for every inverseable canonical row and immutable byte identity for
   attachments. Reused, unchanged, shared, unproven, or unresolved targets
   must produce `skipped`; later-edited, missing, or changed targets must
   produce `conflict`. Never infer batch ownership from mutable rows.
   No workspace-link inverse or ad hoc batch columns on canonical tables are
   part of this scope.

No schema change should add delete capability, automatic blob reclamation, or
an external owner identity. A follow-up implementation must add these six
targeted fixture acceptance tests against disposable PostgreSQL and the
checked-in managed asset fixture:

1. **Legacy proof fail-closed.** Seed an old `0026` `applied` batch with a
   null or partial proof and mutable canonical rows. Migration leaves it
   unbackfilled; finalization and rollback reject it with
   `incomplete-apply-proof`, with no row, permission, or lease mutation.
2. **Atomic new apply proof.** Finalize the pilot with complete snapshots and
   receipts; assert the deterministic apply proof, terminal state, and cleared
   lease commit together. Inject a failure before commit and verify no proof or
   terminal state is published; retry produces the same proof.
3. **Read-only attachment verification.** Verify the pilot PNG by checksum,
   length, and media type before inverse. Matching bytes permit the database
   inverse; missing or changed bytes produce `conflict`. The test observes no
   file write, rename, delete, or inline lease quarantine.
4. **Recovery identity and stale fence.** Expire a rollback lease, recover it
   with a higher fence, and assert the original rollback request ID,
   authorization checksum, permission snapshot/version and checksum, apply
   checksum, and per-entry request IDs are preserved. The stale worker cannot
   write an inverse, receipt, lease, proof, or quarantine operation.
5. **Skipped receipt/status distinction.** Exercise reused, shared, unproven,
   and unresolved entries; each gets immutable receipt `result='skipped'` with
   the canonical row/metadata/bytes preserved and its ledger status remaining
   `committed`, `unchanged`, or `unresolved`. Exercise later-edited, missing,
   and changed targets separately; each gets `conflict` and ledger status
   `conflict`, with the target preserved. Replay returns the same evidence and
   a different request/proof is rejected.
6. **Atomic rollback and retry.** Run the complete pilot (projects, quests,
   notes, relation, attachment metadata, managed bytes, and unresolved
   entries), inject failure after each inverse step, and verify no partial
   database state, receipt, status, lease, or filesystem mutation. A new fenced
   retry yields only the expected `rolled_back`/`conflict`/`skipped` outcomes,
   while managed bytes remain preserved.

## Explicit non-goals and review gate

This contract does not authorize a real-vault import, agent integration,
provider call, live database run, filesystem deletion, blob reclamation,
automatic rollback scheduling, or push/deployment. The next code task requires
independent review of the additive schema/command choice, permission boundary,
lock order, snapshot sufficiency, receipt checksum, and status transitions.
