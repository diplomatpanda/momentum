# M20 portability contract: milestone completion trails

## Status and boundary

This is a docs-only M20 contract, pending Luna review. It describes how the
M19-04 trail held at `6d4853a` (`../Momentum-m19-trail`) crosses the existing
M20 portable bundle. It does not change runtime code, migrations, provider
configuration, live data, vault data, or restore permissions.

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
`completionTrail` object. Non-completion milestone updates remain valid
legacy events and never gain a synthesized trail.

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
portable bundle must still contain every ID referenced by a snapshot. A
missing ID or a present ID with the wrong owner, type, immutable reference
chain, run target, or checksum is a validation conflict and is rejected before
restore.

## Nested validation

Validation is applied after the normal v2/v3 envelope, checksum, timestamp,
and record-order checks. The bundle owner is `local`; `owner_key` is not
serialized. Every nested reference must resolve to one exported record in
that owner scope:

1. The event `projectId` must resolve to a project. The payload
   `milestoneId` and trail `milestoneId` must be the same stable ID, and that
   milestone must resolve to the event project.
2. A trail `project.id` must equal the event project. Its positive versions
   and timestamps are retained as observed values. A checkpoint, when present,
   must have a valid project version and timestamp; its text is not inferred.
3. Every trail quest must resolve to a quest with `status: done`, local owner,
   and stable ID. Its historical `membership.projectId` and
   `membership.milestoneId` must equal the snapshot’s project and milestone.
   The current quest row may differ only because of later regroup/archive;
   that is historical divergence, not a reason to rewrite or silently remap
   the snapshot.
4. Every decision `eventId` must resolve to a `run_event` whose `runId`, type,
   request ID when present, sequence, and timestamp agree with the snapshot.
   The decision type is one of the held M19 set: `accepted`, `discarded`,
   `changes_requested`, `retry_requested`, `retry`, or `revise`; the M20
   `run_event` payload allowlist must cover each type that the snapshot cites.
   The run must resolve to the same quest and local owner. A quest completion
   event ID, when present, must resolve to an allowlisted project event for
   that quest and project.
5. An `acceptedArtifact` must resolve to an artifact for the same run; its
   checksum and creation time must match exactly, and the artifact’s body
   checksum must validate. No artifact text is copied into the trail.
6. `provenance.status: recorded` must contain unique, deterministically
   ordered stable content-item IDs, all present under the same owner.
   `provenance.status: missing` must retain a non-empty factual reason and
   must not contain invented source IDs.
   Source IDs are evidence links, not resolver instructions; M20 does not
   resolve note relations while restoring a trail.

Unknown nested fields, malformed IDs, null-vs-present reference drift,
cross-project links, duplicate decisions/quests, changed candidate evidence,
and checksum or timestamp disagreement fail closed. Validation is complete
before restore planning, transaction begin, attachment provisioning, or
`0020_note_relations` replay.

## Bounds and compatibility

The existing M19 limits remain normative:

- complete encoded `milestone_updated` payload: at most 64 KiB UTF-8;
- at most 24 retained completed quests;
- at most 8 retained decisions per quest;
- omission counts are exact and count only omitted quests and decisions for
  retained quests, as defined by M19.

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
  `validateRecord`, and `validateReferences`; keep the event in the existing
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
   regroup or project archive. Assert the snapshot’s old project/milestone
   membership and bytes remain unchanged while current rows retain their
   present state.
3. **Legacy/prior completion:** include `false -> true` without a trail and
   assert it restores as historical prior completion with no inferred quest,
   run, artifact, or provenance links.
4. **Reject-before-write cases:** remove each nested quest, decision event,
   run, artifact, or provenance source; then mutate project/milestone/quest
   scope, run target, artifact checksum, request ID, or snapshot event ID.
   `validateBundle` and restore must reject before rows, relation rows,
   attachment rows, or asset bytes become visible.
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
