# ADR 0051: Recurring Tasks as an independent domain

- Status: Accepted
- Date: 2026-12-08

## Context

The existing Recurrence planner materializes quest-template routines as
ordinary Tasks. The product needs recurring work to own its schedule, current
due state, completion, and history without polluting the Task or Quest domain.
Project-template sequences still use the existing preview-and-materialize flow.

## Decision

Add recurring_tasks and recurring_task_occurrences with separate APIs and UI.
A recurring task may link to a project and quest, but remains its own record.
Opening Home or the Recurring Tasks page reconciles its civil schedule. The
service creates at most one due occurrence per series and collapses missed
dates. Completion closes that occurrence and stores the completion civil date,
so the next trigger must be scheduled after that date. No background scheduler
or generated normal Task is used.

Migrate legacy quest-mode Task routines into the new table, retaining the
source recurrence ID and leaving old recurrence occurrences, events, and
generated Quest rows intact. Paused and archived routines migrate archived.
Keep project-mode sequences in the legacy Recurrence planner. Include due
completion in offline sync and M20 portable recovery.

## Consequences

The Recurring Tasks page and Home disclosure reconcile on access and need a
client date-boundary refresh while open. Old task-routine setup moves to the
new page; the legacy planner remains for project sequences. Recovery formats
must preserve recurring task and occurrence records while older bundles
without them remain valid.
