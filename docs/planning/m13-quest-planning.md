# M13 — Quest planning, routines, and portfolio

## Outcome

The owner can turn a goal into manageable quests, understand what is blocked, reuse a proven sequence when useful, and see competing work across projects. Manual work remains first-class and agent-reviewed quests retain their review lifecycle.

## Current baseline

Quests support persistent details, project links, status transitions, board and list views, and run assignment. Projects own milestones and archive/restore. Archiving a project hides its quests. See [workspace quests](../../components/workspace-quests.tsx), [quest routes](../../app/quests), and [workspace data access](../../lib/db/workspace.ts).

## Work packages

1. **M13-01, breakdown and dependencies.** Add optional parent quest and milestone links within a project and directed prerequisite links. Preserve the existing manual blocker reason. The first PR adds prerequisite links with cycle rejection, idempotent writes and board/list fixtures. Follow with parent and milestone grouping and integrate prerequisites into the existing next-action selection. Completing a prerequisite makes an otherwise eligible quest actionable. Its own status and any active run remain under the existing lifecycle.
2. **M13-02, templates and optional recurrence.** Add user-owned project and quest templates with a preview before creation. Recurrence creates a new instance with a source-template link. Skipping or rescheduling records an event and leaves prior instances intact. An active run must be cancelled or reviewed before its instance is rescheduled. Depend on M13-01 only where dependencies appear in the template.
3. **M13-03, portfolio planning.** Add priority and optional target window to projects and quests, then provide a cross-project planning view with safe batch status and priority edits. Every batch reports partial conflicts and preserves per-record history. Depend on M13-01 and M12-01.
4. **M13-04, review and accessibility.** Test breakdown, dependency blocking, template creation, recurrence skip, active-run protection, and portfolio batch conflict at mobile and desktop widths. Depend on all prior slices.

## Interfaces and acceptance

Dependency and recurrence APIs must expose stable IDs, versions, source-template links, and event history. Next-action computation must be deterministic from current state. Acceptance includes cycle rejection, an unblocked child becoming actionable after its prerequisite completes, a skipped recurrence preserving its source, a run-protected reschedule, and a batch edit that reports one stale record without applying it. The exit condition is three independently testable slices with no automatic quest completion from planning actions.

## Dependencies

M13-01 is the first reviewable task. M12 supplies project context and M20 later verifies export of relationships. M15 and M16 cover the planning UX. M17 can propose a breakdown only after M13-01 is stable.
