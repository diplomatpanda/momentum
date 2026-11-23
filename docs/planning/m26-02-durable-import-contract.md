# M26-02 — Durable synthetic import contract

Status: bounded ledger and authority boundary, canonical note/link and
attachment apply, and the synthetic project/quest workspace apply slice are
implemented. Authorized rollback handlers remain future work pending an
independent boundary review.

This document defines the smallest durable boundary for the M8/M26 baseline
fixture. The apply services consume the reviewed plan; they do not read a
vault or invoke providers. The input boundary is
`prepareVaultImportPlan` in `scripts/vault/preflight.mjs`, which validates the
exact M26-01 report and returns a bounded in-memory plan.

## Fixture and identity contract

The fixture is `docs/vault-audit/pilot.json` over
`tests/fixtures/vault-inventory`. Its expected apply set is:

| source key (stable) | source | proposed canonical record | apply status |
| --- | --- | --- | --- |
| `vault:projects/Project Alpha.md` | Project Alpha | project | planned |
| `vault:projects/Project Beta.md` | Project Beta | project | planned |
| `vault:projects/Project Alpha.md#task:alpha-task` | Alpha checkbox | quest under Alpha | planned |
| `vault:projects/Project Beta.md#task:beta-task` | Beta checkbox | quest under Beta | planned |
| `vault:notes/Shared Source.md` | shared note | `content_items` Note, linked by both projects | planned |
| `vault:notes/Embed Note.md` | embed note | second `content_items` Note, linked from Shared Source | planned |
| `vault:notes/Embed Note.md#attachment:tiny.png:line:5:39` | embed occurrence | attachment owned by the Embed Note | planned |
| `vault:projects/Project Alpha.md#link:Shared Alias:line:14:69` | ambiguous alias | no destination link | unresolved |
| `vault:projects/Project Beta.md#link:Shared Alias:line:12:10` | ambiguous alias | no destination link | unresolved |

The source key is a namespaced, normalized relative path plus an explicit
record/task/occurrence locator. It is not a destination UUID and must never be
derived from a title alone. A record's planned destination ID is a deterministic
UUID derived from `(batch schema, source namespace, source key)` and is stored
in the ledger before apply. If the canonical write API cannot accept that ID,
the batch is blocked; silently falling back to a random ID would violate
reapply identity.

The plan and every ledger entry retain:

- M26-01 `batch.id`, tool/schema version and exact manifest SHA-256;
- source snapshot fingerprint, normalized source-relative path and source
  byte SHA-256;
- source key, occurrence locator and mapping decision;
- canonical destination kind/ID once assigned, or the unresolved candidates;
- raw Markdown byte checksum and bounded source text where preflight retained
  it; and
- provenance (`source_kind: synthetic-vault-fixture`, fixture revision,
  source path, source key, importer revision, and decision timestamp).

The destination ID, source fingerprint, mapping fingerprint and source key are
immutable. A changed source checksum or mapping produces a new reviewable
entry, not an overwrite.

The second Note is intentional. The PNG is authored by `Embed Note`, so its
canonical `content_item_id` is the deterministic destination for that Note;
the `Shared Source -> Embed Note` relationship is a separate resolved link.
This preserves source ownership instead of reparenting the attachment to the
shared Note. The pilot's `canonicalSharedNotes: 1` remains the count of the
one reused Note; the durable apply count is two canonical Notes total.

M23-01 is a hard prerequisite for this apply. After M23's `0020_note_relations`
is integrated, the `Shared Source -> Embed Note` edge is one canonical
`note_relations` row, not an M26-specific graph or a reparented attachment.
The row uses `import_id = batch.id`, a stable occurrence `caller_id`, the
imported Shared Source `source_item_id`, `source_version = 1`, the canonical
body SHA-256 as `source_checksum`, the authored occurrence locator and raw
target/fragment/label, `relation_type = link`, `target_status = resolved`, and
the deterministic Embed Note `target_item_id`. The M26 ledger records the
relation row ID and source-file checksum; it does not duplicate graph state.

## Minimal durable records (provisional migration 0026)

Migration `0026_synthetic_import_ledger.sql` is present as the reviewed
synthetic-only ledger boundary. It authorizes only the reviewed synthetic
canonical and workspace apply slices; rollback behavior remains out of scope.

The implementation now includes the synthetic-only ledger schema, immutable
fixture descriptor, permission snapshot, fenced batch/lease mutations,
receipt identity checks, canonical note/link and attachment binding checks,
and project/quest workspace materialization. Workspace replay preserves later
title/notes edits, but verifies the committed destination still exists and a
quest remains under its recorded project before any write. Immutable
after-snapshots retain the mutable workspace fields, a checksum, and the
observed version for a future compare-and-rollback handler. Rollback remains
future work and must not be inferred from the apply services.

### `import_batches`

One row owns the batch receipt and aggregate state:

| field | contract |
| --- | --- |
| `id` | UUID receipt ID; immutable idempotency key |
| `owner_key` | `local` only, matching canonical workspace and M24 asset ownership |
| `schema_version` | import contract version |
| `source_kind` | `synthetic-vault-fixture` for this rehearsal |
| `fixture_revision` | e.g. `M26-02-baseline-v1` |
| `source_fingerprint` | exact M26-01 source fingerprint |
| `manifest_checksum` | exact private dry-run report checksum |
| `mapping_fingerprint` | checksum of canonicalized source-key decisions |
| `state` | `pending`, `applying`, `applied`, `reconciling`, `rolled_back`, or `blocked` |
| `expected_counts` / `actual_counts` | JSON aggregate only; projects 2, quests 2, canonical Notes 2 (one shared), blobs 1, unresolved 2 |
| `lease_owner` / `lease_fence` / `lease_expires_at` | current fenced worker, monotonic ownership fence, and bounded recovery deadline |
| `apply_receipt` / `rollback_receipt` | checksum-addressed immutable receipt JSON, nullable until that action completes |
| timestamps | created, applied, reconciled and rolled back times |

Unique identity is `(owner_key, source_kind, source_fingerprint,
manifest_checksum, mapping_fingerprint)`. A retry with the same identity
returns the existing receipt and cannot create a second batch.

### `import_ledger_entries`

One row binds each source key to one canonical destination or an explicit
unresolved decision:

| field | contract |
| --- | --- |
| `batch_id`, `source_key` | composite identity; source key is unique within a batch |
| `entry_kind` | `project`, `quest`, `note`, `attachment`, or `link` |
| `source_path`, `source_checksum`, `occurrence_locator` | immutable provenance |
| `destination_kind`, `destination_id` | canonical table and deterministic ID, nullable for unresolved links |
| `canonical_relation_id` | M23 `note_relations.id` for note-to-note links/embeds; nullable for project/quest links |
| `planned_fingerprint` | checksum of normalized mapped values before apply |
| `observed_version` | canonical version captured at apply, nullable while pending |
| `decision` | `create`, `reuse`, `link`, `unresolved`, `skip`, or `conflict` |
| `status` | `planned`, `staged`, `committed`, `unchanged`, `conflict`, `unresolved`, or `rolled_back` |
| `candidate_destinations` | JSON candidates for an ambiguous reference; never auto-select one |
| `provenance` | structured source and importer metadata above |
| `before_snapshot` / `after_snapshot` | bounded canonical values needed for compare-and-rollback |
| `reason_code` / `reason_evidence` / `retry_class` | bounded failure or deferral code, preserved evidence, and `safe-retry`, `new-review`, or `manual-review` behavior |
| `operation_receipt` | checksum of the committed operation and entry state |

### `import_blob_leases`

M26 adds a durable lease/reference for each checksum that is staged before its
attachment row commits. This is importer coordination metadata, not a second
asset blob ledger:

| field | contract |
| --- | --- |
| `batch_id`, `checksum_sha256` | composite identity and reference to the pending batch/blob |
| `lease_owner` | opaque worker token; never a host identity or secret |
| `lease_fence` | monotonically increasing integer; every mutating step presents the current fence |
| `state` | `pending`, `published`, `released`, `quarantined`, or `reclaimable` |
| `expires_at` / `renewed_at` | bounded lease deadline and last successful renewal |
| `byte_size`, `source_checksum`, `source_key` | immutable evidence tying bytes to the plan |

Acquisition locks the batch and lease row, increments the fence, and records
the owner and expiry. Renewal succeeds only when owner and fence still match
and the lease has not expired. A stale owner cannot publish, mark a blob
published, insert attachment metadata, or release a lease. Recovery locks the
batch and lease, marks the old owner abandoned, increments the fence, and
resumes from committed operation receipts. In this pilot, rollback changes a
published lease to `quarantined` and retains the verified bytes; it never
marks them reclaimable or deletes them. Active/renewed leases, quarantined
leases, and any committed/pending reference exclude cleanup. Concurrent
cleanup and apply therefore cannot reclaim a blob that a batch can still
commit.

The ledger stores no secret, real vault path, or unbounded source body. Raw
Markdown remains the preflight plan/private evidence and, when approved for a
canonical Note, is copied into the existing original/body fields by the
application service under its size policy.

### `import_operation_receipts`

One append-only row per apply or rollback operation gives the worker a durable
reconciliation point: `(batch_id, sequence, entry_id, operation, request_id,
before_fingerprint, after_fingerprint, result, receipt_checksum, timestamps)`.
`request_id` is the idempotency key passed to canonical APIs. `sequence` is
assigned once from the canonical sort `(phase, entry_kind, source_key,
occurrence_locator)` and is unique within a batch. The phases are projects,
notes, quests, links, attachments, then explicit unresolved decisions. This
keeps replay order deterministic even when the source directory order changes.

Receipt uniqueness is enforced by `(batch_id, operation, entry_id)` and by
`(batch_id, operation, sequence)`. The receipt checksum covers the batch
identity, sequence, entry identity, before/after fingerprints, result and
reason fields. A committed operation must have both its canonical row change
and receipt row in the same database transaction. A receipt with no committed
operation is never reported as applied. An already committed receipt returns
the prior result; a different payload for the same key is a conflict.

The migration also enforces the batch boundary in the database: each receipt's
single `(batch_id, entry_id, sequence)` foreign key must resolve to the exact
ledger entry and sequence, preventing a same-batch entry/sequence mix-up.
Receipt rows are append-only; a database trigger rejects direct `UPDATE` and
`DELETE` attempts. Drizzle mirrors this foreign key and composite uniqueness
for query-time type/schema parity. Semantic
limits remain DAL-only: the synthetic plan validator bounds entry count,
candidate count, mapping keys/bytes, and the allowed JSON object shapes before
persisting them; JSONB itself is not treated as an unbounded approval surface.

The existing M24 `content_asset_blobs` and
`content_item_attachments` remain the asset ledger. M26 must not duplicate
those tables. The asset entry points already require checksum-verified bytes,
private managed storage, and a published blob before attachment metadata is
created.

## Synthetic apply order and atomic boundary

The application service, not the parser or preflight library, owns apply:

1. Revalidate the preflight contract, source and mapping fingerprints, the
   fixture-only source kind, owner key and approved permission snapshot. A
   mismatch moves the batch to `blocked` without writes.
2. Create or lock the pending `import_batches` row and all planned ledger
   entries. Acquire one batch lock; retries inspect the ledger rather than
   rereading a source path.
3. Acquire or renew the PNG's `import_blob_leases` row and retain its owner
   token, current fence, and expiry for the whole publish/commit window.
4. Stage the PNG through the M24 private asset contract, verify the expected
   SHA-256 (`018bec67a07633bea3c096f12539d091e6f69a42e76341d9cec174e50fdbc74c`),
   and publish by checksum while the lease fence is current. No attachment
   row is visible yet; the pending lease keeps the verified blob out of
   concurrent cleanup.
5. Begin the database transaction and acquire the documented lock order. In
   that transaction, create/reuse the two projects, both canonical Notes
   (`Shared Source` and `Embed Note`), and the two quests. Use the planned
   deterministic IDs and request IDs. Record versions and before/after
   snapshots.
6. In the same transaction, add project-to-Shared-Source and
   quest-to-Shared-Source references, plus the resolved Shared-Source-to-Embed-Note
   relationship through the canonical boundaries: project/quest references
   use `setWorkspaceLinkInTransaction`, while the note-to-note edge uses the
   M23 transaction-aware relation helper with its source version/checksum and
   authored occurrence. The ambiguous alias entries remain unresolved with
   both `Alias One` and `Alias Two` candidates and create no link or fabricated
   graph row.
   Before inserting the attachment, recheck the matching lease owner/fence,
   published checksum and byte size, then register the attachment owned by
   `Embed Note`. The attachment reference, matching lease state/fence, and
   ledger commit must be in this transaction. A published blob without a
   committed attachment is retained and marked `quarantined`; it is not an
   applied import and is not reclaimed by this pilot.
7. Write operation receipts, actual counts, `apply_receipt`, and state
   `applied` in that same transaction. The receipt is derived from sorted
   entry receipts and actual counts; it is not a timestamp or a success flag.

Any canonical write, link, checksum, permission, or count failure rolls back
the database transaction and leaves the batch `pending`/`blocked` with a
failure receipt. No partial project, quest, note, link, attachment reference,
or ledger entry is visible.

### Lock order and fenced recovery

Every apply and rollback transaction acquires locks in this order, ascending
within each group: batch row; ledger entries by deterministic `sequence`; blob
lease rows by checksum; existing `content_items` by destination ID; existing
projects by ID; existing quests by ID; workspace-link rows by destination and
item ID; then M24 blob ledger rows by checksum. New rows are inserted in the
same phase order after their parent lock is held. The transaction adapter must
prelock all rows needed by `setWorkspaceLinkInTransaction`; the public helper
can then be called only with that already-locked transaction. This avoids
mixing its item/destination locks with a separate HTTP request order.

Rollback acquires the same locks in the same ascending order, verifies every
lease fence and `after_snapshot`, then applies inverse mutations in descending
operation sequence while retaining the locks. It never uses a different lock
order for cleanup. A lease expiry or fence mismatch aborts the transaction,
records `lease-expired` or `stale-fence`, and leaves the batch in
`reconciling` for fenced recovery.

### Bounded reason codes and retry behavior

Every unresolved, deferred, blocked, or failed entry records one bounded
`reason_code`, a small `reason_evidence` object, and a `retry_class`; it is
never reduced to a free-form error string. The evidence is limited to source
key/path, occurrence locator, source checksum, candidate keys, expected and
observed fingerprints, and the relevant lease/receipt identifiers.

| reason code | meaning | retry class |
| --- | --- | --- |
| `ambiguous-link` | multiple alias or destination candidates; no link selected | `new-review` after an explicit mapping changes the mapping fingerprint |
| `unsupported-content-family` | source family has no approved canonical destination | `new-review`; preserve source evidence and do not create a row |
| `unsupported-media-type` | bytes are retained but no approved inline/delivery behavior exists | `new-review`; preserve bytes/reference under the M24 policy |
| `missing-source` | planned source path or bytes are absent | `new-review` after a new preflight |
| `source-checksum-mismatch` | source changed after the approved fingerprint | `new-review`; never retry the old plan |
| `canonical-conflict` | destination exists with a different planned fingerprint/version | `manual-review`; leave the existing row untouched |
| `permission-denied` | operation or destination exceeds the reviewed permission snapshot | `manual-review` after permission review |
| `lease-expired` | owner missed renewal before the commit window | `safe-retry` by fenced recovery |
| `stale-fence` | an old worker attempted a mutating step | `safe-retry` by the current fenced owner |
| `asset-publication-failed` | checksum publication or verification failed | `safe-retry` if the lease is current; otherwise fenced recovery |
| `transaction-aborted` | database transaction rolled back before a receipt committed | `safe-retry` with the same batch and sequence |

Ambiguous and unsupported cases remain visible evidence and may be explicitly
approved as deferred entries for this synthetic batch. A transient retry uses
the same batch, deterministic destination IDs, request IDs, sequence values,
and mapping fingerprint; it never creates a second batch. A changed mapping,
source fingerprint, permission scope, or canonical conflict requires a new
review rather than an automatic retry.

## Rollback ownership and safety

The same application service owns rollback; the parser, source reader, and
HTTP route do not. Rollback is explicit and uses only committed ledger rows:

- Acquire the documented ascending lock order (batch, entries, blob leases,
  canonical rows, links, and M24 blob rows), then compare every batch-owned
  destination's current version/fingerprint to `after_snapshot` before any
  inverse mutation.
- If unchanged, archive the imported project or Note, archive imported quests
  through the existing reversible status behavior, and remove only
  batch-owned project/quest library links. Never hard-delete a canonical row.
- If edited, shared with a non-batch reference, or otherwise changed, mark the
  entry `conflict` and leave it untouched for owner review. Later user edits
  survive rollback.
- For the M23 relation entry, compare the relation version and source
  version/checksum before retiring it. Retire only an unchanged,
  `import_id`-owned relation through the M23 transaction-aware helper; never
  delete or recreate a second graph edge during rollback.
- The ambiguous link entries have no destination and therefore require no
  destructive inverse.
- Attachment metadata is removed only when it is still batch-owned and
  unchanged and the lease fence is current. The shared checksum blob is
  retained and its lease is marked `quarantined`; this pilot performs no file
  deletion or automatic reclaim. M24's `classifyAssetBlobs` may report the
  blob for later review, but neither it nor M26 rollback may delete it.
- Commit the inverse changes and rollback receipt atomically. A repeated
  rollback returns the existing receipt; a partial rollback is `reconciling`,
  never `rolled_back`.

The existing workspace mutations already lock projects, enforce archived
boundaries, use optimistic versions and preserve archive/restore semantics.
The durable importer must call an equivalent transaction-level service rather
than chaining HTTP requests; current public helpers generate random IDs and
are not sufficient to provide the planned stable destination binding.

### M24 recovery and future reclamation boundary

M24 remains the owner of managed bytes. M26 rollback owns only the attachment
reference and its import lease state; it retains/quarantines published bytes,
records the checksum and reason evidence, and has no file-deletion capability.
This follows M24 ADR 0014 and `classifyAssetBlobs`, which classify
unreferenced/staged bytes for review but do not automatically delete them.

Any future explicit reclamation would require a separate owner-approved
permission (for example `asset-reclaim`), a specific batch and checksum, and a
single lease-aware reconciliation/check operation. Under the same lock order,
that check must lock the batch/lease row and M24 blob ledger row, require an
expired or explicitly released/quarantined lease with no active fence, verify
no committed `content_item_attachments` reference, no pending or committed
M26 ledger entry, no other batch lease, and a checksum-verified immutable file.
Only an explicit M24-owned operation could then mark the row reclaimable and
delete bytes; this M26 pilot may record the check result but must never invoke
that operation. A concurrent apply, rollback, lease renewal, or attachment
registration must make the check fail closed.

## Ownership and permission contract

| boundary | owns | cannot do |
| --- | --- | --- |
| preflight/parser | validate approved synthetic plan, normalize keys, produce mapping candidates | write DB, publish bytes, infer ambiguous links, read a real vault during apply |
| import application service | permission snapshot, batch lock, idempotency, canonical transaction, receipts, compare-and-rollback | access external providers, mount a workspace, bypass canonical APIs |
| canonical workspace service | project/quest/note rows, versions, archive/restore, source links and project events | accept an unreviewed mapping or silently overwrite a changed row |
| M23 note graph | canonical `note_relations` rows, source-version/occurrence provenance, stale detection and relation retirement | create a second graph, reparent an attachment, or infer an ambiguous target |
| M24 asset boundary | bounded staging, checksum publication, attachment metadata, quarantine/classification and any future explicit reclamation | execute embedded content, use public/static storage, expose raw paths, or delete bytes during this pilot |
| owner review | approve mappings, resolve ambiguous candidates, accept/reject batch and rollback conflicts | delegate approval to source text or an agent |

The permission snapshot is fail-closed and records `owner_key`, allowed
operation (`synthetic-import`), fixture/batch ID, destination kinds, maximum
record/blob counts, source and mapping fingerprints, and expiry. Missing,
stale, broadened, or unknown permissions block before the first write. No
provider, network, socket, secret, production/server host, real user data, or
actual vault read is part of this contract.

## Dependency barriers to applying the full pilot

The following are concrete blockers, not claims of runtime evidence:

1. `0026` does not exist. The durable tables and their constraints require an
   independent schema review before any migration is authored.
2. M23-01 is not present on this M26 base. Its `0020_note_relations.sql` and
   `lib/db/note-relations.ts` at exact commit `e0aa474` must be integrated and
   reviewed before M26 can persist the Shared Source -> Embed Note relation.
   M26 must add a transaction-aware relation helper, not a second graph.
3. M26-01 preflight is deliberately write-free. There is no reviewed
   application service that atomically owns the batch, canonical writes,
   operation receipts and compare-and-rollback.
4. `createProject`, `createQuest`, `createContentItem` and the link helpers
   generate IDs internally or operate in separate transactions. A stable-ID
   import requires a reviewed transaction-level extension or a dedicated
   importer service; chaining current HTTP routes is not safe.
5. The current content-item model has original/body preservation but no
   source-key/provenance columns. The proposed ledger must be the sole binding
   until the canonical schema decision is made; duplicating source identity in
   ad hoc columns would create a second identity system.
6. M24's asset publication contract and non-destructive classification are
   available, but a lease-aware reconciliation check and transaction-level
   attachment integration are not yet defined. This pilot explicitly does not
   reclaim or delete bytes.
7. The permission review has not approved a new consequential `synthetic-import`
   operation or its rollback authority. Until it does, full apply is blocked.
8. The pilot's weekly shortlist and broader workflow cases remain M22/M23/M24
   dependencies. This contract covers only the baseline counts (two projects,
   two quests, two canonical Notes, one Embed Note-owned blob, and two
   unresolved aliases); it does not authorize a workflow cutover.

Therefore this branch records a design and provisional migration reservation
only. It contains no runtime import result and no claim that the pilot has
been applied.

## Existing API execution check and required deltas

The contract is executable only after these narrowly scoped changes; this
review does not make them:

1. Add transaction-level canonical create helpers in `lib/db/workspace.ts`
   and `lib/db/library.ts` that accept a caller-approved deterministic ID and
   request ID, preserve existing idempotency/events, and return the existing
   row on an exact replay. The current `createProject`, `createQuest`, and
   `createContentItem` functions start their own transactions and generate
   random IDs.
2. Add a transaction-aware attachment registration path in
   `lib/db/attachments.ts`. It must validate the already-published M24 blob,
   source key, ownership and current import lease fence, then insert
   `content_item_attachments` through the import transaction. The current
   `publishAndCreateContentItemAttachment` composes separate global-DB calls;
   it cannot commit attachment metadata and import receipts atomically with
   canonical rows.
3. Add importer-owned lock/receipt orchestration around
   `setWorkspaceLinkInTransaction` in `lib/db/workspace-library.ts`. The
   helper is reusable after the importer prelocks rows in the documented
   order, but current HTTP routes cannot provide batch-wide atomicity.
4. Integrate M23's `lib/db/note-relations.ts` and `0020_note_relations.sql`
   first, then add a transaction-aware `createNoteRelationInTransaction`
   equivalent. It must preserve M23's `callerId` uniqueness, optional
   `importId`, source version/checksum, occurrence locator, raw target fields,
   resolved/ambiguous state, bounded candidates and compare-and-swap
   retirement. `createNoteRelation` currently uses the global DB handle and
   cannot participate in the M26 transaction.
5. Keep filesystem publication in `lib/asset-storage.ts` and use its
   checksum-addressed publication, while adding the durable lease/fence check
   immediately before and after publication. The M24 blob ledger update must
   gain a transaction-scoped variant or an importer adapter; filesystem
   publication alone cannot make a database receipt atomic.
6. Add the provisional `0026` tables and constraints only after review:
   `import_batches`, `import_ledger_entries`, `import_operation_receipts`,
   and `import_blob_leases`. Add a recovery/cleanup path that honors active
   leases, committed references, fence ownership, and the same lock order.

With those changes, the existing M26-01 plan can supply all required source
evidence: `prepareVaultImportPlan` provides approved checksums/raw Markdown and
ordered attachment references; `pilot.json` provides the two projects, task
keys, shared-source edges, Embed Note ownership, and ambiguous candidates; and
the fixture tests provide the repeatability and fail-closed checks. Until then,
the design is not evidence of an applied import.

## R16 forward-port boundary

The R16 forward port adds only transaction-level DAL helpers and synthetic
fixture tests. It does not add a numbered migration, import route, worker
allowlist, provider call, real vault read, live asset root, or push. The exact
R16 0026 receipt tuple, append-only trigger, composite batch/entry/sequence
foreign key, M20 empty-ledger restore gate, and existing People, Memories, and
Collections inventory remain unchanged.

The public product/runtime surfaces still do not invoke these writers. The
attachment filesystem publication boundary is necessarily outside the database
transaction; a publication that is followed by a rolled-back transaction is
retained for quarantine/classification and is not silently deleted. Disposable
PostgreSQL evidence remains required before any broader release claim.

## Review gates before implementation

An independent schema reviewer must approve key sizes, JSON retention limits,
foreign keys, uniqueness, state transitions, receipt hashing and migration
rollback. An independent permission reviewer must approve the explicit
operation, owner-only invocation, batch limits, fail-closed behavior and
rollback conflict rules. The `0026` ledger and its synthetic-only service were
reviewed and tested against disposable PostgreSQL. Canonical apply, archive,
and asset publication require separate acceptance and release evidence.
