# ADR 0005 — Factual project continuity

Accepted for M2-03.

A project keeps one checkpoint with the latest decision, next action, and save time. Saving uses the existing project version and records a checkpoint event in the same transaction. Keeping current recap text on the project means an update does not duplicate private notes in event history.

Resume shows the checkpoint and the five most recent project events after project creation. An explicit resume moves a paused project to Active. Quest selection uses the lane, then most recent quest update and stable ID. A blocked quest, quest awaiting review, or completed quest is ineligible.
