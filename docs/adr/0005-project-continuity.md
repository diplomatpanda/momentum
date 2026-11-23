# ADR 0005 — Factual project continuity

Accepted for M2-03.

A project keeps one checkpoint with the latest decision, next action, and save time. Saving uses the existing project version and records a checkpoint event in the same transaction. Keeping current recap text on the project means an update does not duplicate private notes in event history.

Resume shows the checkpoint and the five most recent project events after project creation. An explicit resume moves a paused project to Active. Quest selection uses the lane, then most recent quest update and stable ID. A blocked quest, quest awaiting review, or completed quest is ineligible.

M12 uses one server-derived overview for the project page and the existing project GET route. It adds milestone totals, canonical Library references, and the next eligible quest. A quest with an unresolved run or a latest run that is blocked is ineligible. An archived project keeps its recorded context and has no recommended quest. Unavailable Library links have a distinct state from an empty list.

The checkpoint editor uses the current project returned by a version conflict. It keeps the draft visible and saves it against the displayed version only after the owner retries. The existing versioned write and project-event transaction remain the persistence boundary. The selected read-only offline snapshot keeps its existing format.
