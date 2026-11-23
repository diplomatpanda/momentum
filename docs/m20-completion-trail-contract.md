# M20 portability contract: milestone completion trails

## Status and boundary

Independent review and 37 disposable PostgreSQL export and restore checks
verified the M20 codec at `263686c`, including the combined grouping, media,
note relation, and historical completion fixture. The M19-04 writer records
both mock and non-mock acceptance evidence as described below. The writer
and project view go through an additional integrated browser gate.

The trail remains a nested immutable snapshot in an existing
`project_event` record. It is not a new table, feed, or JSONL record type.
Portable schema v3 remains the M23 `0020_note_relations` contract; adding a
trail does not consume another bundle version or alter the appended
`note_relation` ordering.

## Event and snapshot semantics

The exporter preserves every allowlisted `milestone_updated` event in its
original ID, project ID, timestamp, order, and payload:

The event payload is exact-key validated as `milestoneId`, `title: {from,to}`,
and `completed: {from,to}`; a genuine completion may add only the
`completionTrail` object. `completionTrail` **absent** means a legacy event.
If the key is present, including as `null`, it must be a valid M19 snapshot;
present-but-malformed or partial data is rejected. A trail on any transition
other than `false -> true` is also rejected. Non-completion milestone updates
remain valid legacy events and never gain a synthesized trail.

- A **legacy event** has the normal `milestoneId`, title transition, and
  boolean `completed` transition but no valid `completionTrail`. A legacy
  `false -> true` completion is retained as prior history with provenance
  unavailable. Restore must not backfill a trail from current quests, runs,
  artifacts, or sources.
- A **completion snapshot** is the exact M19 `completionTrail` object nested in
  a committed `false -> true` event. `completionEventId` equals the containing
  event ID; its project, milestone, quest membership, versions, decisions,
  artifact checksums, provenance, checkpoint, and omission counts are carried
  as historical evidence. Restore never recomputes, merges, or rewrites it.
- A later `true -> false -> true` cycle produces a new event and a new
  snapshot. The earlier event remains byte-for-byte unchanged. An idempotent
  `true -> true` update produces no completion snapshot.

Current regrouping, reparenting, title/status edits, or project archive do not
rewrite a snapshot. The stable quest/run/artifact IDs and the historical
membership inside the snapshot remain visible; a reader may report a current
record as unavailable or no longer matching historical membership. The
containing event, project, and milestone are required. Preserve an absent
nested historical reference verbatim. Reject a present record with the wrong
owner, type, immutable reference chain, run target, or checksum before restore.

## Nested validation

Validation is applied after the normal v2/v3 envelope, checksum, timestamp,
and record-order checks. The bundle owner is `local`; `owner_key` is not
serialized. Validate nested references against records present in that owner
scope. This does not relax the required references on canonical records
outside the snapshot.

1. The event `projectId` must resolve to a project. The payload
   `milestoneId` and trail `milestoneId` must be the same stable ID, and that
   milestone must resolve to the event project.
2. A trail `project.id` must equal the event project. Its positive versions
   and timestamps are retained as observed values. A checkpoint, when present,
   must have a valid project version and timestamp; its text is not inferred.
3. A present trail quest must have the same stable ID and local owner. The
   snapshot’s historical `status: done`,
   `membership.projectId`, and `membership.milestoneId` must be valid and
   agree with the snapshot’s project and milestone. Do not compare those
   historical values with the current quest title, status, project, parent, or
   milestone: later edits, regrouping, reparenting, or archive are permitted
   divergence and must not rewrite or silently remap the snapshot. Historical
   membership is validated even when the quest row is absent.
4. A present decision `eventId` must resolve to a `run_event` whose `runId`,
   type, request ID, and timestamp agree with the snapshot. The M19
   snapshot intentionally omits `sequence`; read it from the referenced
   canonical `run_event` and validate that event’s own positive sequence.
   The decision type is one of the held M19 set: `accepted`, `discarded`,
   `changes_requested`, `retry_requested`, `retry`, or `revise`; the M20
   `run_event` payload allowlist must cover each type that the snapshot cites.
   Within a quest, decision array order remains M19’s `at`, canonical event
   sequence, then event-ID order. Validate tied timestamps by sequence and ID
   when both events are present. Preserve the recorded array without sorting.
   A present run must resolve to the same quest and local owner. A present
   quest completion event must prove completion for that quest and historical
   project.
5. A present accepted artifact must belong to the recorded run and have a
   matching body checksum and creation time. Match decision and artifact
   timestamps at the snapshot’s observed precision. A v1 millisecond
   observation may match a canonical timestamp with PostgreSQL microseconds.
   Keep both original timestamps. A present artifact run must be accepted and
   belong to the historical quest. The trail carries no artifact text.
6. `provenance.status: recorded` must contain unique, deterministically
   ordered stable content-item IDs. A present source must be a local content
   item.
   `provenance.status: missing` must retain a non-empty factual reason and
   must not contain invented source IDs.
   Source IDs are evidence links, not resolver instructions; M20 does not
   resolve note relations while restoring a trail.

Unknown nested fields, malformed IDs, null-vs-present reference drift,
cross-project links, duplicate decisions/quests, changed candidate evidence,
and checksum or timestamp disagreement fail closed. Validation is complete
before restore planning, transaction begin, attachment provisioning, or
`0020_note_relations` replay.

## Candidate event payload allowlists

These are the exact payload families required to carry and validate a trail;
they are not permission to export arbitrary project history. Every listed
shape rejects unknown keys, wrong scalar/null types, and missing required
fields. The `project_event` `projectId` and `run_event` `runId` remain the
outer scope; nested IDs must agree with them.

| Record/event | Exact payload family | Scope and legacy note |
| --- | --- | --- |
| `project_created` | `{ name }` | Existing M20 fixture and live project creation; `name` is a string. |
| `checkpoint_saved` | `{}` **or** `{ lastDecision, nextAction }` | The held M19 writer emits `{}`; the existing M20 synthetic v2 fixture carries the text form. Preserve either exact legacy form, with no other keys. The trail checkpoint text comes from the snapshot, not from this event. |
| `milestone_updated` | `{ milestoneId, title: { from, to }, completed: { from, to } }` with optional `completionTrail` | Legacy title-only, `true -> true`, `true -> false`, and `false -> false` events omit the trail. The optional trail is legal only for `false -> true`; when present it is a valid schema-1 snapshot. |
| `simulation_accepted` / `run_accepted` | `{ title, questId, runId }` | Actual lane events with the same shape. Both are eligible completion evidence when `questId`, `runId`, and historical project scope agree; `run_accepted` is the canonical non-mock lane event. |
| `quest_updated` / `quest_moved_in` | `{ questId, title: { from, to }, status: { from, to }, projectId: { from, to }, parentQuestId: { from, to }, milestoneId: { from, to } }` | Actual held M19 manual/grouping evidence. Each `from`/`to` value is a string or null where the underlying field permits null. A `quest_updated` or `quest_moved_in` row is eligible for a nested quest `completionEventId` only when its `status.to` is `done` and its quest/project scope matches the historical snapshot. |
| `quest_moved_out` | `{ questId, title }` | Actual legacy regroup evidence, not an eligible quest completion event by itself. If included by the broader event export, preserve this exact shape. |

The run-event allowlist follows the held M19 decision union. Current M19
writers emit `accepted`, `discarded`, `changes_requested`, and
`retry_requested`; `retry` and `revise` are retained as historical aliases in
the held model and must not be newly written by this portability slice:

| Run event | Exact payload family | Scope and legacy note |
| --- | --- | --- |
| `accepted` / `discarded` | `{ command, note? }` | `command` is exactly `accept` or `discard`; `note` is an optional string. Existing M20 synthetic accepted rows use `{ command }`. |
| `changes_requested` / `retry_requested` | `{ command, note?, resultRunId }` | Actual M19 revision/retry request rows; `command` is exactly `revise` or `retry`, respectively; `note` is required and non-empty for `changes_requested` and optional for `retry_requested`; `resultRunId` must point to the linked successor attempt with the same quest/content target. |
| `retry` / `revise` | `{ command, note? }` | Held-model legacy aliases only; preserve if an existing historical row uses them, but add no new writer. Their referenced run and request identity remain mandatory. |

For every decision, `eventId` is the portable identity. A present `run_event`
supplies the canonical sequence. An absent historical decision event retains
its ID in the snapshot. A negative fixture must reject an unknown project/run event
type, a `milestone_updated` trail on the wrong transition, a present null or
partial trail, extra payload keys, a missing `resultRunId`, a successor with
the wrong predecessor/quest, and a decision whose referenced event has the
wrong run, request, type, or timestamp.

## Bounds and compatibility

The existing M19 limits remain normative:

- complete encoded `milestone_updated` payload: at most 64 KiB UTF-8;
- at most 24 retained completed quests;
- at most 8 retained decisions per quest;
- `omitted.completedQuestCount` and `omitted.decisionCount` are bounded,
  nonnegative historical counters. The first counts completed quests omitted
  beyond the retained 24; the second counts omitted decisions only for
  retained quests, as defined by M19.

An existing snapshot’s counters are authoritative payload data: preserve them
byte-for-byte and validate their shape, but never recompute them from current
membership after regrouping or archive. The bundle can verify retained IDs,
retained event timestamps, caps, counter types, and exact round-trip bytes; it
cannot prove the identities or exact post-regroup live membership of omitted
rows that the snapshot deliberately did not store. A new fixture may compute
exact counters only from a complete, time-bound candidate set and decision
event set. Otherwise it must preserve the bounded historical counters and
label the omitted identities as unverifiable, never infer a replacement count.

M20 also keeps its manifest record counts, per-record SHA-256 values, raw
`records.jsonl` hash, attachment byte/hash checks, and v3 relation limits.
The trail payload is measured as part of the complete project-event payload,
not as a separately compressed or truncated field. Any bound violation is a
pre-restore rejection; no partial snapshot is accepted.

Relation-bearing v3 bundles still append `note_relation` after the existing
record types and require the exact `0020_note_relations` migration. A trail
may cite content items that also participate in note relations, but restore
does not resolve, reorder, retire, or reactivate those relation rows. v2
bundles and v3 bundles without relation rows remain compatible when they have
no completion-trail event.

## Implementation locations and fixture plan

The eventual code change belongs only in the established M20 paths:

- **Exporter/validator:** `scripts/m20-export.mjs` — extend the
  `project_event` payload allowlist and nested checks near `EVENT_PAYLOAD_FIELDS`,
  `RUN_EVENT_PAYLOAD_FIELDS`, `validateRecord`, and `validateReferences`; do
  not replace either allowlist with a wildcard. Keep events in the existing
  chronological `project_event` order. The synthetic entry points are
  `createSyntheticFixture`, `createSyntheticGroupingFixture`,
  `createSyntheticNoteRelationFixture`, and `exportSyntheticFixture`.
- **Restore/preflight:** `scripts/m20-restore.mjs` — keep
  `project_event` in `RESTORE_ORDER`, validate before `buildRestorePlan`, and
  preserve the exact payload in `insertRow`/`restoreToDisposable`. The v3
  schema gate and relation replay remain independent and continue to require
  `0020_note_relations` only for relation rows.
- **Tests:** extend `tests/m20-export.test.mjs` for database-free byte and
  reference validation, and `tests/m20-restore.test.mjs` for dry-run,
  transactional restore, equal replay, and no-visible-reference failures.
  Do not use live databases, provider calls, vault paths, or real asset roots
  in the fixture.

Candidate deterministic fixtures:

1. **Complete v3 trail:** one project, milestone, checkpoint, two same-project
   grouped done quests, a prior revision decision, an accepted artifact, and
   recorded source provenance. Include one legacy `milestone_updated` event
   plus one valid completion snapshot and, when combined with the existing v3
   fixture, one resolved/ambiguous/unresolved/retired note relation.
2. **Historical regroup/archive:** export the same stable quest IDs after a
   regroup or project archive, changing the current quest title, status,
   project, and milestone as well. Assert validation still accepts the stable
   records, while the snapshot’s old `done` status, project/milestone
   membership, and bytes remain unchanged and current rows retain their
   present state.
3. **Legacy/prior completion:** include `false -> true` without a trail and
   assert it restores as historical prior completion with no inferred quest,
   run, artifact, or provenance links.
4. **Absence and conflict:** restore a snapshot with absent nested quest,
   decision event, run, quest completion event, artifact, and source records.
   Compare the exact saved snapshot and check the unavailable links on read.
   Reject changes to project/milestone/quest scope, run target, artifact
   checksum, request ID, or snapshot event ID that conflict with present
   records or the containing event.
   Also test absent-versus-present-malformed `completionTrail`, wrong
   transition, unknown/extra payload keys, invalid decision commands, and
   broken successor pointers. `validateBundle` and restore must reject before
   rows, relation rows, attachment rows, or asset bytes become visible;
   current quest title/status/membership divergence is an explicit
   non-rejection case.
5. **Bounds and round trip:** exercise 24/25 quests, 8/9 decisions, multibyte
   UTF-8 near 64 KiB, exact omission counts, two exports with fixed
   `generatedAt`, dry-run, first restore, equal replay, and export/record
   projection comparison. A v2 fixture without trails must still pass its old
   path; a v3 relation fixture must retain the independent 0020 gate.

The round-trip assertion compares stable IDs, event order, exact nested trail
JSON, current archive/regroup fields, run/artifact checksums, provenance IDs,
relation rows, manifest counts, and attachment bytes. It allows only the
existing documented database representation normalizations (UUID case,
canonical UTC timestamp precision, and lowercase checksum projection).
