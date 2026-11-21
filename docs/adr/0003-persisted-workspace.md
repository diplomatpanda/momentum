# ADR 0003 — Persisted projects, milestones, and quests

Accepted for M2-01.

Projects, quests, milestones, and project events share the existing PostgreSQL database. A quest can have one project or stand alone. A blocker is separate from the quest's manual lane, so clearing a blocker preserves its position on the board.

Project archive keeps its previous state and its child records. Default views hide archived projects and their quests. Direct links remain readable. Mutations lock the parent project to enforce the archive boundary, including while moving a quest or appending a milestone.

Request IDs identify create operations, and versions detect stale edits. Project events are recorded in the same transaction as the changes they describe. These events can support a factual recap without reconstructing activity from current values or generating it from fixture data.
