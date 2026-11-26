# ADR 0005 — Factual project continuity

Accepted for M2-03.

A project keeps one checkpoint with the latest decision, next action, and save time. Saving uses the existing project version and records a checkpoint event in the same transaction. Keeping current recap text on the project means an update does not duplicate private notes in event history.

Resume shows the checkpoint and the five most recent project events after project creation. An explicit resume moves a paused project to Active. Project and Hideout reads share one SQL next-quest selector: a project-scoped read may see work in idea, exploring, active, paused, or done projects (but never archived), while the global Hideout read sees standalone work and work in idea, exploring, or active projects only.

The selector ranks `in_progress` before `ready`, then uses the most recent quest update and stable ID as deterministic tie-breakers. It excludes a quest with a non-blank blocker, any open run (queued, running, awaiting approval, or completed pending review), and a quest whose latest run is blocked. The project view returns the selected `nextQuestId` alongside the quests it rendered, so Resume cannot recompute a different candidate. Project detail reads use one repeatable-read, read-only transaction for the project, quests, activity, and selector, keeping the checkpoint and next quest from different database snapshots.
