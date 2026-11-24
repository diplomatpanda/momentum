# M17 coordinator persistence handoff

## Status and boundary

This is a held, docs-only handoff for the first coordinator persistence slice.
It is based on the exact `f15aa40e6eea10323e5e07970fd3cac4a9a86ad` checkout
and reconciled with the forward-safe reader verified at
`0648b33e72a4a1859f83dbcc9613d46af9ff9cd5` and integrated at
`50fb88b235a3ffe62445c3220ddf4da65182b6eb` where the run display boundary
matters. It does not
add SQL, an API, a worker branch, a provider, filesystem access, a vault read,
a queue admission path, or a UI.

The existing M17 codec and read-only coordinator preflight remain the source of
truth for proposal validation and selection rebuilding. This handoff defines
how a later implementation may persist that checked result without changing
the M13 graph rules, the M20 canonical JSON contract, or the existing Movement
guide lifecycle.

### Bounded disposable admission proof

The first bounded persistence proof is implemented in
`lib/db/coordinator-admission.ts`. `admitCoordinatorInTransaction` accepts only
the deterministic `mock` result, takes the logical-request advisory lock,
re-runs `preflightCoordinatorTx` inside the caller's repeatable-read
transaction, and then either compares the complete persisted recipe for an
exact replay or inserts the request, coordinator run, queued/completed events,
and immutable artifact before committing. It never calls the queue-slot
admission helper and never applies proposal edits.

`tests/m17-coordinator-admission-db.test.mjs` prepares an explicitly
disposable schema by widening only the test-database constraints for the
unassigned coordinator kind, seeds the synthetic source rows, and proves one
atomic admission, replay without duplicate rows, and stale source rejection on
the next replay. This is a test-only schema adapter; no migration, route,
worker, provider, readiness marker, or live write is part of this slice.

## Existing persistence surface

The current schema already provides the smallest durable lifecycle:

- `assistant_requests` (migration `0018_movement_assistant`) stores the
  logical `request_id`, bounded `question`, JSON scope, fingerprint, and mock
  destination. In the shipped schema `request_id` is globally unique (the
  read path is owner-scoped); it is not a per-owner uniqueness key.
- `agent_runs` (migration `0009_agent_runs`, extended by `0018`) stores the
  attempt request ID, agent, status, review state, version, and run scope.
- `run_events` stores the ordered request/attempt event chain with unique
  `(run_id, sequence)` and idempotent `request_id` values.
- `run_artifacts` stores one body and checksum per run; the future coordinator
  DAL must treat that row as immutable and verify the checksum on every read.
  The shipped `run_artifacts` table has no checksum constraint and
  `readRunOutput` currently returns the body without recomputing it, so this is
  an explicit implementation requirement, not an existing guarantee.

The existing `lib/db/assistant.ts` transaction is the behavioral model: take
the request advisory lock, compare an exact replay, run server-side preflight,
reserve the open-run slot, insert the logical request and attempt, and append a
queued event. Completion inserts the artifact, appends the completion event,
and changes the run to `completed` with `review_state = 'pending'` under the
run version guard. A coordinator persistence implementation must preserve
those idempotency and version checks; it must not create a second request/run
or artifact store.

The current display boundary is intentionally guide-only. `getAssistantRunDetail`
and `GET /api/runs/[id]` accept `assistant_guide`; `/movement` and
`GET /api/movement/requests` use `getAssistantRequestHistory`. Before a
coordinator row can be persisted, that history query must explicitly filter
`assistant_requests.kind = 'guide'`; the current query does not yet do so. A
coordinator row must not be rendered as a Movement guide by widening that
query silently. `GET /api/runs/[id]` may expose an unknown coordinator row only
through the verified forward-safe reader: it returns owner-scoped run metadata
with `events: []` and `artifact: null`, never reads or exposes the unknown
run's body or events, and never falls back to the generic Movement scope
parser.
Until a typed coordinator reader and review surface are approved, coordinator
history/detail is either omitted from guide history or returned as unsupported,
while the stored rows remain queryable by a future coordinator DAL.

### Shipped-surface self-check

The independent review found no separate author self-check artifact in this
checkout. These checks are therefore frozen as part of this handoff. The
current worker allowlist is `quest`, `library_enrichment`, and
`assistant_guide`; `worker/scope.ts` silently maps an unknown scope kind to
`quest`; the legacy queue-admission count excludes coordinator; readiness
reports only the existing migration/schema health; the old `/ready` query uses
an explicit `id IN (...)` required-migration set and compares the result to
that fixed set (22 migrations on this handoff baseline), so an additive row
outside the set does not change its count; and the workstation relay has its
own supported-kind fence. A coordinator release must not rely on any of those
generic fallbacks. It adds a typed coordinator scope and an explicit
capability marker, while older worker, readiness, history, command, relay, and
cleanup paths remain read-only and fail closed.

Before the first coordinator row is stored, the rollback image must already
be forward-safe at this boundary. Its unknown-run path must preserve metadata
only, return no body or events, and leave the row untouched; otherwise
coordinator persistence remains held. A future typed coordinator reader is a
separate path: it must recompute SHA-256 over the stored artifact body and fail
closed without returning that body when the checksum differs.

## Request, goal, and source scope

The logical request and proposal goal are one owner-confirmed, trimmed text
value with 1–2000 characters. The persistence boundary rejects blank, overlong,
non-string, path-like, provider-instruction, credential, and unknown request
fields before opening a write transaction. The bounded value is stored in the
existing `assistant_requests.question`; the proposal repeats the same value as
`proposal.goal` and the server compares them exactly. No new free-form goal
column is needed.

The current codec's generic proposal parser allows a larger goal ceiling for
its pure contract tests. The coordinator persistence entrypoint must enforce
this narrower 2000-character request/goal ceiling (and the implementation must
tighten or wrap that parser before admitting a row); the database check alone
is not a substitute for validating the proposal body and replay fingerprint.

The saved scope is explicit and server-built. It contains only:

```json
{
  "goal": "bounded reviewed goal",
  "sourceRefs": [
    {"kind": "library|project_checkpoint|quest", "id": "stable-id",
     "version": 3, "checksum": "lowercase-sha256"}
  ],
  "proposalVersion": 1,
  "immutableArtifactChecksum": "lowercase-sha256",
  "selectionFingerprint": "lowercase-sha256",
  "fixtureRevision": "m17-coordinator-fixture-v1",
  "destination": "mock"
}
```

For the fixture-only persistence slice, the values above have one canonical
identity. `goal` is `btrim(question)` and must equal `proposal.goal` byte for
byte after trimming. `sourceRefs` are sorted by the M20 code-unit comparator
over `kind:id`, contain no duplicates, and are server-derived. The immutable
artifact body is exactly the UTF-8 bytes of M20 `canonicalJson` applied to the
validated proposal; `immutableArtifactChecksum` is SHA-256 of those bytes.
`selectionFingerprint` is the existing domain-separated M17 selection hash
over the server-rebuilt descriptor. The existing
`assistant_requests.fingerprint` stores the domain-separated canonical request
identity hash over `{contractVersion, goal, sourceRefs, proposalVersion,
immutableArtifactChecksum, selectionFingerprint, fixtureRevision,
destination}`; it is not a second ad hoc JSON serialization. The request
fingerprint, artifact checksum, selection fingerprint, and every source
checksum are lowercase SHA-256 values and are compared on replay.

The request scope above is not the generic `RunScope` used by quest and guide
runs. The persisted coordinator run scope must be a separate typed object with
`kind = 'assistant_coordinator'`, the exact fixed fields needed by this
fixture, and no unknown keys. It must be validated before persistence and by
any coordinator reader. Generic `parseScope` fallback, capability checks, or
provider dispatch must reject a coordinator scope rather than treating it as a
quest or guide.

Only the existing M17 source kinds are accepted. The source rows, owner and
project checks, archive checks, versions, and server-derived checksums come
from `preflightCoordinatorTx`; clients cannot replace them with displayed
source text. Assignment and equipment recommendations remain advisory data in
the proposal and are not a permission to enqueue work or change grants.

The run uses the existing local Movement agent (`agents.template_id =
'movement'`) and its current read/draft scope. No new agent identity,
capability, grant, provider, or companion is created. The persisted
`agent_id`, owner key, source refs, destination, and scope must be checked
against that existing Movement record before admission.

## Deterministic proposal and fingerprint contract

The Mock/fixture path must produce the same proposal bytes for the same fixture
revision, bounded goal, source projections, and source checksums. The proposal
is validated by `validateCoordinatorProposal`; its artifact checksum is
`coordinatorProposalChecksum`, which uses the existing M20 `canonicalJson`
implementation. The server stores the exact UTF-8 body in `run_artifacts` and
the lowercase SHA-256 of those bytes.

The owner-visible selection is rebuilt with `rebuildCoordinatorSelection` and
bound to `coordinatorSelectionFingerprint`. Its descriptor contains the run
ID, proposal version, immutable artifact checksum, sorted stable item IDs,
target IDs, expected versions, and exact command-payload checksums. A future
writer accepts only the server-issued fingerprint and item IDs; it rebuilds
the descriptor from the immutable artifact and locked current rows before any
M13 helper or receipt. Proposal item IDs remain review identities and never
become database IDs or command request IDs.

The fixture contract must include one source-backed proposal with at least one
existing target and one new proposal item, a same-project prerequisite or
parent reference, deterministic recommendations, and a negative unresolved or
stale source case. It must prove that changing one source byte, version,
proposal item, payload checksum, proposal version, or artifact checksum changes
the fingerprint or fails closed. No real provider response is accepted as
fixture evidence.

## Transactional persistence turn

The first implementation may use the deterministic Mock/fixture result, but
the durable turn must be one transaction with the same request/run/artifact
identity:

1. Lock the logical request ID with the existing advisory-lock convention.
2. Re-read any existing `assistant_requests` row and its coordinator run. An
   exact request, goal, source scope, proposal checksum, and fingerprint
   returns the saved run/artifact; any changed value is a conflict.
3. Validate the bounded request and the Movement owner/scope, then run the
   repeatable-read coordinator preflight and rebuild the selection descriptor.
4. Reserve the coordinator open-run slot, insert the `assistant_requests` row
   with `kind = 'coordinator'`, insert the `agent_runs` row with
   `run_kind = 'assistant_coordinator'`, and append the queued event using the
   attempt request ID. Existing guide rows and uniqueness behavior are
   unchanged.
5. For the offline deterministic stage, insert the validated proposal artifact,
   append `assistant_completed`, and update the same run to
   `status = 'completed'`, `review_state = 'pending'`, and the next version,
   all before commit. A failure rolls back request, run, event, and artifact
   together.

For this first slice the committed rows are exact and fixture-only:

- `assistant_requests.kind = 'coordinator'`, `destination = 'mock'`, the
  canonical goal/scope/fingerprint above, and one globally unique logical
  `request_id`;
- one `agent_runs` row with `run_kind = 'assistant_coordinator'`, the Movement
  agent, `scenario = 'draft'`, `adapter_id = 'mock'`, no quest or Library
  target, `status = 'completed'`, `review_state = 'pending'`, and the next
  version after the guarded completion update;
- event 1 is exactly `type = 'queued'`, `request_id = attemptRequestId`, and
  payload `{ "assistantRequestId": <assistant-row-id>, "destination": "mock", "kind": "assistant_coordinator" }`;
- event 2 is exactly `type = 'assistant_completed'`, no request ID, and
  payload `{ "assistantRequestId": <assistant-row-id>, "kind": "assistant_coordinator", "immutableArtifactChecksum": <artifact-checksum>, "selectionFingerprint": <selection-fingerprint>, "proposalVersion": <positive-integer> }`;
- one immutable `run_artifacts` row contains the exact proposal bytes and
  matching checksum; no second request, run, artifact, receipt, queue,
  workstation, workspace, provider, grant, assignment, or equipment write is
  allowed.

The offline transaction does not call `requireRunQueueSlot`, does not leave a
coordinator row in a claimable queued state, and does not extend the legacy
waiting-run limit. A later worker slice must separately specify admission and
claim semantics before adding coordinator to any allowlist.

`coordinator_edit`, proposal replacement, owner acceptance, inverse apply, and
M13 receipts are not part of this persistence slice. Their event payloads and
replay rules require a separate contract; this slice admits only the two base
events above and leaves the run pending review.

If a later worker generates the artifact instead, it must use the existing
worker completion transaction and version guard, and it must not claim this
held offline stage as complete until the coordinator worker branch is
explicitly reviewed. No transaction writes workspace projects, quests,
milestones, prerequisites, assignments, equipment, grants, queue rows, or
provider state. Review acceptance and any M13 apply are separate future
transactions with separate owner confirmation.

## Provisional compatibility migration and fail-closed release

The migration is provisional only: current operations reserve through held
`0031` and held `0032`; after those inventories are released, re-inventory the
checkout and reserve the next free slot. No numeric migration ID or filename
is authoritative in this handoff. It must
additively extend the `0018` request-kind and run-kind checks for exactly
`coordinator` / `assistant_coordinator`, add the coordinator filtered open-run
index, and preserve all guide target checks and indexes. This handoff does not
file or apply that migration.

Readiness must advertise coordinator support only when the migration, run-kind
allowlist, typed coordinator scope, Movement agent/scope, deterministic fixture
revision, and matching M20 export/restore capability are all present. The
marker must carry the actual applied migration ID and fingerprint, contract
version, fixture revision, and M20 record-contract capability; its migration ID
remains inventory-dependent. A missing, stale, or mismatched marker reports
coordinator unavailable; it must not infer support from a UUID, row shape, or
partial migration. The old readiness response remains healthy for old paths but
must not claim coordinator support.

The worker, workstation relay, run commands, history, and cleanup paths must
select only explicitly supported run kinds. Current and older releases
continue to ignore coordinator and unknown future rows: they do not claim,
retry, cancel, clean up, mutate, or call a provider for them. Rollback and
cleanup paths preserve the active/cleanup fence and leave unsupported rows
read-only until a compatible release is restored. The old Movement guide path
continues to process only `assistant_guide`, and guide history must retain its
explicit `kind = 'guide'` filter.

The future typed coordinator reader must perform an artifact integrity check:
recompute SHA-256 over the stored body and fail closed without returning the
body if it differs from the stored checksum. The old unsupported reader is
metadata-only and does not read the artifact or event rows. If the rollback
image cannot provide that forward-safe metadata-only behavior before rows are
stored, coordinator persistence remains held and no coordinator rows may be
shipped to that binary.

## M20 portability guard

Until M20 ships a matching coordinator record contract, export rejects before
producing output when it sees a coordinator request/run, coordinator artifact
or event, or an unknown/unsupported referenced record. It must not filter those
rows and emit a partial bundle. Restore applies the same record-kind and schema
version gate before provisioning assets or writing workspace rows; a bundle
containing coordinator records on an older target is rejected before any
write. Once supported, request, run, event, artifact, source provenance,
proposal checksum, selection fingerprint, and review state must round-trip
losslessly with the existing canonical JSON/checksum rules.

## Acceptance handoff

The next implementation review must provide pure tests and a disposable
transaction test for:

- request/goal bounds, exact replay, changed-goal/scope conflict, and attempt
  request-ID conflict;
- deterministic fixture proposal bytes, artifact checksum, source marker, and
  selection fingerprint, including one-byte/version/item/payload changes;
- exact base event payloads and sequences, globally unique logical and attempt
  request IDs, no generic scope fallback, no queue/admission/workspace/relay
  writes, and no edit/proposal-apply event acceptance;
- Movement agent and explicit source-scope enforcement;
- atomic request/run/event/artifact completion with `completed` + `pending`
  review, plus rollback on each injected failure, a rollback-image unknown-run
  read that returns metadata only with no body/events, and a future typed-reader
  checksum failure that returns no artifact body;
- guide history exclusion, forward-safe unsupported detail, and old
  readiness/worker/workstation-relay behavior for active, cleanup-pending,
  coordinator, and unknown-future rows;
- the provisional readiness capability marker and inventory-dependent
  migration gate;
- M20 export and restore rejection before output or writes, followed by a
  lossless round-trip fixture only after the matching capability exists.

No inverse apply, automatic queueing, provider call, filesystem mutation,
grant/equipment change, live rehearsal, or production/vault action is part of
this handoff. The next stage is a separately reviewed additive migration and
coordinator DAL/worker implementation that preserves this contract.
