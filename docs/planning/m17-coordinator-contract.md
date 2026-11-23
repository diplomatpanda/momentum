# M17-03 coordinator: versioned proposal and subset-apply contract

## Status and boundary

This is a design-only proposal for the smallest reviewable M17-03 slice. It
reuses the M17 assistant request/run, preflight, artifact, and event lifecycle
and the M13 project, quest, and prerequisite commands. It does not add SQL,
register a provider, enqueue work, assign a companion, grant equipment, or
read a vault. The implementation should begin with a deterministic fixture and
the MockAdapter/offline boundary; provider runtime remains an explicit opt-in.

The coordinator is a future `assistant_coordinator` run kind, deliberately
separate from `assistant_guide`. The current checkout has
`0018_movement_assistant` and `0019_quest_grouping` only. Migration 0018 is
guide-only: its `assistant_requests.kind` check is `guide`, and its run target
check permits exactly one of `quest_id`, `content_item_id`, or
`assistant_request_id` for `assistant_guide`. The future coordinator target is
therefore explicitly:

- request target: the same `assistant_requests` row shape with
  `kind = 'coordinator'`, the existing UUID `request_id` idempotency key, and
  `destination = 'mock'` for this first offline slice; and
- run target: `agent_runs.run_kind = 'assistant_coordinator'` with
  `assistant_request_id` set and both `quest_id` and `content_item_id` null.

The future additive migration extends the two existing checks with this one
new branch, leaves all `guide` rows and their uniqueness/open-run behavior
unchanged, and adds a coordinator equivalent of the filtered open-run index.
It does not reinterpret an `assistant_guide` row or reuse a quest target.
Until that migration and an explicit compatibility release are installed, the
current worker, readiness, and request paths must treat this as an unsupported
future kind and apply the existing rollback fence. The authoritative inventory
must select the next free migration after `0019_quest_grouping`; this note
does not reserve a numeric slot or file SQL.

## Contract version 1

The generated proposal is one immutable `run_artifacts` body with a checksum.
The body is versioned and contains only bounded, typed data:

```json
{
  "contractVersion": 1,
  "kind": "assistant_coordinator_proposal",
  "goal": "string",
  "sourceRefs": [
    {"kind": "library|project_checkpoint|quest", "id": "stable-id",
     "version": 3, "checksum": "lowercase-sha256"}
  ],
  "projectEdits": [],
  "questEdits": [],
  "prerequisiteEdits": [],
  "recommendations": {
    "assignments": [],
    "equipment": []
  }
}
```

`projectEdits`, `questEdits`, and `prerequisiteEdits` carry stable canonical
IDs where a record already exists, an expected version for every existing
record, and the exact M13 command fields needed for the proposed change. New
records carry deterministic proposal item IDs; the apply service turns those
items into the existing command `requestId`s. Parent quest, milestone, and
prerequisite references must use canonical IDs from the same owner/project and
must be ordered without cycles. Unknown fields, duplicate item IDs, unbounded
text, provider instructions, raw credentials, and path-like values are
rejected before review.

Source references are canonicalized before checksum and comparison: IDs are
stable, versions are integers, and SHA-256 checksums are lowercase. Every
rendered provenance marker is derived from the same tuple
`(kind,id,version,checksum)`; hand-authored markers cannot override it. A
source that is missing, archived when the contract requires active state, or
has a changed version/checksum makes the proposal stale.

For a `library` source, the checksum remains the current M17 value:
SHA-256 of the stored `body` UTF-8 bytes. For a `project_checkpoint`, it is
SHA-256 of the exact current M17 body (`Decision: ...\nNext action: ...`), and
the project `version` is the checkpoint CAS version because checkpoints are
columns on `projects`, not a separate versioned row. A coordinator `quest`
source uses the canonical JSON projection
`{kind,id,version,projectId,title,notes,estimateMinutes,status,blockedReason,parentQuestId,milestoneId}`
and SHA-256 of its UTF-8 bytes. The projection is server-built; clients never
submit source text as proof.

Assignment and equipment entries are recommendations only. They may be shown
or edited in the review, but coordinator apply never changes grants, inventory,
assignments, or queue state. A later M21 preflight and separate owner
confirmation are required before any such action can enqueue work.

## Owner review and versioning

The generated artifact is never edited in place. An owner edit is an appended,
validated run event containing:

```json
{
  "eventType": "coordinator_edit",
  "baseArtifactChecksum": "lowercase-sha256",
  "baseProposalVersion": 1,
  "proposalVersion": 2,
  "requestId": "stable-request-id",
  "replace": {"projectEdits": [], "questEdits": [],
               "prerequisiteEdits": [], "recommendations": {}}
}
```

The event is a bounded replacement of the typed editable subset, not an
arbitrary JSON patch. The server validates the replacement, re-runs source and
same-project checks, and rejects a stale base version or checksum. The latest
valid event plus the immutable artifact is the review state. Unknown event
types remain read-only for older runtimes.

Apply is another owner-reviewed event with a `requestId`, the selected stable
item IDs, the proposal version, and the artifact/event-chain checksum. The
server must first issue a selection fingerprint for the exact selection shown
to the owner. It is the lowercase SHA-256 of canonical JSON containing:

```json
{
  "runId": "stable-run-id",
  "proposalVersion": 2,
  "immutableArtifactChecksum": "lowercase-sha256",
  "items": [
    {"itemId": "stable-item-id", "kind": "quest", "targetId": "stable-id",
     "expectedVersion": 3, "payloadChecksum": "lowercase-sha256"}
  ]
}
```

`items` are sorted by stable item ID and contain the expected version for every
existing project, milestone, quest, or prerequisite record (`null` is used only
for a new record), plus a checksum of the exact bounded command payload. The
owner submits that server-issued `selectionFingerprint` and the same item IDs;
the owner does not supply replacement versions or command fields at apply
time. A changed selection, edited proposal, expected version, proposal
version, or immutable artifact checksum therefore produces a different
fingerprint and a visible stale-selection conflict.

The fingerprint domain is fixed to
`momentum:m17-coordinator-selection:v1\0` followed by the UTF-8 bytes of
`canonicalJson(descriptor)`, then SHA-256, lowercase hex. The codec reuses
`canonicalJson` from `scripts/m20-export.mjs`: object keys sort by JavaScript
UTF-16 code-unit `<` ordering, arrays retain their supplied order, strings are
passed through `JSON.stringify` without NFC/NFD normalization, `null` is the
literal `null`, and undefined, non-finite numbers, and other values are
rejected. The contract sorts `items` by `itemId` using the same code-unit
comparison before encoding; all other ordered arrays have an explicitly
meaningful order. Missing and `null` are not interchangeable:
`expectedVersion` is `null` only for a new item, and no optional field may be
represented by undefined. This is the same canonicalization domain used by
the first pure codec slice, not a second ad hoc JSON serializer.

Inside the apply transaction, after the locks below are held, the server
rebuilds this descriptor from the latest immutable artifact and valid edit
chain, compares it byte-for-byte with the submitted fingerprint and item IDs,
and rechecks every expected version and command precondition. It applies only
the server-held payload, never a client replay of the displayed JSON. The
successful event is the idempotent receipt: it records the canonical affected
IDs, resulting versions, selection fingerprint, immutable artifact checksum,
and contract version. Repeating the same request first matches
`(runId, selectionFingerprint, proposalVersion, immutableArtifactChecksum,
item IDs)` under the request lock and returns the original receipt without new
writes; it does not recompute a different result from current rows. Reusing a
request ID with any different value fails closed.

## Atomic subset apply, source CAS, and shared graph lock contract

Apply accepts only a non-empty subset of project, quest, and prerequisite
items. It must call the existing M13 command policy inside one transaction (or
transaction-aware internal command helpers), preserving request IDs, owner
checks, optimistic versions, same-project parent/milestone checks, cycle
checks, archived-state rules, and active-run protections. It must not issue
HTTP calls to the commands and must not bypass their validators.

M13 already serializes graph writes with a transaction-scoped advisory lock
`hashtextextended(projectId, 913)`, then sorted quest endpoint row locks, then
the project row lock. Coordinator apply adopts that order; it must not invent a
project-first order. The shared order for every graph mutation is:

1. sorted unique project graph advisory locks;
2. sorted unique quest endpoint rows (the changed quest, parent quest, and both
   prerequisite endpoints as applicable);
3. sorted unique milestone endpoint rows; and
4. sorted unique project rows.

The milestone phase is explicit so it cannot be taken before quest endpoints or
after a project row. It preserves the ordering used by the shipped quest
grouping writers while making milestone creation/update participate in the
same graph lock. A cross-project quest move takes both project graph locks and
all endpoint/milestone locks in sorted ID order before either project row.
Prerequisite links remain same-project only. A project-only edit may skip the
graph lock, but a mixed apply takes graph locks for every project touched by a
quest, milestone, or prerequisite item.

After the project rows are locked, prerequisite edge rows are locked in sorted
edge ID order before their version/removal checks. The graph advisory lock is
the cross-writer serialization point; edge-row locks are not a replacement for
it. If a post-lock endpoint reread discovers that a quest moved to a project
outside the candidate lock set, the transaction aborts with a stale-graph
conflict and never acquires another advisory lock mid-transaction.

The transaction order is therefore:

1. Take the request-id idempotency advisory lock (the existing request lock
   salt) and lock the coordinator run row.
2. Verify the run review state, artifact/event checksum, owner, and proposal
   version. Lock all referenced `content_items` rows in stable ID order before
   graph locks; this preserves the existing library-item → destination order
   used by workspace-library writers. Source facts are read and checked only
   after their relevant row locks are held.
3. Read candidate project IDs, then acquire M13 quest-graph advisory locks for
   sorted unique project IDs. A source quest whose project changed during this
   routing read causes a stale-graph conflict; the transaction never acquires
   an additional advisory lock mid-flight.
4. Lock all quest endpoints (including source quests, changed quests, parents,
   and prerequisite endpoints), then all milestone endpoints, then all project
   rows in stable ID order. Re-read every row and run same-project, archive,
   active-run, and optimistic-version checks after these locks; pre-lock reads
   are only routing hints.
5. Rebuild and compare the server-issued selection fingerprint and exact
   payload. For every source reference, compare the locked row's version and
   server-derived checksum to the proposal. For every selected mutable target,
   issue a version-qualified CAS (`WHERE id = ? AND version = expected`) and
   require one affected row; a zero-row result is a stale conflict. Then run
   all selected M13 mutations and append the apply receipt in the same
   transaction; commit only after every item succeeds.

No queue/admission lock, worker call, provider call, assignment, or equipment
operation is taken while this transaction is open. If any selected item is
stale, cross-project, cyclic, unauthorized, or otherwise invalid, all selected
changes roll back and no receipt claiming success is written. If the existing
M13 commands cannot share a transaction, first extract transaction-aware
helpers rather than duplicating their lock and validation policy.

The M13 prerequisite writer already follows advisory → endpoints → project for
add/remove and performs its cycle query after those locks. The grouping quest
writer follows the same graph prefix, but milestone create/update must be
brought under the shared graph lock and milestone phase before coordinator
apply is implemented. This is a compatibility prerequisite, not a second lock
order. The race proof is: every graph writer takes the same per-project lock;
all multi-project writers sort IDs; cycle, parent, milestone, archive, and
version checks occur after the locks; and the receipt is committed in the same
transaction. Thus two concurrent edge/parent/milestone edits cannot both pass
against the same graph snapshot, and a late failure rolls back the entire
subset.

The source lock/CAS rule covers every mutable fact that can make a proposal
stale: Library item version and active status, project checkpoint version and
checkpoint body, quest version and grouping/status fields, and every selected
project, milestone, quest, or prerequisite target version. A checksum without a
row lock is only an observation and is insufficient; a row lock without a
version-qualified update is only serialization and is insufficient. Source
checks happen after the relevant locks, and target CAS happens before its
receipt is appended, so no TOCTOU window remains inside apply.

## M13 bounds carried into the codec

The codec copies these existing command/API rules rather than silently
changing them: UUID-v4 `requestId` and record IDs; project `name` is trimmed,
non-empty, and at most 200 characters on create; checkpoint `lastDecision` and
`nextAction` are each at most 10,000 characters and at least one must be
non-blank; quest `estimateMinutes` is null/omitted or an integer from 1
through 2,147,483,647; quest status is `ready`, `in_progress`, `review`, or
`done`; and prerequisite removal versions are positive integers. Parent,
milestone, and prerequisite endpoints must be UUIDs in the same project;
self-parent and self-prerequisite are rejected, cycles are rejected, and an
active quest run blocks status/project transitions. Request IDs remain
idempotent and a reused ID with different fields is a conflict.

M13 currently has no finite route limit for project descriptions, quest titles,
quest notes, blocked reasons, or milestone titles (the DAL columns are TEXT).
Coordinator v1 therefore sets explicit codec-only ceilings so its artifact is
actually bounded: project/quest/milestone titles 200 characters,
quest/project descriptions and notes 10,000 characters, blocked reasons 2,000
characters, at most 5 source references, at most 25 total editable items, and
at most 32,768 UTF-8 bytes of source bodies. These ceilings do not alter
manual M13 commands; the future transaction-aware helpers must reject a
coordinator payload above them before invoking those commands.

## Compatibility and rollback fence

Older bundles without coordinator fields remain valid for the existing M17/M13
paths. Already-deployed pre-coordinator web, worker, and readiness binaries are
immutable releases: they know only their shipped run-kind allowlist
(`quest`,`library_enrichment`, and `assistant_guide` where the M17 movement
release is deployed) and cannot be made compatible by adding a row or changing
a config value. When one sees an active `assistant_coordinator` (or
any unknown future kind), it keeps the existing unsupported-kind fence: idle,
read-only, no claim/cancel/retry/cleanup mutation, and no provider call. Its
run detail remains read-only/unsupported. Its readiness may remain green for
the old paths, but it must not advertise coordinator support.

Coordinator activation requires an explicit new compatibility release. The
release manifest and readiness response must advertise
`coordinatorContract: 1`, the supported `assistant_coordinator` run kind, the
installed baseline migrations `0018_movement_assistant` and
`0019_quest_grouping`, the exact future coordinator-migration fingerprint, and
the M20 export record-kind capability. The server enables coordinator writes
only when the migration inventory, run-kind allowlist, readiness schema, worker
capability marker, and export/restore capability all agree. A missing, stale,
or mismatched marker is a fail-closed unavailable feature, not an inferred
compatibility upgrade.

A bundle containing `assistant_coordinator` data or a coordinator proposal must
be rejected before writes when the target lacks the explicit compatibility
release and future migration. Existing `assistant_guide` behavior is not
silently upgraded. Unknown run kinds and unknown coordinator event types are
also rejected before any write.

The compatibility fixture must insert an active unknown run with both
`running` and `cleanup_pending` variants. An old worker and readiness path must
leave status, next step, version, cleanup flag, and provider-call count
unchanged; known work remains governed by the existing fence. Read-only detail
must be available, while cancel, accept, retry, claim, and cleanup commands
return unsupported/not-found without mutation. A new runtime must process a
coordinator row only with the explicit capability marker and must leave an
unknown future kind fenced.

## M20 export guard

Until M20 has a matching export *and restore* record contract, its exporter must
fail closed if it encounters any of the following rather than omit the row and
produce an unrestorable bundle:

- an `agent_runs.run_kind` of `assistant_coordinator` or another unknown kind;
- a `run_artifacts` body with `kind: "assistant_coordinator_proposal"`;
- a `coordinator_edit` or `coordinator_apply` event, or any event/artifact
  linked to a coordinator run; or
- a known exportable run whose event/artifact references an unsupported kind.

The guard applies to active, terminal, archived, and otherwise hidden rows;
export cannot make dangling references by filtering on status. It must reject
before creating a partial bundle and report the offending stable run/event or
artifact ID. It must also reject a bundle presented to restore when its schema
version or record kind is not supported. A future M20 release may add these
record kinds only together with dependency ordering, explicit allowlists,
checksums, and a disposable round-trip proof; that release is outside this
M17 slice.

## Implementation and rehearsal path

1. Add a pure contract codec/validator and a deterministic combined fixture
   containing canonical project/quest/prerequisite references, source refs,
   and advisory recommendations. Test checksum, provenance normalization,
   bounds, unknown-field rejection, and round-trip equality without a DB.
2. Add the coordinator request/run/artifact/event representation behind the
   unsupported-kind gate. Reuse M17 preflight's selected-source version and
   checksum recheck; do not add provider execution.
3. Add validated owner-edit events and the transaction-aware subset-apply
   service. Reuse M13 command helpers and emit the idempotent receipt. First
   update the M13 milestone writers to use the shared graph lock contract.
4. Add M21 handoff tests proving recommendation review cannot enqueue or mutate
   grants/equipment, then separately rehearse provider opt-in.
5. Only after the migration inventory and post-0019 release review, file the
   additive schema migration and update worker/readiness allowlists together.

The focused test/rehearsal set should prove:

- deterministic fixture and codec round-trip, canonical provenance, and
  lowercase checksums;
- stale source, stale owner version, missing migration, archived record,
  cross-project reference, duplicate item, and parent/prerequisite cycle fail
  before any DB or byte write;
- a selected subset applies all-or-nothing, repeats to the same receipt, and
  rejects a divergent reuse of the request ID;
- a selection fingerprint changes when item IDs, expected versions, proposal
  version, payload checksums, or immutable artifact checksum changes, and a
  transactionally revalidated exact selection applies once;
- a forced late prerequisite failure leaves no project/quest/prerequisite
  changes and no successful receipt;
- concurrent parent, milestone, and prerequisite writers serialize under the
  shared advisory → endpoints → milestones → project order without deadlock;
- queue/admission, assignments, grants, equipment, and provider-call counts
  remain unchanged for coordinator apply;
- the already-deployed worker/readiness fixture observes both an active unknown
  kind and `assistant_coordinator`, keeps the rollback fence, and proves that
  only the explicit compatibility release marker enables coordinator work;
- M20 export rejects coordinator/unknown run kinds, artifacts, and events
  before producing a partial bundle, and restore rejects unsupported kinds; and
- a disposable DB rehearsal matches the pure plan without live or Unraid
  access.

## Open decisions before implementation

- The exact migration number/name after `0019_quest_grouping` is pending the
  authoritative inventory; no number is reserved by this note.
- The exact serialized name and transport shape of the compatibility marker
  are release-review details; its required fields and fail-closed semantics
  are fixed here.
- The final item bounds and editable field allowlist should be copied from the
  reviewed M13 command limits rather than introduced here.
- The bounded replacement event is preferred over arbitrary patches, but its
  storage shape should be confirmed when the additive run-event schema is
  designed.
- M21 owns assignment/equipment preflight and confirmation; this contract only
  defines the handoff and its no-enqueue guarantee.
