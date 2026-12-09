# PRODUCT — Momentum

## One-sentence product

A private, single-user home for everything worth saving, doing, or delegating—styled like a calm cozy RPG without making productivity into a chore.

## Core user needs

- Capture thoughts, tasks, web links, GitHub repositories, videos, product comparisons, and research with almost no friction.
- Come back to an old project after weeks and immediately see the last decision, what changed, and one useful next action.
- Keep saved material searchable and rediscoverable without inbox-zero pressure.
- Optionally track a few habits without turning daily life into a streak or quota system.
- Organize flexible projects and tasks, including paused / someday work.
- Assign actual tasks to named agents, supply scoped tools, monitor runs from desktop or phone, and approve their results.
- Favor short work bursts, low-noise notifications, and visual progress.

## Hard constraints from the design process

1. Single-user first. Do not create teams, permissions matrices, invitations, or billing.
2. Strong default progressive disclosure: one capture affordance; deeper options revealed on demand.
3. Hideout is a weekly to-do list with checkable tasks, expandable quests, and inline task-agent reviews. Add and remove weekly work through individual task and review controls.
4. Use standard desktop and bottom navigation with Hideout, Tasks, Recurring, Scratch, Library, and Settings. Place an icon-only Capture (+) control in the far-right header group beside Assistant at every width; keep the mobile navigation to its six destinations. Use Settings for Sync and the task delegation prompt, and keep the camp free of map UI.
5. Keep cozy dark colors and character agents (Scout, Patch, Muse; Sage/Pip as later optional templates).
6. Never force check-ins, streaks, daily quotas, or spendable currency. Starlight is cosmetic and awarded only for genuine milestones or completed tasks.
7. Preserve original user text and source URLs. AI suggestions never silently overwrite user-authored content.
8. Treat gear as a transparent label for actual capabilities/permissions, not fictional power or a security bypass.
9. Important changes, external writes, destructive operations and purchases require explicit approval.
10. Library entries can be linked to multiple projects/quests without duplication.

## Vocabulary mapping

| Visible label | Data / functional name |
| --- | --- |
| Hideout | Home |
| Task board | Individual work across projects |
| Task | An individual action, with an optional project and quest |
| Habit | An independent routine with its own scheduled days and dated check-ins |
| Quest | A collection of tasks, with an optional project |
| Crew / companion | Agent configuration |
| Recruit | Enable an agent profile |
| Workshop | Capability management |
| Gear / loadout | Tool grants / permissions |
| Shelf / Library | Saved items and notes |
| Trail | Milestones |
| Starlight | Cosmetic progress event |

Keep plain-language subtitles available where needed; users must always understand what an action does.

## Golden paths

**Capture → use**: open Quick Capture, enter text or a URL, and save it to Scratch. From Scratch, make a linked task, keep the item as a note, or send it to Review. A task conversion keeps the original capture in Archived and offers Undo.

**Pause → resume**: open project → choose Resume → see last decision / important changes / next task → continue exact task with context. If no history exists, show a clear starter prompt rather than fictional recap.

**Delegate → approve**: open ready task → choose recruited agent → see purpose, available gear and explicit scope → Assign & start → see queued/running/blocked status and activity → review deliverable → Accept, Request changes, or cancel. Only accepting marks the task done.

**Discover → act**: one saved item at a time → show why suggested → Explore, Skip, Archive, Keep, Make task. No mandated clearing of the queue.

## Exclusions for the initial useful release

- No shared household workspace or multi-tenant features.
- No full visual game world or complex collectibles.
- No automatic browser shopping, purchasing, or publishing.
- No notification flood and no stale "daily" suggestions.
- No web-content rehosting or aggressive scraping in MVP; preserve URLs, user notes, and permitted metadata first. Source snapshots can be added as an opt-in feature with rights-aware boundaries.

## Recurring tasks

Recurring tasks are a separate work domain, alongside Tasks, Habits, and Notes.
A recurring task has its own title, schedule, optional project and quest links,
and lifecycle state. Its current due occurrence is displayed only in the
Recurring Tasks disclosure on Hideout and the dedicated Recurring Tasks page.
Completing an occurrence returns the series to waiting and excludes all earlier
dates through the completion day, so one overdue item cannot immediately
reappear. It does not create or complete a normal Task.

Schedules reconcile on Home and Recurring Tasks page open and at the local
date boundary while the app remains open. There is no scheduler service.
Project-template sequences remain in the legacy Recurrence planner. Existing
quest-mode Task routines migrate, and their historical occurrence/event records
remain linked to the migrated series.
