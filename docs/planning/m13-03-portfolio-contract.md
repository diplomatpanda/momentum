# M13-03 — Portfolio planning shared contract (proposal)

## Status and scope

This is a review-only contract proposal for the M13-03 portfolio slice. It
does not add UI, routes, SQL, migrations, or a new mutation framework.

The slice gives the existing Quests workspace a cross-project read model and a
batch mutation boundary for priority and status edits. Optional target windows
are factual fields on projects and quests; they do not schedule work, start a
run, complete a quest, or move a quest between projects.

The existing project and quest detail pages remain the canonical editors. The
portfolio view links to those details and submits typed, versioned mutations;
it is not a second source of truth.

The later recovery requirements for `0027_portfolio` are held separately in
the [portfolio recovery profile](m13-03-portfolio-recovery-profile.md). This
slice does not broaden the accepted M20 export/restore contract.

## Exact prerequisite gates

Implementation may start only after all of these are true on the same reviewed
mainline:

1. **M13-01 released.** Parent/milestone grouping and prerequisite links have
   landed, including cycle rejection, idempotent link replay, deterministic
   next-action selection, and the existing prerequisite fixture suite. A
   portfolio row must be able to show the same blocked/actionable result as
   Hideout and the project overview.
2. **M12-01 released.** The project overview read model is the accepted
   server-derived shape for project goal, state, progress, checkpoint, recent
   events, linked sources, and next quest. The portfolio must extend or compose
   that shape rather than reimplementing a competing project selector.
3. **Migration inventory and readiness rechecked.** The release sequence keeps
   `0024`, `0025`, and `0026` ahead of the held `0027_portfolio` migration.
   Before integration, refresh the authoritative ledger and confirm those
   predecessors are released and `0027_portfolio` is the next applied marker;
   if another change claims 0027, choose the next free number and update this
   proposal before creating SQL. Readiness must require the exact 0027 marker
   and probe portfolio priority/window columns plus receipt and quest-event
   tables, not only the migration row.

M13-02, M17, M20, and M22 are not prerequisites for this slice. Templates,
briefings, export, and weekly selection must not be pulled into the batch
contract.

## Domain fields

Projects and quests each gain the same two planning concepts:

| Field | Recommended representation | Semantics |
| --- | --- | --- |
| `priority` | `SMALLINT NOT NULL DEFAULT 0`, check `0..4` | `0` none, `1` low, `2` medium, `3` high, `4` urgent. Sort descending only when the view asks for priority order. |
| `target_start_date` | nullable `DATE` | Inclusive calendar-day lower bound. Null means no lower bound. |
| `target_end_date` | nullable `DATE` | Inclusive calendar-day upper bound. Null means no upper bound. |

The server rejects a row where both bounds are present and start is after end.
Dates are calendar values, not timestamps; no browser or server timezone
conversion is allowed. A target window is descriptive and does not create a
run or a reminder.

Priority and target dates are independent on projects and quests. The first
slice does not silently copy project values into quests. A portfolio row shows
the explicit project and quest values and may provide a read-only effective
sort key; it must identify whether that key came from the project or quest.
This avoids hidden writes and keeps a batch retry deterministic.

### DDL options for implementation review

The provisional `0027` migration should be additive and reversible before any
live data is edited:

1. **Recommended fields:** add the three columns to `projects` and `quests`,
   plus checks for the priority range and valid date bounds. Add indexes only
   for the chosen portfolio order, such as `(owner_key, priority DESC,
   target_start_date, updated_at DESC)`; do not index every filter in advance.
2. **Enum alternative:** use a constrained text priority (`none`, `low`,
   `medium`, `high`, `urgent`) if explainable SQL and export readability are
   more valuable than compact ordering. The API contract remains the numeric
   labels above, so storage choice must not leak into clients.
3. **Window alternative:** use one nullable range column only if PostgreSQL
   range serialization is already an accepted portability contract. Otherwise
   the two date columns are clearer for existing JSON and restore code.

The implementation PR must choose one option, update export/restore and the
M12 read model together, and add the schema readiness assertion. No `0027_*.sql`
file is created by this proposal.

The held implementation may run a disposable storage-lifecycle proof before
portable recovery is released. That proof must confirm the 0023 owner/id
indexes satisfy 0027's composite foreign keys without redundant owner/id
constraints, insert and replay one receipt and quest-event stream, reject a
cross-owner event reference, and preserve the receipt when its quest is
deleted. It does not authorize UI, M20 portability, provider, vault, or live
deployment work.

## Read contract

Add a server-derived portfolio read model under the existing Quests workspace
(the exact route name is an implementation choice; `/api/portfolio` is the
proposed API boundary). It returns only owner-scoped records:

```ts
type PortfolioView = {
  projects: Array<{
    project: Project & {
      priority: 0 | 1 | 2 | 3 | 4;
      targetStartDate: string | null;
      targetEndDate: string | null;
    };
    quests: Array<Quest & {
      priority: 0 | 1 | 2 | 3 | 4;
      targetStartDate: string | null;
      targetEndDate: string | null;
      activeRun: { id: string; status: string } | null;
      blocked: boolean;
    }>;
  }>;
  standaloneQuests: Array<Quest & {
    priority: 0 | 1 | 2 | 3 | 4;
    targetStartDate: string | null;
    targetEndDate: string | null;
    activeRun: { id: string; status: string } | null;
    blocked: boolean;
  }>;
  order: "priority" | "target_start" | "updated";
};
```

The public response must use the existing `Project` and `Quest` detail shapes,
including stable IDs and versions, rather than a second abbreviated entity
shape. Project detail remains the source of checkpoint, milestone, linked
source, and recent-event facts. Quest detail remains the source of quest notes,
prerequisites, linked sources, and run/review controls.

The default order is deterministic: priority descending, target start with
non-null values first, updated time descending, then ID. A future owner choice
of order is a read-only query parameter and never a mutation. Archived
projects are omitted by default, matching existing workspace views; an
explicit archived filter must still preserve canonical links.

## Typed mutation contract

The existing typed inputs remain authoritative:

- Extend `UpdateProjectInput` with `priority` and a typed target-window object.
- Extend `UpdateQuestInput` with `priority` and the same typed target-window
  object.
- Keep `version` mandatory and preserve the current 200/409 entity response
  behavior for single-record edits.
- Route validation rejects unknown priority values, malformed UUIDs, invalid
  dates, reversed windows, and unsupported project/quest fields before opening
  a transaction.

The batch endpoint is an adapter over those domain operations, not a generic
JSON patch endpoint:

```ts
type PortfolioBatchRequest = {
  requestId: string;
  operations: Array<{
    kind: "project" | "quest";
    id: string;
    version: number;
    patch:
      | { priority?: 0 | 1 | 2 | 3 | 4; targetWindow?: TargetWindow }
      | { status?: QuestStatus; priority?: 0 | 1 | 2 | 3 | 4; targetWindow?: TargetWindow };
  }>;
};
```

The actual implementation may use a discriminated union instead of the
illustrative shorthand above. It must reject duplicate `(kind,id)` entries,
empty batches, mixed ownership, and patches that are not valid for the target
kind. Operations are normalized by `(kind,id)` for fingerprinting and lock
ordering.

### Transaction and active-run rules

The batch has no project reassignment operation and does not change project
state. Project operations are limited to priority/window fields; quest
operations may change status and priority/window fields. This keeps the lock
set to the row being edited and its already-associated project, instead of
silently expanding a batch into a project-move workflow.

The lock order is shared with the current single-edit and run-admission paths:

1. Begin one transaction and take an owner/request advisory lock (described
   below) before reading the receipt or targets.
2. Validate every target's UUID, operation kind, owner, and patch shape before
   locking any target. A cross-owner or missing target aborts the entire batch
   as not found; it is never returned as a per-record conflict.
3. Lock all quest targets with `owner_key='local'` using `FOR UPDATE`, sorted by
   quest ID. This matches `updateQuest`, `assignSimulation`, and
   `commandSimulation`. Do not lock a project first for a quest operation.
4. Derive the already-associated project IDs from those locked quest rows,
   add project-operation targets, de-duplicate, and lock them with
   `owner_key='local'` using `FOR UPDATE`, sorted by project ID. No source or
   target project set is needed because portfolio batches cannot reassign a
   quest. A priority-only quest edit may skip this dependent project lock; a
   status edit must take it because existing lane changes record project
   history. Taking the full set for every batch is also acceptable if the order
   remains quest-then-project.
5. For quest status operations, read the latest owner-scoped open runs while
   holding the quest/project locks. If the implementation locks run rows for a
   stronger snapshot, lock them sorted by run ID after projects. This is
   compatible with current assignment/command order: quest, project, run.
6. Apply accepted operations through transaction-scoped versions of the
   existing typed project/quest validators and event writers. The route must
   not duplicate archive, prerequisite, or run checks with ad hoc SQL.

The existing single-row helpers must gain the same local-owner predicates
before reuse: `projects.owner_key='local'`, `quests.owner_key='local'`,
`agent_runs.owner_key='local'`, and matching owner predicates on dependent
projects and events in every select and `FOR UPDATE`. A UUID alone is not an
ownership check. Cross-owner fixtures must place foreign-owner project,
quest, run, and event rows behind otherwise valid IDs and prove that local
single or batch requests return the same not-found response as an absent row,
with no local version, event, or receipt target mutation.

7. A quest with a queued, running, awaiting-approval, or completed/pending
   review run may receive a priority or target-window edit, but a status edit
   is rejected for that operation with `active_run`. A mixed patch on that row
   is atomic: do not apply its safe fields while rejecting its status field.
8. Project state transitions retain their existing close/archive protection in
   the single typed project path. They are not batch operations in this slice;
   an unresolved run still prevents a project from becoming `done` or
   `archived`.
9. A stale version never overwrites a row. The stale row is a per-operation
   conflict and its current typed record/version is returned for review.

## Partial conflicts and replay

The response is an explicit outcome envelope rather than a misleading single
success value:

```ts
type PortfolioBatchResult = {
  requestId: string;
  replayed: boolean;
  outcome: "applied" | "partial" | "conflict";
  applied: Array<{ kind: "project" | "quest"; id: string; version: number }>;
  conflicts: Array<{
    kind: "project" | "quest";
    id: string;
    reason: "stale" | "active_run" | "archived" | "invalid_transition";
    expectedVersion: number;
    currentVersion: number | null;
    current: Project | Quest | null;
  }>;
};
```

- All operations applied (including valid no-ops): HTTP 200, `applied`, no
  conflicts.
- At least one operation applied and at least one rejected: HTTP 200,
  `partial`; successful operations remain committed and rejected operations
  remain unchanged.
- No operation applied because every target conflicted: HTTP 409, `conflict`;
  no target or event changes are committed. The receipt is still committed as
  the only workspace-side write, so a retry can return the same conflict
  without rechecking or mutating targets.
- Malformed input, duplicate targets, or an invalid fingerprint: HTTP 400/409
  before mutation; no operation is attempted.

Each accepted operation increments only its own row version and emits one
history event containing `requestId`, previous values, new values, and the
source `portfolio_batch`. A replay does not increment versions or append
events.

### Same-request replay receipt

Use a small dedicated receipt table in provisional `0027` rather than adding a
generic command framework:

```text
portfolio_batch_receipts
  owner_key       NOT NULL DEFAULT 'local'
  request_id      UUID NOT NULL
  fingerprint     TEXT NOT NULL
  http_status     INTEGER NOT NULL CHECK (http_status IN (200, 409))
  result_json     JSONB NOT NULL
  created_at      TIMESTAMPTZ NOT NULL
  PRIMARY KEY (owner_key, request_id)
```

The fingerprint is SHA-256 over canonical JSON of the normalized operations,
including expected versions and patch fields. At transaction start, take an
owner/request advisory lock using the same namespace for every batch:

```sql
SELECT pg_advisory_xact_lock(
  hashtextextended('momentum:portfolio:' || owner_key, 131),
  hashtextextended(request_id::text, 131)
);
```

Then read the receipt `FOR UPDATE` (or insert it under the primary key) before
locking targets. The first request inserts the receipt and commits it with row
changes and events. A same-request retry with the same fingerprint returns the
stored result, `http_status`, and `replayed: true`, even if the rows have since
changed. The server never reapplies the edits. Reusing the request ID with a
different fingerprint returns 409 `request_reuse_mismatch` and does not read it
as a new batch.

An all-conflict batch is special: the transaction locks and validates targets,
finds that no operation can apply, builds the complete 409 result, inserts the
receipt with `http_status=409`, and commits. It must not update a project,
quest, run, or event. The route returns 409 only after that commit. A retry
finds the committed receipt under the advisory lock and returns the same
immutable conflict outcome (`replayed: true` is the only retry metadata
change). A crash before commit rolls back the receipt and leaves all targets
untouched, so a retry may evaluate the batch again.

For applied or partial outcomes, target locks, row writes, events, and receipt
commit in the same transaction. A concurrent same-request call waits on the
advisory lock and receives the committed result. The receipt is not a generic
command framework and is never garbage-collected before the retention policy
is reviewed.

### Event-history representation

Project-linked quest edits can reuse `project_events` with a
`portfolio_batch_applied` type and the quest ID in payload. Project edits use
the same table. The implementation must also add the smallest owner-scoped
`quest_events` table in 0027 so standalone quest creation and later edits have
portable per-record history; a project event must never be fabricated for a
standalone quest:

```text
quest_events
  id             UUID PRIMARY KEY
  owner_key      TEXT NOT NULL DEFAULT 'local'
  quest_id       UUID NOT NULL
  sequence       INTEGER NOT NULL CHECK (sequence > 0)
  event_type     TEXT NOT NULL
  payload        JSONB NOT NULL
  request_id     UUID
  created_at     TIMESTAMPTZ NOT NULL
  UNIQUE (owner_key, quest_id, sequence)
  FOREIGN KEY (owner_key, quest_id) REFERENCES quests (owner_key, id)
```

The migration must first establish the owner/id uniqueness required by that
composite foreign key. Event rows are append-only and are written in the same
transaction as their quest mutation. Quest creation after 0027 appends
sequence 1 (`quest_created`); subsequent typed edits append the next sequence
with before/after fields, and a batch records its request ID in every affected
quest event. The event writer locks the quest row before calculating the next
sequence, so two concurrent edits cannot create duplicate or out-of-order
sequences. `event_type` and payload fields are allowlisted; unknown payload
keys, non-local owners, missing quests, duplicate sequences, and cross-owner
references fail closed.

#### Pre-0027 standalone quests

0027 must not fabricate a `quest_created` row for a standalone quest that
already exists when the table is introduced. Its owner-scoped event stream is
truthfully empty: there is no sequence 1, and no project event is synthesized
as a substitute. The migration inventory check must assert that these legacy
standalone quests have zero `quest_events` rows after migration. This empty
stream is distinct from a missing event caused by a failed new write because
all post-0027 standalone mutations insert their event in the same transaction
as the quest mutation.

The first post-0027 mutation of a legacy standalone quest starts its recorded
history at sequence 1 with `event_type:
"quest_history_started"`. Its payload contains only the factual detach
operation plus typed before/after values; it never claims that the quest was
created at that time. A newly created standalone quest still starts with
`quest_created` at sequence 1. Later edits use the normal allowlisted event
types and continue from the highest sequence. If the first mutation is a
portfolio batch, its `requestId` is preserved on the `quest_history_started`
row and the batch result still reports one event for the accepted quest.

Relinking is an existing single-quest feature and remains in scope. A
standalone-to-project move appends a factual `quest_project_linked` event to
the quest's existing stream (or `quest_history_started` when the stream is
empty) and a `quest_moved_in` event to the destination project, in one
transaction. A project-to-standalone move appends `quest_moved_out` to the
source project and a factual `quest_project_unlinked` event to the quest
stream, using `quest_history_started` when no earlier standalone history
exists. A project-to-project move updates both project histories and does not
invent a standalone event. These operations retain the existing quest-then-
project lock order; their event writes are atomic with the quest row update.
While a quest with a preserved standalone stream is currently linked, ordinary
edits remain represented in the project history. The stream is retained and
the next detach records the next factual standalone transition.

M20 export adds `quest_event` after its referenced `quest` and before records
that depend on event history. Schema-3 quest records carry an explicit
`eventHistory` value: `"not_applicable"` for project-linked quests,
`"legacy_empty"` for pre-0027 standalone quests with no event rows, or
`"recorded"` for standalone quests with one or more event rows. It emits
event records ordered by `(questId, sequence)` and preserves event ID, owner,
request ID, type, payload, and timestamp. M20 restore validates the quest
reference, owner, event-history state, payload allowlist, record checksum, and
deterministic order before inserting:

- `not_applicable` requires a non-null `projectId` and zero `quest_event`
  records;
- `legacy_empty` requires `projectId: null` and zero `quest_event` records;
- `recorded` requires at least one event and contiguous sequences beginning at
  1, whether the quest is currently standalone or linked. Sequence 1 may be
  either `quest_created` (a new post-0027 quest) or `quest_history_started`
  (the first recorded mutation of an older standalone quest); the importer
  validates the actual type and payload rather than inferring or synthesizing
  one. A recorded stream remains in the export after a quest is linked to a
  project.

Restore inserts event rows directly in dependency order without firing new
application events. Exact replay compares the event-history state, event rows,
and checksums; any nonempty mismatch rolls back the complete restore. A
schema-2 bundle has no `eventHistory` or `quest_event` records, so importing it
into a schema-3 database defaults linked quests to `not_applicable` and
standalone quests to `legacy_empty`. Legacy bundles therefore remain truthful
and byte-compatible without fake backfills.

### M20 portability version/default/replay policy

The current M20 product bundle is exact `format:
"momentum-portable-export"`, `schemaVersion: 2`, and `owner: "local"`.
Schema 2's record allowlists, order, checksums, and strict unknown-field
validation are frozen; M13 must not silently add portfolio fields or
`quest_event` records to schema 2. The implementation must coordinate a
schema-version 3 M20 extension before 0027 is eligible for release:

- schema 3 keeps the same format and owner, adds portfolio fields and the
  `quest_event` record type/order, and preserves stable IDs, request IDs,
  timestamps, versions, and per-record SHA-256 checksums. Every schema-3 quest
  record includes the explicit `eventHistory` value described above;
- pre-0027 rows export with `priority: 0`, `targetStartDate: null`, and
  `targetEndDate: null`; these are the exact database defaults, not inferred
  display values;
- a schema-2 bundle restored into a schema-3 database may omit the new fields
  and receives those exact defaults. A schema-3 bundle must include the fields
  with their explicit values. Unknown schema versions, missing required keys,
  unknown nested keys, wrong owner, duplicate canonical IDs/sequences, broken
  references, or changed checksums are rejected before writes;
- M20 restore accepts only explicitly supported schema 2 or 3 bundles after
  the validator and exact disposable migration/table inventory are updated.
  It does not coerce schema 1 or future versions, and it never silently drops
  portfolio or event records;
- initial restore requires the disposable destination to be empty. Replay is
  accepted only when every product row, standalone quest event, version,
  defaulted field, ordering key, and attachment state is exactly equal. Any
  nonempty mismatch is a strict conflict that rolls back the transaction; no
  partial merge, overwrite, or event synthesis is allowed.

M20 export/restore and round-trip fixtures are therefore an implementation
gate for 0027, not an optional follow-up. The portfolio schema cannot claim
portable standalone history until schema 3 validates, exports, restores, and
replays it exactly.

## UX and M12 compatibility constraints

- The planning view lives under existing Quests navigation; it adds no camp
  button and no map or marketing surface.
- Mobile is a single-column project/quest list with touch targets of at least
  44px. Batch selection and the review summary remain reachable by keyboard;
  conflicts are announced in a status region and each conflicting record links
  to its canonical detail page.
- Desktop may use a denser table or grouped columns, but the same fields and
  controls must remain available.
- Project detail continues to render the M12 checkpoint, events, linked
  sources, milestones, and next quest from its existing overview. Portfolio
  updates must invalidate or refresh that read model after a successful batch;
  they must not duplicate checkpoint or next-action logic.
- A batch is never presented as execution approval. Status changes remain
  explicit owner edits, and active runs remain reviewable from their existing
  run route.

## Acceptance scenarios for M13-03 implementation

1. **Cross-project ordering.** Two active projects and three quests with
   distinct priorities and open/closed target windows render in deterministic
   priority/window order. Every row opens the existing project or quest detail,
   and a reload returns the same versions and order.
2. **Typed single edit compatibility.** Priority and window edits through
   project and quest detail use the existing version field, preserve existing
   fields, and append one history event. Invalid ranges and priorities are
   rejected without a write.
3. **Partial stale batch.** A three-operation batch contains two current
   versions and one stale version. The two current rows update, the stale row
   does not, the response is `partial`, and exactly two accepted events are
   present.
4. **Active-run protection.** A quest with a queued/running/approval or
   completed-pending run rejects a status batch operation without applying a
   bundled priority edit. A priority-only edit is allowed. Closing or
   archiving its project remains blocked until the run is resolved.
5. **Replay.** Repeating the exact request returns the identical applied or
   partial result with `replayed: true`, unchanged versions, and no duplicate
   events. Reusing the request ID with a changed patch returns 409 and makes no
   workspace change.
6. **All-conflict batch.** A batch whose rows are all stale or run-protected
   takes the owner/request advisory lock, returns 409 `conflict`, leaves every
   target row and event untouched, commits only the receipt, and replays the
   same immutable 409 outcome with replay metadata.
7. **Ownership boundary.** Local and foreign-owner project, quest, run, and
   event fixtures prove that single and batch requests cannot read, lock,
   mutate, or reveal the foreign records. A mixed local/foreign batch aborts
   before any local target or receipt mutation.
8. **Standalone history.** Creating and editing a standalone quest appends
   owner-scoped ordered quest events; moving standalone → project → standalone
   preserves the stream, records the factual link/unlink transitions under
   the existing locks, and exports the stream even while the quest is linked.
   A batch appends one event per changed standalone quest; event IDs,
   sequences, request IDs, payload integrity, and restore order survive
   schema-3 export, initial restore, exact replay, and mismatch rejection.
9. **M20 round trip.** Schema-2 legacy defaults and schema-3 explicit
   portfolio/event fields pass strict validation, checksum comparison, empty
   restore, and exact-equal replay. Unknown versions and nonempty conflicts fail
   before writes.
10. **M12 overview and responsive review.** After a batch, project overview
   still shows the factual checkpoint, recent events, linked sources, and
   deterministic next quest. Browser checks cover 393px and desktop widths,
   keyboard access, no horizontal overflow, mixed-conflict recovery, and the
   empty portfolio state.

## Review questions before implementation

1. Approve the numeric priority mapping and date-only target window, or choose
   the text/range alternatives before reserving SQL.
2. Confirm the exact schema-3 M20 extension and schema-2 defaulting policy
   before 0027 implementation.
3. Confirm the minimal owner-scoped `quest_events` table and its portable
   sequence/integrity rules.
4. Confirm the HTTP rule that mixed batches return 200/`partial` while an
   all-conflict batch returns 409/`conflict` with a committed receipt.
5. Confirm that priority/window-only edits are allowed during active runs while
   status and project close/archive edits remain protected.
