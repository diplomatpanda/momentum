# M12 — Project planning and continuity

## Outcome

When returning to a project after a gap, the owner can see its purpose, the latest factual checkpoint, important recent changes, linked sources, and one actionable quest. The view works for new, active, paused, resumed, and archived projects without inventing history.

## Current baseline

Projects, milestones, checkpoints, events, quests, archive state, and optimistic versions already persist through the workspace APIs. `ProjectResume` renders checkpoint fields and recent events. See [project resume](../../components/project-resume.tsx), [workspace persistence](../../lib/db/workspace.ts), and the project routes under [app/quests](../../app/quests).

## Work packages

1. **M12-01, project overview contract.** Define a read model that combines project goal, state, progress, checkpoint, recent events, linked Library references, milestones, and the next unblocked quest. Keep the existing version fields and return explicit empty states. The first PR adds the read model and route tests without changing writes.
2. **M12-02, continuity actions.** Bring the existing Resume and Save checkpoint actions and project-state controls into the overview. On a stale checkpoint edit, keep the owner's draft visible alongside the latest version. Resume records a project event and uses the saved decision and next action. Depend on M12-01.
3. **M12-03, source and milestone context.** Make linked sources and milestone status available from the overview, with canonical links back to Library and quest details. Depend on M12-01.
4. **M12-04, responsive review.** Exercise the overview from Hideout and Quests at 393px and desktop widths, including no checkpoint, archived, and conflict states. Depend on M12-02 and M12-03.

## Interfaces and acceptance

The read model should be server-derived from existing project, milestone, event, quest, and workspace-link records. New writes must use the current project version and idempotent request conventions. Acceptance covers a paused project resumed after a simulated week, a project with no history, an archived project, a stale checkpoint edit, and a project whose next quest is blocked. The exit condition is one factual project overview with no duplicate records and a passing keyboard and responsive review.

## Dependencies

M12-01 is the first reviewable task. M12-02 and M12-03 can proceed after it. M13 consumes the next-unblocked quest shape. M15 and M16 review the resulting flow. M17 may use this read model as assistant context.
