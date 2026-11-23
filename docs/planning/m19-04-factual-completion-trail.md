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
and artifact checksums. Generate the event ID before building the payload.
Extend `recordProjectEvent` to accept that ID and the captured database time
for completion events. Existing callers retain their defaults.

Keep at most 24 completed quests and eight decisions per retained quest.
Save exact omitted quest and decision counts. Omitted decisions are counted
only for retained quests, because their missing quest rows already contribute
to the omitted quest count. A retained quest is chosen by stable ID and its
decisions by event time, sequence and ID before the UI orders the facts.
Artifacts and provenance remain independent of whether the associated
decision is omitted from the visible list. The complete encoded event may
use at most 64 KiB. If it still exceeds that bound, reject the completion
transaction and tell the owner why. A failed transaction leaves the
milestone and its event history intact.

## Stable membership and historical decisions

The completion transaction follows the existing quest → project → run
ordering. Read candidate quest IDs and versions without locks, acquire quest
locks in stable ID order, then lock the local project and its milestone with
separate owner-scoped queries. Under the project lock, re-read the complete
candidate membership and versions. If the set has changed, return a version
conflict so a retry can acquire the new set in the same lock order. Do not
acquire a newly discovered quest lock after locking the project. After the
milestone version and candidate set are stable, lock the relevant runs in
stable ID order. Capture one PostgreSQL time after the locks are held and use
it for `completed_at`, the event creation time, and the run-event cutoff.

A quest is included when it is linked to this milestone and project, has
the local owner, and is `done` at the captured boundary. Its saved `version`
and membership IDs make later title edits, reparenting, reassignment, archive,
or status changes irrelevant to the historical membership.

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

The completion payload travels as an existing project-event record. The M20
event allowlist must accept the exact `milestone_updated` payload including its
versioned `completionTrail` before shipping the writer. Validate the event,
milestone, quest, run, artifact and source references and checksums against
records present in the bundle. A reference to a present record with the
wrong owner, project, type or checksum is an error. Preserve missing
references verbatim in the immutable event, and derive the unavailable
status when the trail is read. Restore retains the event ID, time, order and
payload. Add portable fixtures for a complete trail, an absent reference and
a conflicting reference. Coordinate this focused event schema extension with
the M20 portability owner.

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
6. Race a grouping edit and a worker decision against milestone completion
   using separate database transactions. Assert no deadlock and a stable
   snapshot or an explicit conflict. Exercise omission counts and the encoded
   size limit, including the unchanged milestone state on failure.

The first slice is complete only when a reviewer can distinguish genuine
completion, reopen/recomplete history, accepted artifact evidence, and missing
prior provenance without any automatic workspace mutation.
