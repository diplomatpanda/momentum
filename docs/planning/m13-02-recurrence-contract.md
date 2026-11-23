# M13-02 — Original recurrence contract

The proposal below records the design review before implementation.
For the released behavior and verification, see the
[M13 closeout](m13-quest-planning.md#recurrence-and-milestone-completion),
[schedule ADR](../adr/0028-recurrence-dal-schedule-create.md) and
[recurrence recovery contract](m13-02-recurrence-recovery-schema-gate.md).

## Status and boundary

This is a review-only contract for the recurrence half of M13-02. It does not
add UI, SQL, routes, a scheduler, a worker, or autonomous run assignment.
Provisional migration allocation: **0028**, immediately after the held M13-03
portfolio reservation 0027. This review reserves the number for recurrence,
but adds no SQL and does not claim that the migration is applied. Before
integration, inspect the authoritative `schema_migrations` ledger and public
table inventory on the reviewed mainline; preserve 0027 for portfolio and use
0028 only if it is still unclaimed. Renumber this proposal if either slot has
been claimed by another merged change.

The released template foundation at `f89fbf6` (including migration
`0023_workspace_templates`) already supplies the contract recurrence must
reuse:

- owner-scoped project and quest templates with stable IDs and versions;
- preview before apply, including target-project version checks;
- source-template ID, kind, and version on created entities;
- composite owner/id references and a durable apply receipt with normalized
  payload hashing and replay protection;
- transaction-local insertion through the existing `insertProjectTx` and
  `insertQuestTx` workspace helpers and project-event history;
- owner/version-aware `readProjectTemplate` and `readQuestTemplate` reads with
  optional `FOR UPDATE`, plus owner/version-checked target-project locks in
  the apply transaction.

Its accepted template ADR intentionally leaves schedules and recurrence out of
scope. This proposal adds only the next bounded layer over that foundation.

## Exact dependencies and gates

Implementation may start only when all of these gates are satisfied on one
reviewed mainline:

1. **M13-01 is merged and released.** Parent/milestone grouping and
   prerequisite links have stable IDs, cycle rejection, idempotent link
   commands, and deterministic next-action selection. A recurrence template
   may carry dependency metadata only after this gate; recurrence creation
   must not invent a second dependency model.
2. **The held M13-02 template slice is reconciled.** Before coding, rebase or
   cherry-pick the accepted template implementation and confirm the final
   template columns, source-provenance fields, apply receipt shape, and
   owner-scoped composite foreign keys. Do not duplicate template tables or
   receipts.
3. **M12-01 remains the canonical project overview.** The project overview
   read model must be able to show the latest recurrence instance, its source
   template, and the next actionable quest without a competing selector.
4. **M12-02/03 write and source behavior remains intact.** Checkpoint/event
   history, linked Library references, and project/quest optimistic versions
   must continue through the existing typed paths.
5. **Migration inventory is refreshed.** Confirm from the actual reviewed
   mainline ledger that the shipped template inventory includes `0023` and
   that 0027 remains the held M13-03 portfolio reservation; 0028 must still be
   unclaimed before this design can reserve it for recurrence. Do not infer
   readiness from a filename or a stale branch list.

M13-03 portfolio planning, M17 Movement, M19 Discover, and M22 weekly selection
are not prerequisites for the schema or transaction fixture implementation.
M20 portability is a release gate for owner execution: recurrence/template
records, generated instances, receipts, and events must be recoverable
losslessly before any owner-facing create, materialize, skip, or reschedule
command is enabled. The isolated schema and transaction fixtures may be built
behind that gate, but they do not authorize live owner execution.

### M20 recovery gate for owner execution

The shipped M20 restore contract currently accepts the exact template schema
inventory while requiring `project_templates`, `quest_templates`, and
`template_apply_receipts` to be empty because the portable bundle has no
template record contract. Recurrence cannot treat that empty-template rule as
permission to run: enabling owner execution requires a later M20 contract
that round-trips, without omission or synthesis, the template IDs/versions and
child order, recurrence schedule/timezone/state/version, occurrence keys and
states, generated source provenance, command receipts, and recurrence events.
The restored rows and versions must compare equal on replay, including skipped
and rescheduled history. Until that lossless extension is released, only
disposable schema/transaction fixtures may exercise the recurrence code path;
production routes remain disabled.

## Civil schedule model

The first recurrence implementation is date-based and deliberately avoids
time-of-day scheduling. A schedule is evaluated in the owner's named IANA
timezone to determine the current civil date, but occurrence values are
calendar dates and never JavaScript timestamps. This avoids DST gaps and
ambiguous repeated clock times while keeping “every Tuesday” and “last day of
the month” truthful.

```ts
type CivilSchedule = {
  timezone: string;                 // IANA, for example America/New_York
  startDate: string;                // YYYY-MM-DD, inclusive
  endDate: string | null;           // YYYY-MM-DD, inclusive; null is open-ended
  frequency: "daily" | "weekly" | "monthly";
  interval: number;                 // 1..365
  weekdays?: Array<"MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU">;
  monthDay?: number | "last";       // 1..31; invalid dates use last valid day
  dueOffsetDays: number;             // 0..365
};
```

The first slice uses these hard bounds; they are part of the API contract, not
deployment configuration:

```ts
const RECURRENCE_LIMITS = {
  maxInterval: 365,
  maxDueOffsetDays: 365,
  defaultPreviewCount: 20,
  maxPreviewCount: 60,
  defaultPreviewHorizonDays: 90,
  maxPreviewHorizonDays: 366,
} as const;
```

Validation is strict and deterministic:

- `timezone` must be a recognized IANA zone; the stored value is canonical,
  not the browser's guessed zone.
- `startDate` must be a valid civil date. `endDate`, when present, must not be
  before it. The end is inclusive.
- `interval` must be an integer from 1 through 365. Values outside the bound
  return 400 `interval_out_of_range` before schedule calculation.
- Daily schedules reject weekday and month-day selectors. Weekly schedules
  require at least one weekday and reject `monthDay`. Monthly schedules require
  exactly one `monthDay` and reject `weekdays`.
- A monthly day such as 31 resolves to the last valid day of shorter months;
  `monthDay: "last"` is explicit and equivalent to that rule.
- `dueOffsetDays` must be an integer from 0 through 365. It is added to the
  occurrence's civil scheduled date. A late materialization does not move the
  due date forward to “today.” If that addition would leave the supported
  `0001-01-01` through `9999-12-31` civil-date domain, calculation fails with
  `invalid_date`; it is never clamped or silently shifted.
- Preview requests accept optional `count` and `horizonDays`. `count` defaults
  to 20 and must be 1..60. `horizonDays` defaults to 90 and must be an integer
  from 0..366. A returned upcoming date must be no more than `horizonDays`
  civil days after the evaluation date; missed dates are considered only within
  the same 366-day lookback and are still capped by `count`. Values outside
  either bound return 400 `preview_limit_out_of_range` without iterating the
  schedule.
- `count` is a hard total cap across missed and upcoming rows. Candidates are
  generated in ascending original date. If that prefix would contain only
  missed rows while an upcoming row exists, the preview keeps the earliest
  missed rows and replaces the final slot with the nearest upcoming row, then
  returns the selected rows in date order. With `count: 1`, the nearest
  upcoming row wins whenever one exists; otherwise the earliest missed row is
  returned. This deterministic policy prevents an old schedule from starving
  its next actionable occurrence while keeping one bounded result set.
- The horizon is an inclusive distance: 0 includes only the evaluation date;
  366 includes dates through evaluation date plus 366 civil days. Open-ended
  schedules are therefore safe to preview, and finite `endDate` still clips
  the result. At the supported civil-date boundaries, the preview window is
  intersected with that domain before candidate iteration, so boundary
  previews do not perform out-of-range arithmetic. Exact occurrence
  materialization accepts one key and does not accept an unbounded count or
  horizon.
- Time-of-day, hourly/minutely cadence, holiday calendars, business-day
  shifts, and locale-specific week numbering are outside M13-02.

Occurrence calculation uses the schedule's civil calendar:

- daily: every `interval` days from `startDate`;
- weekly: selected weekdays in every `interval`-th ISO week containing the
  start date; dates before `startDate` are never emitted;
- monthly: the selected day in every `interval`-th month from the start month.

The server returns a stable `occurrenceKey` derived from the recurrence ID and
the original scheduled civil date. It returns `originalScheduledOn`,
`effectiveScheduledOn`, and `effectiveDueOn` as `YYYY-MM-DD`. On first
materialization, effective and original scheduled dates are equal. A late
materialization does not change either date or the effective due date. A
reschedule changes only the effective fields; the original field and key never
change. There is no implicit catch-up burst: the owner explicitly previews and
selects each occurrence to create or skip.

## Recurrence and instance provenance

A recurrence pins a reviewed template reference at creation:

```ts
type Recurrence = {
  id: string;
  ownerKey: "local";
  mode: "project" | "quest";
  templateId: string;
  templateVersion: number;
  targetProjectId: string | null;
  targetProjectVersion: number | null;
  schedule: CivilSchedule;
  state: "active" | "paused" | "archived";
  version: number;
};

type RecurrenceUpdate = {
  recurrenceVersion: number;       // version observed by the preview
  currentTemplateId: string;
  currentTemplateVersion: number; // pinned source observed by the preview
  templateId: string;              // candidate pinned source
  templateVersion: number;
  currentTargetProjectId: string | null;
  currentTargetProjectVersion: number | null;
  targetProjectId: string | null;
  targetProjectVersion: number | null;
  schedule: CivilSchedule;
  effectiveFrom: string;           // YYYY-MM-DD, first date using the candidate
};
```

The template version is immutable for a recurrence. Editing a template does
not silently change future occurrences. An owner must explicitly preview and
confirm a recurrence update that rebases it to a new template version, using
the current template version and recurrence version as CAS inputs. If the
pinned template is missing or no longer owner-scoped, the recurrence becomes
blocked for review; it does not fall back to another template.

The recurrence mode is immutable. A candidate template must remain the same
mode and obey the held template target rules: a project template has no target
project, while a quest template may use only an owner-scoped, open target with
its current version.

Each materialized instance keeps both the held template provenance and the
recurrence provenance:

```ts
type OccurrenceProvenance = {
  recurrenceId: string;
  occurrenceKey: string;
  originalScheduledOn: string;
  effectiveScheduledOn: string;
  effectiveDueOn: string;
};
```

For a project-template recurrence, one occurrence creates one project and its
ordered quest children in the same transaction. Every created row points to
the same recurrence occurrence and retains its exact source-template ID,
kind, and version. For a quest-template recurrence, one occurrence creates
one quest, optionally in the explicitly versioned target project. A standalone
quest remains standalone; no project is invented to hold it.

The occurrence is the identity boundary, not the generated row's title or
position. A unique owner/recurrence/occurrence key prevents duplicate
instances even after a lost response.

### Transaction-local template materialization

Recurrence materialization reuses the released template normalization and the
transaction-local `insertProjectTx`/`insertQuestTx` workspace helpers from
`f89fbf6`, but it does not call the public `applyTemplate` function, its route,
or another independent `sql.begin`. `applyTemplate` owns a separate template
receipt and cannot atomically attach recurrence provenance. The recurrence
implementation must provide an internal `materializeOccurrenceTx(tx, ...)`
primitive that accepts the already-open transaction and returns the
created/replayed IDs.

One enclosing transaction owns the complete occurrence command: exact receipt
replay check, recurrence/template/target locks, template read, generated
project and quest rows, recurrence provenance, any project event, occurrence
state/version update, recurrence event, and recurrence receipt. A template
version or target CAS failure rolls back every generated row. A lost response
therefore retries the same receipt, not a second template application.

The lock and read predicates must match the released helpers: every template,
child-template, target-project, recurrence, occurrence, receipt, and event
lookup includes the owner key; every supplied template, target, recurrence,
occurrence, and instance version is re-read while its row is locked. Template
reads use the `readProjectTemplate`/`readQuestTemplate` owner-and-version
checks with `FOR UPDATE` in the write path, and generated rows use
`insertProjectTx`/`insertQuestTx` on the already-open transaction. A missing or
foreign-owner row is not substituted with another ID.

The released template slice has no prerequisite, parent-quest, or milestone
metadata. M13-02 recurrence must materialize that boundary explicitly: generated
quests have no dependency edges, and the materializer must not infer edges from
template order, notes, titles, or blocked text. A recurrence preview and apply
must reject dependency fields rather than silently dropping them. The only
dependency data in this slice is the existing ordinary project/quest graph
created through M13-01.

If a later template revision adds dependency metadata, it is a separate gated
extension. It may materialize only edges whose endpoints are in the same newly
generated project bundle, after every generated quest ID exists; a standalone
quest recurrence and a quest recurrence targeting an existing project reject
template dependency metadata until an explicit mapping contract is approved.
The extension uses a transaction-local prerequisite helper, not the public
`addQuestPrerequisite` function (which opens its own transaction): lock the
recurrence, template, occurrence, and target project first, then lock all
generated quest endpoints in sorted ID order, run the existing cycle query, and
insert edges/events before the outer transaction writes its receipt. No graph
edge is visible without the occurrence and generated rows.

## Explicit commands and no autonomous execution

The API names below are proposed boundaries only:

1. `POST /api/recurrences/preview` is read-only. It accepts the template ID
   and version, target project/version, and civil schedule, and returns the
   normalized schedule plus a bounded list of upcoming or missed occurrence
   keys. It never creates a recurrence or quest.
2. `POST /api/recurrences` creates a recurrence after the owner confirms the
   preview. The request includes a request ID, preview fingerprint, template
   version, optional target project version, and schedule. It stores no
   provider state and assigns no companion.
3. `POST /api/recurrences/:id/occurrences` materializes one exact occurrence
   after an owner confirms its key. The request includes recurrence version,
   occurrence key, and request ID. The server rechecks the pinned template,
   target project, and occurrence fingerprint in the same transaction.
4. `POST /api/recurrences/:id/occurrences/:key/skip` records an explicit,
   owner-reviewed skip from a fresh preview for a pending occurrence. It does
   not create or delete a project/quest. Reusing the exact skip request replays
   its receipt; changed reason, key, or version requires a new review and
   returns a conflict.
5. `POST /api/recurrences/:id/occurrences/:key/reschedule` records an
   explicit, owner-reviewed one-off date change. It includes occurrence
   version, recurrence version, and (when already materialized) the current
   instance version. Archived or done target projects are rejected before any
   receipt, event, or date write.
6. `POST /api/recurrences/:id/preview-update` previews a series update. It
   accepts a `RecurrenceUpdate` candidate and returns the normalized candidate,
   a bounded list of future keys from `effectiveFrom`, the existing occurrence
   boundary, and a fingerprint. It is read-only and never rewrites pending,
   skipped, or materialized occurrence rows.
7. `POST /api/recurrences/:id/update` applies exactly the reviewed series
   update. It accepts the same candidate, `requestId`, and preview fingerprint.
   The apply rechecks every optimistic version and date boundary in one
   transaction before changing the recurrence's template pin or schedule.

No command starts a run, assigns a companion, invokes a provider, or changes
the worker queue. A generated quest enters the ordinary existing quest lane
and waits for the owner to review and assign it through the current run
preflight and approval lifecycle.

## Skip and reschedule history

Prior occurrences and generated instances are never rewritten or deleted.
Store an occurrence record with a version and explicit state:

```text
pending -> materialized
pending -> skipped
pending --reschedule event--> pending or materialized
```

The original `occurrenceKey` remains stable across a reschedule. The row keeps
the immutable original scheduled date and records the current effective
scheduled/due
dates plus an immutable event payload. A replacement date cannot collide with
another effective occurrence in the same recurrence. The current row state is
`pending`, `materialized`, or `skipped`; `rescheduled` is an event, not a
fourth durable state. The reschedule event and current-row update commit
together.

The effective-date invariant is owner- and recurrence-scoped:

- `original_scheduled_on` never changes. `effective_scheduled_on` is the current
  effective civil date and `effective_due_on` is derived from it plus the
  recurrence offset. At most one row in a
  recurrence may have each effective date while its state is `pending` or
  `materialized`.
- A skipped row remains in `recurrence_occurrences` for audit and replay, but
  is excluded from the effective-date uniqueness set. A later occurrence may
  claim that freed date without rewriting the skipped row or its history.
- The database must enforce this with a partial unique index on
  `(owner_key, recurrence_id, effective_scheduled_on)` for non-skipped rows, in
  addition
  to the unconditional `(owner_key, recurrence_id, occurrence_key)` key. A
  service-side preflight is useful for a friendly error but is not the safety
  boundary.
- Reschedule, materialize, skip, and series-update transactions recheck the
  constraint after taking the prescribed locks. A unique violation is mapped
  to a deterministic 409 `effective_date_conflict`; no event, version, or
  generated row may remain from the failed command.
Rescheduling a materialized instance changes only the recurrence due/schedule
metadata through the typed quest update boundary; it does not alter title,
notes, status, project, or source-template provenance.

Skip is valid only before materialization and after the owner reviews the
current occurrence preview. Skipping leaves all prior instances intact and
records `recurrence_occurrence_skipped` with the request ID,
original/effective scheduled dates, effective due date, template version, and
reason. Repeating the exact reviewed request returns its original receipt;
changing its reason, occurrence version, or key returns a review-required
conflict. Once a quest exists,
the owner uses the ordinary quest status/archive controls; “skip” must not hide
or delete that canonical quest.

Reschedule records `recurrence_occurrence_rescheduled` with old/new dates,
old/new effective due dates, the immutable original scheduled date, the
occurrence and instance versions, and the request ID.
The schedule pattern itself does not change. A series-level schedule/template
edit is a separate explicit, previewed recurrence update and does not rewrite
prior occurrences. `effectiveFrom` must be strictly after the greatest
`original_scheduled_on` already present for the recurrence, including skipped
rows. This boundary means a series update cannot silently reinterpret an
existing occurrence key or its history. The preview reports that boundary and
fails with 409 `occurrence_boundary_conflict` if a candidate starts on or
before it. New future keys are calculated from the candidate schedule only
after that boundary.

For project-linked instances, keep the existing `project_events` entry for
creation and add the recurrence event details to that project's history. For
standalone quest instances, use a minimal owner-scoped recurrence/quest event
record in 0028; do not claim project history exists when there is no project.
The implementation must preserve the existing template apply events and
source links rather than adding a parallel history presentation.

## Idempotency and CAS

Reuse the held template receipt pattern: canonicalize the normalized command,
hash it, and persist a durable owner/request receipt in the same transaction as
the recurrence or occurrence change.

- Normalize nullable IDs, civil dates, selector order, template references,
  recurrence versions, and target-project versions before hashing. A series
  update fingerprint includes `series_update`, recurrence ID, the observed
  recurrence version, the observed current template ID/version, candidate
  template ID/version, observed current target project ID/version, candidate
  target project ID/version, normalized schedule, `effectiveFrom`, and the
  observed greatest original occurrence date. An occurrence command additionally
  includes occurrence key/version, instance version, effective old/new dates,
  and due dates.
- `requestId` is unique per owner and command. The apply payload repeats the
  preview fingerprint and all normalized candidate fields; a fingerprint is
  not a substitute for the explicit CAS values.
- Repeating the same request after a lost response returns the original
  recurrence/occurrence/instance IDs and outcome with `replayed: true`; it does
  not create another row or event.
- Reusing a request ID with any changed template ID/version, recurrence version,
  schedule, effective date, occurrence date, target-project version, or other
  input returns 409 `request_reuse_conflict` and makes no write. The original
  receipt remains authoritative.
- The unique owner/recurrence/occurrence key is a second safety net. If a
  request arrives with a new ID for an already materialized key, return the
  existing instance only when the normalized command exactly matches the
  stored occurrence; otherwise return a conflict requiring review.
- A receipt, recurrence/occurrence row, source-template version check,
  target-project version check, generated rows, and history events commit
  atomically. A crash rolls back all of them; a retry is safe.

### Generated request-ID domain

Generated project and quest rows need stable request IDs so a retry after a
lost response reuses the same workspace helper inputs without reusing the
caller’s command receipt. Derive each generated ID as a UUID-v4-encoded digest
of this canonical, domain-separated tuple:

```text
momentum:m13:generated-request:v1
ownerKey | recurrenceId | occurrenceKey | processKind
templateId | templateVersion | childTemplateId | childTemplateVersion
childPosition
```

Use a deterministic canonical encoding, hash it with SHA-256, take the first
16 bytes, and set the UUID version and variant bits to v4/RFC 4122. `processKind`
is distinct for the project instance and quest instance paths; a project root
uses a null child template/position, while each ordered quest child includes
its template ID, template version, and position. Owner, recurrence, and
occurrence values are always included, so equal child positions in different
domains cannot collide. The caller’s command `requestId` remains the sole key
for `recurrence_receipts`; it is never replaced by or derived from a generated
row request ID.

### Series update preview/apply

`preview-update` reads the recurrence, its pinned template, the candidate
template, the optional target project, and the greatest stored
`original_scheduled_on` in one repeatable-read snapshot. It validates ownership,
template/version availability, target state/version, schedule selectors, and
the `effectiveFrom` boundary. Its fingerprint binds that snapshot to the
normalized `RecurrenceUpdate` and includes the bounded candidate occurrence
keys. Preview changes no row and creates no receipt.

`update` must receive the exact candidate plus:

1. the recurrence version, current pinned template ID/version, and current
   target project ID/version observed by preview;
2. the candidate template ID/version, target project ID/version, schedule and
   `effectiveFrom`;
3. the preview fingerprint and a fresh owner/request ID.

The transaction locks and rechecks the recurrence, current/candidate template,
target project, and occurrence boundary. It then updates only the recurrence
schedule/template pin/target reference, increments the recurrence version,
appends `recurrence_series_updated`, and writes the receipt. It never rewrites
an occurrence row or generated quest/project. A new template version therefore
affects only keys calculated after `effectiveFrom`; prior rows retain their
original template provenance.

The apply conflict matrix is explicit: a changed recurrence version returns
409 `recurrence_stale`; a changed pinned or candidate template ID/version
returns 409 `template_stale`; a changed or closed target project returns 409
`target_project_stale`; a changed greatest original date or a date occupied by
an effective non-skipped row returns 409 `occurrence_boundary_conflict` or
`effective_date_conflict`; and a mismatched preview fingerprint returns 409
`preview_mismatch`. Every conflict is before the recurrence update, event, or
receipt write.

## Active-run CAS under concurrent admission

Current assignment and run-command paths lock the owner-scoped quest row with
`FOR UPDATE`, then lock its project when needed, and validate the supplied
quest/run version before enqueueing or changing a lane. Recurrence must use the
same boundary:

1. For an existing recurrence command, lock the owner-scoped recurrence row
   first. For a materialized quest reschedule, lock the owner-scoped quest row
   first as the assignment fence, then the recurrence row. A missing receipt
   is rechecked after this domain lock; an existing receipt is compared before
   any write.
2. After the recurrence lock, lock current/candidate template rows in sorted
   `(owner_key, id)` order, then the occurrence row(s), then all old/candidate
   target project rows in sorted `(owner_key, id)` order. A pending occurrence
   therefore uses recurrence → template → occurrence → target project. A
   materialized reschedule uses quest → recurrence → template → occurrence →
   target project. Series update uses recurrence → template → target project and
   never locks generated instance rows.
3. Re-read every supplied version while holding these locks. For a pending
   occurrence, no run can exist; then create the instance and its children.
   For a materialized quest reschedule, query unresolved runs while holding the
   quest lock.
4. If any run is queued, running, awaiting approval, or completed with pending
   review, return 409 `active_run`. Do not change dates or increment the quest
   version. The owner must cancel the run or resolve its review first.
5. If reschedule wins the quest lock first, increment the quest version in the
   same transaction. A concurrent assignment carrying the old quest version
   fails fresh-preflight/CAS and cannot enqueue against the old occurrence.
6. If assignment wins first, it commits the open run before reschedule obtains
   the quest lock; reschedule then sees the run and fails `active_run`.

The recurrence lock is the serialization boundary for series updates, one-off
reschedules, skips, and materialization. Thus a series update cannot pass its
boundary check while a reschedule is changing an occurrence, and no path takes
the target-project lock before the recurrence lock. The quest-first exception
is limited to materialized reschedule so the existing assignment CAS remains
deadlock-safe.

Every recurrence path must include `owner_key='local'` (or the authenticated
owner key) on recurrence, template, project, quest, run, receipt, and event
lookups. A foreign-owner ID must not be distinguishable from a missing target.
Do not bypass `assignSimulation`, `updateQuest`, project close protection, or
run review commands with direct client-side writes.

## Implemented 0028 field/table shape

The isolated schema slice is based on the exact Portfolio candidate
`5897337c8215cd4e5919f5c847573b1fdd7c08d4`, after reconciling the shipped
`0023_workspace_templates` tables and held `0027` portfolio reservation.
`migrations/0028_recurrence.sql` is storage/constraint-only: it does not
authorize owner execution, add a route or scheduler, or substitute for the
M20 recovery profile. The authoritative ledger and public table inventory
remain the integration authority; a filename alone never grants migration
availability.

Recommended additive shape:

```text
recurrences
  id, owner_key, request_id, mode, template_id, template_kind, template_version
  target_project_id, target_project_version
  timezone, start_date, end_date, frequency, interval
  weekdays, month_day, due_offset_days
  state, version, created_at, updated_at

recurrence_occurrences
  id, owner_key, recurrence_id, occurrence_key
  original_scheduled_on, effective_scheduled_on, effective_due_on
  state, version, instance_project_id, instance_quest_id
  created_at, updated_at
  UNIQUE (owner_key, recurrence_id, occurrence_key)

  CHECK (state IN ('pending', 'materialized', 'skipped'))
  UNIQUE INDEX (owner_key, recurrence_id, scheduled_on)
    WHERE state IN ('pending', 'materialized')

Generated `projects` and `quests` retain nullable owner-scoped
`recurrence_id`, `recurrence_occurrence_key`, and deterministic generated
request-ID provenance. The composite workspace-to-occurrence references are
deferrable so one transaction can write the generated row and occurrence
together; existing rows remain all-null and unchanged.

recurrence_receipts
  owner_key, request_id, command, payload_hash, normalized_payload
  result_json, created_at, PRIMARY KEY (owner_key, request_id)

recurrence_events
  id, owner_key, recurrence_id, occurrence_id, request_id, event_type
  recurrence_version, occurrence_version, instance_version
  original_scheduled_on, previous_effective_scheduled_on, effective_scheduled_on
  previous_effective_due_on, effective_due_on, template_id, template_version
  payload_hash, details, created_at
  UNIQUE (owner_key, request_id, event_type)
```

Use composite owner/id foreign keys consistent with the held template
migration. Add checks for frequency-specific selectors, valid dates, positive
intervals, legal occurrence states, and the target-project/version pair. The
partial unique index above is the durable effective-date constraint: skipped
history remains queryable but does not reserve its old date. Index
owner/recurrence/effective scheduled date and owner/state/effective due date for
bounded reads.
Use the small `recurrence_events` table for every recurrence transition so
standalone quests have the same durable audit surface; project-linked creation
may additionally retain the existing `project_events` entry. It is not a
generic workflow engine.

The unique index must be created only after a preflight detects existing
non-skipped duplicate effective dates; migration readiness fails with the
offending owner/recurrence identifiers rather than silently dropping history.

The implementation should express the effective-date rule as this PostgreSQL
partial unique index (after duplicate preflight), not as an application-only
check:

```sql
CREATE UNIQUE INDEX recurrence_occurrences_effective_date_uq
  ON recurrence_occurrences (owner_key, recurrence_id, effective_scheduled_on)
  WHERE state IN ('pending', 'materialized');
```

All date columns are PostgreSQL `date`, not timestamps. Template references,
target projects, generated instances, and events use owner-scoped composite
foreign keys. The event payload is append-only; replay returns the original
receipt and event identity instead of appending a second event.

The migration must include a readiness assertion and portable export/restore
handling for schedule, occurrence, source-template, and event fields. Existing
projects, quests, and template-created rows receive null recurrence provenance
and remain unchanged.

## Acceptance and focused tests

1. **Civil calculation.** Daily, weekly multi-weekday, monthly day-31 and
   monthly-last-day schedules produce deterministic inclusive dates, preserve
   due offsets, reject invalid selectors, and do not shift a missed occurrence
   to the materialization date. Boundary tests accept interval 1 and 365 and
   due offsets 0 and 365, while rejecting interval 0/366 and due offset 366.
   Preview count accepts 1 and 60, defaults to 20, rejects 0/61; horizon
   accepts 0 and 366, defaults to 90, rejects negative/367; the inclusive
   horizon edge and 366-day missed lookback are asserted without an unbounded
   date loop.
2. **Preview is read-only.** Preview returns normalized schedule and bounded
   next/missed keys without changing templates, projects, quests, versions, or
   events. A stale template or target project version blocks confirmation.
3. **Provenance.** Project-template recurrence creates one project bundle with
   ordered children; quest recurrence creates one quest (including standalone
   mode). All rows retain exact source-template and occurrence provenance. The
   test proves one enclosing transaction writes the occurrence, generated rows,
   event, and receipt, and that a stale template rolls back every row without
   invoking an independent template apply.
4. **Occurrence idempotency.** Repeating create/materialize/skip/reschedule
   with the same request returns the original result and no duplicate rows or
   events. Reusing a request ID with changed dates, template ID/version, or
   recurrence version returns 409 without partial rows. The test also asserts
   originalScheduledOn stays immutable while effectiveScheduledOn and
   effectiveDueOn change only on a successful reschedule, and that generated
   UUID-v4 request IDs are stable for the same owner/occurrence/process domain
   while remaining distinct from the caller's command receipt.
5. **Review-required skip/reuse.** A skip only succeeds from an owner-confirmed
   fresh preview of the current occurrence key, occurrence version, and reason.
   The exact reviewed request replays its original receipt; a changed reason,
   occurrence key/version, or reuse of a settled occurrence requires a fresh
   preview and returns the named review-required or already-settled conflict.
   A pending occurrence can be skipped once, remains visible as skipped, creates
   no instance, and leaves previous instances intact; it never becomes an
   implicit materialization or second event.
6. **Reschedule history.** A pending occurrence can be moved to a non-colliding
   civil date; a materialized instance can be rescheduled through current typed
   versioned editing; old and new dates plus request ID remain in history.
7. **Effective-date constraint.** Two non-skipped occurrences in one
   recurrence cannot commit the same effective scheduled date, including under
   concurrent reschedules or retries. A skipped occurrence remains in history,
   releases its effective date, and a later occurrence may claim that date
   without changing the skipped row or its event.
8. **Series update preview/apply.** Previewing a schedule/template/target change
   is read-only and returns a fingerprint, observed recurrence/template/project
   versions, greatest original-date boundary, and bounded future keys. Apply
   succeeds only with the exact candidate and fresh CAS values; a stale
   recurrence, template/version, target project/version, date boundary, or
   fingerprint returns the named 409 before any row/event/receipt write.
   Replaying the exact request returns the original recurrence version and
   event/receipt identity; changing the template, version, or date under the
   same request ID returns 409 with no write. Prior occurrence rows and
   provenance remain unchanged.
9. **Active-run race and target state.** Run admission and reschedule are
   exercised concurrently for queued, running, awaiting-approval, and
   completed-pending states. One transaction wins the quest lock; the other
   returns a truthful stale or `active_run` conflict, with no date/version drift
   or duplicate event. A reschedule targeting an archived or done project is
   rejected before any receipt, event, date, or version write.
10. **Template and dependency boundaries.** A recurrence pins its template
   version, does not mutate after template edits, and the current no-prereq
   template shape materializes no inferred graph edges. A future dependency
   extension is tested only for same-bundle endpoints under the documented
   sorted endpoint lock order. Applying a template or generating an occurrence
   never starts a run or assigns a companion.
11. **Database failure and atomic replay.** Inject a database failure after
   each materialization phase, including after generated project/quest rows and
   after the event or receipt is prepared but before commit. Assert that the
   single transaction rolls back the occurrence, generated rows, event, and
   receipt together, leaving no partial bundle. After recovery, retrying the
   same command succeeds with the same receipt and generated UUID-v4 request
   IDs; a later exact replay remains idempotent.
12. **Responsive canonical review.** The eventual UI has an empty state,
   preview/confirm, skip and reschedule conflict recovery at 393px and desktop
   widths, keyboard-reachable controls, no overflow, and links back to the
   existing project/quest/run detail routes.

## Review questions before implementation

1. Approve the date-only first slice and explicit IANA timezone, with time-of-
   day recurrence deferred.
2. Approve monthly day-31 fallback to the last valid day and the bounded
   interval maximum.
3. Confirm that missed occurrences require explicit owner selection and are
   never generated in a burst by a worker.
4. Confirm that owner execution remains disabled until M20 can recover the full
   recurrence/template record and history set losslessly, while schema and
   transaction fixtures may proceed behind that gate.
5. Approve deterministic UUID-v4-encoded generated request IDs with separate
   owner/recurrence/occurrence/process and template-child domains, independent
   of command receipt IDs.
6. Confirm the `f89fbf6` helper/lock contract and the actual mainline
   0027/0028 migration inventory before integration.

The schema fixture may run against the actual preceding template and portfolio
migrations, but owner execution remains held until M20 can round-trip the full
recurrence/template/history set losslessly. The remaining blocker is recovery
profile integration plus the transaction-local template-helper handoff, not a
scheduler implementation gap.
