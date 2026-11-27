# ADR 0034 — Tasks and quest collections

Existing work rows are exposed as tasks. PostgreSQL retains the table name
`quests` and the original IDs used by sources, milestones, recurrence,
runs, and project continuity. Older task links redirect to `/tasks/[id]`.
The runtime still uses existing server-side run admission and review policy.

Quest collections live in `quest_groups`. A task may join one group through
an owner-scoped foreign key. The task and group keep independent project IDs.
A collection's progress is calculated from task status. Migration groups each
legacy parent tree under a collection named for its root and keeps old parent
IDs as historical links.

Prerequisites form one directed graph for the local owner. A transaction-level
advisory lock serializes cycle checks and mutations. Existing edge IDs and
request receipts survive the migration. The former project constraint becomes
optional audit metadata.

The Weekly list orders both task and quest IDs in one versioned week. Existing
memberships continue to point at their task IDs. Legacy weekly writers receive
a conflict if their replacement would lose group entries. The database backup
and restore path covers mixed weeks and cross-project links. Release rollback
after mixed writes requires a build that understands the new weekly schema.

Task capture uses a versioned IndexedDB capture store with a task-specific
server receipt. The original capture store remains readable for queued Library
work. A request digest binds a Task creation ID to its payload.

Hideout reads the week, quest members, and pending task-run summaries as one
read-only projection. It uses the existing versioned Task and Run commands for
completion and review, including the same approval and revision controls as
the run page. The dashboard needs no separate completion or acknowledgement state.
