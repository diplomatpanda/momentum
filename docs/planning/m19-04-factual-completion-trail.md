# M19-04 — Factual milestone completion trail

## Status and scope

This is the design contract for the first completion-trail slice. It adds no
table, feed, migration, route, or read-time write. The trail is a read model
over owner-scoped `project_events`, `project_milestones`, grouped quests, run
events, and run artifacts. M13 parent/milestone grouping is a dependency: a
quest belongs to a milestone only through its canonical `milestone_id` and
same-project owner scope.

The trail is an optional factual presentation of a completed milestone. It
does not complete a milestone, change a quest, decide a run, copy an artifact,
or infer a relationship from titles, notes, or current membership.

## Existing evidence and the completion boundary

The current writers already provide the facts needed for this contract:

| Evidence | Existing record and payload | Trail use |
| --- | --- | --- |
| Milestone completion | `project_milestones.completed_at`; `project_events.event_type = milestone_updated` with `milestoneId`, title transition, and `completed: { from, to }` | A genuine completion is exactly a committed `false -> true` transition. The event ID and created time are the stable completion identity. |
| Milestone grouping | M13 grouped quest `milestone_id`, `project_id`, `owner_key` | Snapshot the grouped quest IDs and versions at the completion transaction. Never derive membership later from the current grouping. |
| Quest completion | Quest status `done`, plus the existing project event `simulation_accepted` or manual `quest_updated`/`quest_moved_in` history | Include only quests factually `done` at the completion boundary. Preserve the observed quest ID, version, status, and the event ID that supports the completion where one exists. |
| Review decisions | `run_events` decision types `accepted`, `discarded`, `changes_requested`, `retry_requested`, and `retry`/`revise` request payloads | Preserve decision type, event ID, run ID, request ID when present, and event time. Sort by event time, sequence, and ID. Do not turn a discarded or requested revision into an accepted result. |
| Accepted artifact | `agent_runs.review_state = 'accepted'` and the run's `run_artifacts` row | Link the accepted run ID and artifact checksum/created time. The trail never copies artifact text; the existing run detail remains canonical. |
| Project checkpoint | Current project checkpoint fields and `checkpoint_saved` event | Snapshot the observed project version, checkpoint time, `lastDecision`, and `nextAction` when a checkpoint exists. Existing empty checkpoint event payloads do not supply historical text, so a prior checkpoint without a completion snapshot is not reconstructed. |

At the moment a milestone update changes `completed_at` from null to a time,
the same transaction extends the existing `milestone_updated` event payload
with a `completionTrail` object. This is an extension of an existing event,
not a duplicate feed or new entity:

```json
{
  "milestoneId": "milestone-id",
  "title": { "from": "Plan", "to": "Plan" },
  "completed": { "from": false, "to": true },
  "completionTrail": {
    "schemaVersion": 1,
    "completionEventId": "event-id",
    "milestoneId": "milestone-id",
    "milestoneVersion": 3,
    "completedAt": "2026-01-20T12:00:00.000Z",
    "project": { "id": "project-id", "version": 7 },
    "checkpoint": {
      "projectVersion": 7,
      "savedAt": "2026-01-19T12:00:00.000Z",
      "lastDecision": "Continue the review",
      "nextAction": "Confirm the final source"
    },
    "quests": [
      {
        "id": "quest-id",
        "version": 4,
        "status": "done",
        "membership": { "milestoneId": "milestone-id", "projectId": "project-id" },
        "completionEventId": "project-event-id",
        "decisions": [
          {
            "eventId": "run-event-id",
            "runId": "run-id",
            "requestId": "decision-request-id",
            "type": "accepted",
            "at": "2026-01-20T11:59:00.000Z"
          }
        ],
        "acceptedArtifact": {
          "runId": "run-id",
          "checksum": "lowercase-sha256",
          "createdAt": "2026-01-20T11:58:00.000Z"
        },
        "provenance": { "status": "missing", "reason": "No cited source was recorded." }
      }
    ],
    "omitted": { "completedQuestCount": 0, "decisionCount": 0 }
  }
}
```

The exact event payload may omit optional fields, but it must retain canonical
IDs, versions, timestamps, event IDs, run IDs, request IDs where available,
and artifact checksums. `completionEventId` equals the containing event ID and
is filled from the generated event ID before insertion. The writer must reject
or fail the milestone transaction if it cannot build a valid same-owner
snapshot; it must not write a completion event that implies a trail it did not
capture. The first fixture uses a small milestone, so no pagination or
truncation behavior is introduced. If a later product limit is needed, it must
report explicit omitted counts and a missing-evidence state rather than
silently dropping members.

## Stable membership and historical decisions

The snapshot is created while the milestone row, project row, grouped quest
rows, and relevant run rows are locked by the completion transaction. A quest
is included when it is linked to this milestone and project, has the local
owner, and is `done` at that boundary. Its saved `version` and membership IDs
make later title edits, reparenting, reassignment, archive, or status changes
irrelevant to the historical membership.

For each included quest, decisions are the allowlisted run-event decisions
whose event time is no later than the completion boundary and whose run points
to that quest and local owner. An accepted artifact is eligible only when the
same run has `review_state = accepted` and a durable `run_artifacts` row at the
boundary. The link is to `/runs/<runId>` (or the existing equivalent detail
route), and the checksum is a factual integrity reference. A review decision
without an artifact remains a decision without an artifact link.

Provenance is never guessed from a title or from a later run. If the accepted
artifact has no recorded source/citation, if a citation marker is unresolved,
or if a historical source record is unavailable, the trail says
`provenance.status = "missing"` with a factual reason and keeps the run and
artifact links. It does not invent a source link or claim verification.

## Reopen and recomplete

Reopening a milestone is the existing `true -> false` update. It leaves the
prior `completionTrail` event immutable. Re-completing it is a new genuine
`false -> true` transition and writes a second `milestone_updated` event with a
new `completionEventId` and a fresh membership/decision snapshot. The UI shows
the latest completion by default and exposes earlier completion events as
historical entries; it never merges two snapshots or rewrites the old one.

An idempotent `true -> true` update creates no new completion event. A project
or milestone that was already completed before this contract shipped has no
snapshot unless an existing event contains `completionTrail.schemaVersion=1`.
Its trail is shown as **Prior completion — provenance unavailable** with the
event ID/time, and no current quest membership is backfilled. This prevents a
later regrouping or accepted run from becoming false historical evidence.

## Owner scope, reads, and M20 recovery

Every event, project, milestone, quest, run, run event, and artifact reference
must resolve through `owner_key = 'local'` and the expected project/milestone
relationship. A trail read must not cross owners, project IDs, or milestone IDs.
The trail is a projection of the existing chronological project-event stream;
it does not create a second feed. Project overview may continue to show its
bounded recent event list, while a milestone trail read scans only the
allowlisted completion events for that owner/project/milestone.

Reads are strictly read-only. They do not backfill missing snapshots, repair
links, change review state, archive records, or create a completion event.
Missing referenced quests, runs, artifacts, or sources are rendered as
unavailable historical evidence while preserving their IDs and checksums.

M20 export already preserves project events in chronological order and exports
run events, artifacts, checkpoints, versions, accepted decisions, and cited
source versions. The completion payload therefore travels as an existing
project-event record; no trail table or duplicate artifact record is needed.
Restore must retain the event ID/order/payload and validate each referenced
run/artifact/source. If a referenced record is absent from an intentionally
partial export, restore keeps the trail entry with an explicit unavailable
state rather than dropping or inventing it.

## Exact acceptance

The disposable fixture is owner-scoped and runs at the existing desktop and
phone widths (1440px and 393px):

1. Create one active project, one milestone, two same-project grouped quests,
   a checkpoint, and run history containing a revision/discarded decision plus
   one completed run with an accepted artifact and checksum. Complete the
   milestone through the real versioned update path.
2. Read the milestone trail and assert one completion event with stable
   milestone/project IDs, both done quest IDs and versions, the factual
   decision event IDs, and exactly one accepted run/artifact link. Assert no
   duplicate feed/table rows and no write-on-read by comparing event and row
   counts before and after the read.
3. Change a quest title/status or regroup it, reopen the milestone, then
   recomplete with a changed membership/decision state. Assert the first
   completion snapshot is byte-for-byte unchanged and the second has a new
   completion event ID and only the new boundary facts.
4. Seed a prior `completed: {from:false,to:true}` event without
   `completionTrail`. Assert the UI labels missing prior provenance and does
   not infer current membership or an artifact link. Remove/omit a referenced
   artifact in a restore fixture and assert the historical link remains with
   an unavailable status.
5. Assert owner/project/milestone mismatch cannot read another trail,
   archived project history remains factual, keyboard focus reaches each
   source link, and neither width overflows. Reduced-motion users see the
   same facts without animation.

The first slice is complete only when a reviewer can distinguish genuine
completion, reopen/recomplete history, accepted artifact evidence, and missing
prior provenance without any automatic workspace mutation.
