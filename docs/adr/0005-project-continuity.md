# ADR 0005 — Factual project continuity

Accepted for M2-03.

A project keeps one checkpoint with the latest decision, next action, and save time. Saving uses the existing project version and records a checkpoint event in the same transaction. Keeping current recap text on the project means an update does not duplicate private notes in event history.

Resume shows the checkpoint and the five most recent project events after project creation. An explicit resume moves a paused project to Active. Project and Hideout reads share one SQL next-quest selector. A project-scoped read may resume work in any non-archived project, including paused and done projects. The global Hideout read is limited to standalone work and projects in idea, exploring, or active state. The selector ranks `in_progress` before `ready`, then uses the most recent quest update and stable ID as deterministic tie-breakers. A non-blank blocker, unresolved prerequisite, open run (queued, running, awaiting approval, completed pending review, or cleanup pending), or latest blocked run makes a quest ineligible.

M12 uses one server-derived overview for the project page and the existing project GET route. It adds milestone totals, canonical Library references, and the next eligible quest. The project overview selects its candidate inside the same repeatable-read, read-only transaction as the project, quests, milestones, and activity. The checkpoint and next quest reflect the same database snapshot. An archived project keeps its recorded context and has no recommended quest. Unavailable Library links have a distinct state from an empty list.

The checkpoint editor uses the current project returned by a version conflict. It keeps the draft visible and saves it against the displayed version only after the owner retries. The existing versioned write and project-event transaction remain the persistence boundary. The selected read-only offline snapshot keeps its existing format.

The online project overview also exposes up to five project events whose
timestamps follow the saved checkpoint. This is a read-only derived view and
does not change the offline snapshot contract. Pausing a project stops it from
being selected as global next work, but queued or running work may continue.
Active work is surfaced in the paused project's Resume panel and Hideout local
briefing so the owner can monitor it without resuming the project.

Pausing is an explicit dialog. The owner may choose a nullable intended quest,
which is stored on the project and shown before the derived queue suggestion.
The quest must belong to the project and is cleared automatically if deleted.
The owner-selected project bundle carries the quest reference when the selected
project contains that quest. Restore fills it after inserting both records.
The generic selected recovery profiles and project selections that lack the
referenced quest refuse publication if they cannot preserve the reference. Offline snapshots carry the nullable value as an optional field,
keeping older stored snapshots valid.
