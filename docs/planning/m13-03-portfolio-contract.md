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
3. **Migration inventory rechecked.** Before implementation, refresh from the
   authoritative main branch and confirm that provisional `0027` is still
   unused. If another change claims it, choose the next free number and update
   this proposal before creating SQL.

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
  standaloneQuests: Array<...>;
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
      | { status?: QuestStatus; priority?: 0 | 1 | 2 | 3 | 4; targetWindow?: TargetWindow }
      | { state?: ProjectState; priority?: 0 | 1 | 2 | 3 | 4; targetWindow?: TargetWindow };
  }>;
};
```

The actual implementation may use a discriminated union instead of the
illustrative shorthand above. It must reject duplicate `(kind,id)` entries,
empty batches, mixed ownership, and patches that are not valid for the target
kind. Operations are normalized by `(kind,id)` for fingerprinting and lock
ordering.

### Transaction and active-run rules

1. Open one transaction and lock request receipt plus target rows in stable
   `(kind,id)` order. This prevents a batch from observing versions from
   different snapshots and avoids lock-order deadlocks.
2. Reuse the existing project and quest domain validators and their event
   writers. In practice this may require extracting transaction-scoped helpers;
   the route must not duplicate the existing archive, prerequisite, state, or
   run checks with ad hoc SQL.
3. A quest with a queued, running, awaiting-approval, or completed/pending
   review run may receive a priority or target-window edit, but a status edit
   is rejected for that operation with `active_run`. A mixed patch on that row
   is atomic: do not apply its safe fields while rejecting its status field.
4. Project state transitions retain the existing close/archive protection. An
   unresolved run prevents a batch from moving the project to `done` or
   `archived`; it does not prevent a priority/window-only edit.
5. A stale version never overwrites a row. The stale row is a per-operation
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
  no target or event changes are committed.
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
  result_json     JSONB NOT NULL
  created_at      TIMESTAMPTZ NOT NULL
  PRIMARY KEY (owner_key, request_id)
```

The fingerprint is SHA-256 over canonical JSON of the normalized operations,
including expected versions and patch fields. The first request inserts the
receipt and commits it with row changes and events. A same-request retry with
the same fingerprint returns the stored result with `replayed: true`, even if
the rows have since changed. The server never reapplies the edits. Reusing the
request ID with a different fingerprint returns 409 `request_reuse_mismatch`
and does not read it as a new batch.

The insert, row locks, row writes, events, and receipt update must be one
transaction. A crash rolls back both the workspace changes and receipt, so a
retry can safely execute once. A concurrent same-request call waits on the
receipt row and receives the committed result.

### Event-history representation

Project-linked quest edits can reuse `project_events` with a
`portfolio_batch_applied` type and the quest ID in payload. Project edits use
the same table. Standalone quests currently have no owner-scoped event table;
the implementation must either add a minimal `quest_events` table in 0027 or
explicitly remove standalone quests from the portfolio scope before coding.
The recommended choice is the additive `quest_events` table so every accepted
operation has per-record history and replay remains auditable. Do not pretend
that a project event exists for a standalone quest.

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
   returns 409 `conflict`, leaves every row untouched, and stores a replayable
   receipt.
7. **M12 overview and responsive review.** After a batch, project overview
   still shows the factual checkpoint, recent events, linked sources, and
   deterministic next quest. Browser checks cover 393px and desktop widths,
   keyboard access, no horizontal overflow, mixed-conflict recovery, and the
   empty portfolio state.

## Review questions before implementation

1. Approve the numeric priority mapping and date-only target window, or choose
   the text/range alternatives before reserving SQL.
2. Confirm that standalone quests belong in the portfolio; if yes, approve the
   minimal `quest_events` addition.
3. Confirm the HTTP rule that mixed batches return 200/`partial` while an
   all-conflict batch returns 409/`conflict`.
4. Confirm that priority/window-only edits are allowed during active runs while
   status and project close/archive edits remain protected.
