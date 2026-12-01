# Implementation acceptance catalogue

The original indicators identify 288 acceptance cases. The two original-source browsing screens are retired. Source migration and custom workflow prompts have additional acceptance cases in their ADRs. An entry in this catalogue defines scope and does not certify verification.


## Integration evidence

The following checks exercise connected flows across catalogue sections. Each row names the behavior covered by the check. The individual criteria below remain the reference for reviewing each screen.

| Indicators | Behavior exercised | Regression checks |
| --- | --- | --- |
| 1e, 2, 55a–b | The initial Hideout request omits editor choices. Opening Edit Week loads the choices, and failed refreshes preserve the previous snapshot. | `program-weekly.spec.ts`, `hideout-work-db.test.mjs` |
| 4–13 | Preserving the route back from a task, checkpoint evidence and history, hierarchy filtering, template application and recurrence recovery | `tasks-catalogue-regression.spec.ts`, `task-tree-archive.spec.ts`, `m13-templates.spec.ts`, `m13-recurrence-live.spec.ts` |
| 14–18, 55e | Scratch paging, conversion and Undo, share retries, navigation aliases, pinned destinations and scoped search | `scratch.spec.ts`, `program-navigation.spec.ts`, `unified-search.spec.ts` |
| 19–26 | Browse and filter saved items, route Discover suggestions, and inspect or reorder individual media occurrences | `library-browse-pages.spec.ts`, `m19-discover-browser.spec.ts`, `m24-gallery-occurrences.spec.ts` |
| 27c, 27e, 28c–e | Rejected options stay rejected. Undo restores the original tags and removes only new links. Derived tasks retain the exact selected passage and source identity. | `library-enrichment-review.spec.ts`, `workspace-library-api.spec.ts` |
| 30d, 31–35 | Follow-up completion with a linked interaction, canonical memory-date changes, collection membership changes, comparison of note-link candidates and resumption of deferred work | `m25-follow-up-dal.test.mjs`, `catalogue-31-33-db.test.mjs`, `m23-note-relations-dal.spec.ts` |
| 38–40 | Recruiting and editing companions, selecting and refreshing Workshop permissions, and identifying which requested grants changed concurrently | `crew.spec.ts`, `crew-api.spec.ts`, `live-workshop.spec.ts` |
| 41, 42, 57g | Versioned prompt inheritance, companion-specific history, immutable run scope, preflight and opt-in routing | `workflow-prompt-history-db.test.mjs`, `assignment-eligibility.test.mjs`, `assignment-outcome-opt-in-db.test.mjs` |
| 43–44 | Retaining queue filters, grouping revisions across page boundaries, source citations, changed passages and accepting a reviewed artifact | `runs-history.spec.ts`, `revision-review.spec.ts` |
| 45–51 | Previewing a review conversion, returning to the originating queue, reviewing source availability and showing a retained run's metadata | `movement-review.spec.ts`, `m17-movement-ui.spec.ts`, `run-detail-contract.spec.ts`, `m17-rollback-compat.spec.ts` |
| 52–54 | A changed pinned copy can be identified and refreshed. Fixture variants and reset work by keyboard. | `m11-offline-work.spec.ts`, `program-navigation.spec.ts` |
| 57a–f, 57h–j | Replaying workflow writes, collecting due digests, displaying device-only captures, recording successful restore drills and keeping presentation navigation masked | `product-workflows-57af-db.test.mjs`, `review-digest-schedule.spec.ts`, `verified-backup-receipt.test.mjs`, `product-workflows-57gj.spec.ts` |
| Native migration | Read the migrated attachment through native storage, compare its checksum, and apply the same plan again. | `native-source-migration.test.mjs` |

## Verification results

The production build and standard verification passed on the November 30 implementation. Playwright ran the complete desktop and emulated-phone inventory in isolated PostgreSQL databases. Desktop recorded 417 passes and 36 conditional skips. Phone recorded 369 passes and 84 conditional skips. All executed browser cases passed after rerunning the affected shard. The separate PostgreSQL worker suite passed all 47 cases. Live paid-provider calls were excluded.

The selected Movement Review export and restore round trip passed on Linux with PostgreSQL 17. Across that suite, accepted imports and the related export/read checks, 27 cases passed and two were conditionally skipped.

## Performance measurements

The same corrected benchmark driver exercised production builds of the baseline (`442ca84`) and implementation (`29f28d5`) on local PostgreSQL. Each build completed every page, search and capture workload at 1,000, 10,000 and 50,000 records. At every size it admitted eight of eight assignments, completed twelve of twelve idle-worker samples and drained the queue.

| 50,000-record dataset, p95 | Baseline | Implementation |
| --- | ---: | ---: |
| Hideout page request | 10.70 ms | 2.24 ms |
| Library page request | 12.08 ms | 7.10 ms |
| Capture | 14.07 ms | 9.14 ms |
| Assignment | 30.58 ms | 23.20 ms |

The 1,000-record Library p95 rose from 14.64 ms to 28.22 ms and assignment p95 rose from 26.81 ms to 44.83 ms. Both runs met the measured absolute budgets. The comparator rejected the original reports because each checkout fingerprints its own driver path. After setting only that field to the verified common driver hash, 24 of 36 comparisons met the 15% tolerance. The overall tolerance check failed. These local results do not establish a general speedup.

## 1. Hideout · This Week

- **1c** Add a jump menu by project when the weekly list extends beyond the screen.
- **1d** Show when an agent last made progress on its card so a quiet run is distinguishable from a stalled one.
- **1e** When live refresh fails, retain the cards and show their last successful update time.

## 2. Edit Week

- **2a** Show a change summary before saving, such as “3 added, 1 removed, 2 reordered.”
- **2b** Allow a selected item to move directly to a numbered position in a long week.
- **2c** Let users select several carryover items before adding them.
- **2d** Show which tasks are already covered by a selected quest when searching for work.
- **2e** After a version conflict, present the overlapping changes and let the user reapply their edits individually.

## 3. New task for this week

- **3a** Add “Create and open” for a weekly task that needs its prerequisites or attachments filled in immediately.
- **3b** Offer recently used parents for a run of related weekly tasks.
- **3c** Flag an exact title match already in this week and link to it before creation.
- **3d** In Create multiple mode, show the titles added in this session so the user can check their place.
- **3e** If the week rolls over while the form is open, retain the title and let the user choose the destination week.

## 4. Tasks tree

- **4a** Replace the long project dropdown with a searchable picker that groups projects by area.
- **4b** Allow “Expand to tasks” on one area or project so other branches stay compact.
- **4c** Highlight the text that matched a task search and show its full parent path.
- **4d** Give the No project branch a filing workflow that moves selected tasks to a chosen parent.
- **4e** Add arrow-key navigation between visible rows, with Left and Right to collapse and expand.

## 5. Create item · area, project, quest or task

- **5a** Combine Find a parent and the parent dropdown into one accessible autocomplete.
- **5b** Show the full parent path in matches so identical project and quest titles are distinguishable.
- **5c** Focus the title on opening when the creation type is already known.
- **5d** Keep a per-type draft when switching between Task, Quest, Project and Area.
- **5e** In Create multiple mode, let the user choose which fields repeat and preview those fields beside Save.

## 6. Area detail

- **6a** Group subtree work by immediate project so distant descendants have an identifiable owner.
- **6b** Add a “Direct children only” switch alongside the subtree view.
- **6c** Let project titles be filtered inside the area without navigating to Tasks.
- **6d** Show the oldest blocked task beside the area's activity summary and link to its prerequisite.
- **6e** Offer “Move an existing project here” from the empty state and preview its new path.

## 7. Project detail

- **7a** Put the next incomplete milestone and its next actionable task together near the goal.
- **7b** Offer “Ready to start” within the project's task list.
- **7c** Distinguish direct tasks from tasks already counted under a quest when displaying totals.
- **7d** Add a dated change list since the last checkpoint for returning to a paused project.
- **7e** Link directly to an individual milestone so someone returning from a task can recover its context.

## 8. Quest detail

- **8a** Show a single next ready member beside the overall progress count.
- **8b** Group blocked member tasks by shared prerequisite so clearing one dependency has a visible payoff.
- **8c** Preview the original and destination paths before moving a task between quests.
- **8d** Support moving several existing tasks into the quest with one reviewed selection.
- **8e** Offer “Open first unfinished task” and return to the same member after viewing it.

## 9. Task detail and editor

- **9a** Show the first unresolved prerequisite beside the task status, with a direct link.
- **9b** Add “What this unblocks” with the dependent tasks that become actionable after completion.
- **9c** Allow a task to be moved between parents with a before-and-after breadcrumb.
- **9d** Show a field-by-field comparison when another tab saves the task during editing.
- **9e** Return to the exact originating tree branch, weekly card or search result after saving.

## 10. Project pause, resume and checkpoint

- **10a** Prepopulate a checkpoint with the last completed task and next unfinished milestone.
- **10b** Allow linking the saved next action to a particular task or paragraph in a source note.
- **10c** Preview the resume card while writing the checkpoint.
- **10d** Show what changed since pausing when reopening a project.
- **10e** Keep earlier checkpoints browsable by date so the latest entry need not carry the full project history.

## 11. Milestone editor

- **11a** Preview the milestone's position among its neighbors before saving.
- **11b** Flag another milestone with the same title in this project.
- **11c** Show how many linked tasks would be affected by changing the milestone.
- **11d** Accept an insertion position, such as “after Prototype,” when creating one mid-project.
- **11e** After saving, focus the edited milestone and show its name in the confirmation.

## 12. Templates · browse, create and apply

- **12a** Filter templates by the kind of work they create and by title.
- **12b** Show a compact outline of a template's contents on its card.
- **12c** Let users start a template from a completed project with an explicit choice of fields to copy.
- **12d** In the apply preview, mark titles that already exist in the destination.
- **12e** After applying, offer a link to the first created task as well as the resulting project.

## 13. Recurrence

- **13a** Rename the “Back to quests” link to match its actual Tasks destination.
- **13b** Display the next three occurrences in a small calendar alongside the existing date preview.
- **13c** Show the browser's local equivalent when the routine uses a different time zone.
- **13d** Preview exactly which future occurrences an edit will move or skip.
- **13e** Offer “View overdue occurrences” across routines so missed decisions do not require opening each one.

## 14. Scratch

- **14a** Give an unmatched search a “Clear search” action and distinct copy from an empty inbox.
- **14b** Extend Undo to Task, Note and Review conversions when the resulting record is still untouched.
- **14c** Offer oldest-first triage so early captures remain discoverable.
- **14d** Support selecting several items for the same conversion, with a count and per-item result.
- **14e** Make Archive the visible label for the reversible delete action and keep all four actions on one line.

## 15. Quick capture

- **15a** Label the primary action “Save to Scratch” so the destination is visible at the point of commitment.
- **15b** Let the main text field use more of the fixed modal height while entering a long capture.
- **15c** Support Ctrl/Cmd+Enter to save and show the shortcut beside the action on desktop.
- **15d** In Create multiple mode, show the last saved title and a session count above the next blank field.
- **15e** For a pasted URL already captured, offer “Open existing” and “Save another” without discarding typed context.

## 16. Android share target

- **16a** Separate the shared title, URL and selected text in the preview so the user can spot omissions.
- **16b** Offer to strip recognized tracking parameters and show the resulting URL before saving.
- **16c** Show a duplicate match with the option to append the new context to the existing item.
- **16d** After a queued save, show when sync was last attempted and the next retry opportunity.
- **16e** Give a successful share a clear “Done” path back to the originating workflow alongside Open item.

## 17. More navigation

- **17a** Make Offline copies reachable from More on phones, where connectivity matters most.
- **17b** Group destinations by purpose, such as finding material, working with crew and reviewing outcomes.
- **17c** Differentiate “Imported records to review” from “Agent drafts to review” in the two count labels.
- **17d** Let the user pin one frequent secondary destination in More's first position.
- **17e** Expose destinations by common names in navigation search, such as “agents” for Crew and “inbox” for Scratch.

## 18. Global search

- **18a** Let a result expand to show the sentences around the existing highlighted match.
- **18b** Include the area/project path for same-name tasks and projects.
- **18c** Add “Search within this project” from a workspace detail header.
- **18d** Offer a keyboard shortcut to jump directly to the next result type during a long search.
- **18e** When one source fails, allow retrying just that result group while keeping the other results and selection.

## 19. Library · Browse

- **19a** Let users switch between compact rows and preview cards for large collections of saved material.
- **19b** Show the most recent use of an item, such as the task that references it.
- **19c** Offer a quick filter for items with no project, tag or collection.
- **19d** Let a user select cards and add them to a collection in one action.
- **19e** On return from a card, briefly mark the item they just viewed in the restored list.

## 20. Library · Notes

- **20a** Show a highlighted body excerpt for text matches.
- **20b** Offer subtype counts before a filter is applied.
- **20c** Add a filter for notes with unresolved links.
- **20d** Allow combining several tags with an explicit “all” or “any” setting.
- **20e** Offer a heading outline on expansion for long notes so a specific section can be opened directly.

## 21. Library · Review items

- **21a** Show the age of each item in the review queue.
- **21b** Identify which saved items already have an imported-record decision.
- **21c** Add a filter for reviews with an outstanding decision.
- **21d** Provide a “Start with oldest” entry that opens the correct review workspace.
- **21e** After a decision, offer the next item matching the original Library filters.

## 22. Library · Archived

- **22a** Show the archive date alongside each result.
- **22b** Filter by original type and archive month.
- **22c** Preview the item's former project or collection memberships before restoring.
- **22d** Offer bulk restore with an explicit selection and per-item results.
- **22e** Link the restore confirmation directly to the restored record, preserving the archive search for Back.

## 23. Library · Discover

- **23a** Let the user choose an area or project to guide the next suggestion.
- **23b** Explain the particular signal that surfaced each item, such as an unused source linked to this week's project.
- **23c** Offer “Already used this” separately from skipping an irrelevant suggestion.
- **23d** Allow “Show again next week” on material that is relevant but poorly timed.
- **23e** Keep a short session history so the user can retrieve an item after advancing.

## 24. Saved item and editor

- **24a** Offer a reading mode that prioritizes the saved body and original context on small screens.
- **24b** Add an in-page outline for long notes with headings.
- **24c** Summarize pending edits to title, body, tags and linked project before leaving a dirty editor.
- **24d** Show a field-level comparison when a version conflict occurs.
- **24e** Offer a stable link to a heading or paragraph for attaching precise evidence to a task.

## 25. Saved link preview

- **25a** When a refreshed title or description changes, let the reader compare it with the previously saved preview.
- **25b** Explain whether the original URL redirected and reveal its final destination.
- **25c** Distinguish a temporary fetch failure from an unsupported source and give the appropriate recovery action for each.
- **25d** Offer to copy the original URL directly from a failed preview for use in another browser.
- **25e** Let users collapse large previews by default on small screens and remember that choice locally.

## 26. Media gallery

- **26a** Add a thumbnail strip with a text label for entries unavailable as images.
- **26b** Offer “Move to position” for reordering across a long attachment list.
- **26c** Support jumping to an attachment by caption or filename.
- **26d** Show a visible zoom control for images and keep the caption available while zoomed.
- **26e** Link an unresolved attachment back to the exact source reference that needs repair.

## 27. Library tag and project suggestions

- **27a** Show current tags and proposed additions together, marking duplicates.
- **27b** Explain each proposed project link with a short excerpt from the saved item.
- **27c** Let users reject one suggestion with an optional reason that suppresses its immediate return.
- **27d** Preview the combined change before applying selected tags and links.
- **27e** After applying, offer Undo for that batch while the affected fields are still unchanged.

## 28. Link a Library item / create a task from a source

- **28a** Preview the matching passage inside the source picker before attaching it.
- **28b** Show which results are already linked to this destination and where.
- **28c** Offer recent sources within the same project before workspace-wide matches.
- **28d** Let the user choose the specific passage to include in the derived task description.
- **28e** Show an editable proposed task title separately from the canonical source title.

## 29. People directory and profile

- **29a** Search by alias and show which alias matched beside the person's preferred name.
- **29b** Provide a compact timeline that combines interactions, follow-ups and linked material by date.
- **29c** Show a side-by-side comparison when deciding whether two records refer to one person.
- **29d** Make private context selected for an agent visibly distinct from ordinary profile notes.
- **29e** Let a user return from a linked record to the same person and expanded profile section.

## 30. People · interactions and follow-ups

- **30a** Show counts on the overdue, today and upcoming selectors so a user can see which queue needs attention without opening all three.
- **30b** Offer a one-step reschedule for a single follow-up.
- **30c** Show the interaction excerpt that prompted a follow-up directly on its card.
- **30d** When marking a follow-up done, optionally record the resulting interaction in the same flow.
- **30e** Warn about a matching open follow-up before creating another for the same person and topic.

## 31. Memories

- **31a** Group memories by month with a separate group for entries without a usable date.
- **31b** Let users expand the matching passage of long memories before opening the original.
- **31c** Offer an inline date-repair flow that previews the change to the canonical note.
- **31d** Allow jumping between memories about the same person or project without re-entering filters.
- **31e** Add a year overview that links only to months with memories.

## 32. Collections index

- **32a** Add title search alongside status and sort.
- **32b** Distinguish rule-generated and manually curated collections on each row.
- **32c** Show review backlog beside the existing item count so the user can choose a session.
- **32d** Allow pinning frequently reviewed collections above the recent-activity sort.
- **32e** Support creating a collection from the current Library selection with a proposed name.

## 33. Collection detail and rule preview

- **33a** Add “Resume at first unreviewed” so a long session can span multiple visits.
- **33b** Show added, retained and removed members in separate groups in a generated-rule preview.
- **33c** Give each rule-selected member a short explanation of the matching criterion.
- **33d** Allow moving a manual member to a numbered position in one action.
- **33e** Summarize session decisions at the end and link to members that still need attention.

## 34. Unresolved note links

- **34a** Group repeated unresolved references by literal target so one naming issue is easy to spot.
- **34b** Filter by source folder and by whether candidate matches exist.
- **34c** Show the number of affected source notes beside each repeated target.
- **34d** Let a user defer a difficult reference until the next repair session.
- **34e** Expose a “Start with unambiguous candidates” ordering while keeping every confirmation explicit.

## 35. Note-link resolution detail

- **35a** Highlight the exact linked words in the source excerpt.
- **35b** Show a candidate's folder, heading and status together to distinguish same-title targets.
- **35c** Place source and candidate excerpts side by side on desktop and in a labeled stack on mobile.
- **35d** Let users compare two candidates before choosing one.
- **35e** After resolving, offer a next link from the same source note so its context remains familiar.

## 38. Crew roster

- **38a** Add a “Ready for live work” filter that combines enabled state and current connectivity.
- **38b** Put the current task title on the run link so the user can recognize the work at a glance.
- **38c** Show queued assignments beside each companion to reveal available capacity.
- **38d** Let users compare two companions' specialties against a selected task.
- **38e** Show enable/disable errors on the companion's card with a targeted retry action.

## 39. Crew profile

- **39a** In the profile's existing assignment picker, offer a shortlist of ready tasks that fit this companion and explain each match.
- **39b** Show two example task shapes drawn from the companion's configured specialties.
- **39c** Show when its availability was last confirmed and provide a local refresh.
- **39d** Let users filter the profile's history to accepted, revised or failed work.
- **39e** Link a recent accepted artifact as an example of the companion's output.

## 40. Workshop

- **40a** When a requested capability is ineffective, state which prerequisite is missing on that row.
- **40b** Filter the list to requested, effective or unavailable capabilities.
- **40c** For a permission change, show which operation it would enable before the user commits.
- **40d** After a version conflict, identify the changed grant row and keep the selected companion.
- **40e** On a connection failure, retry the roster in the open dialog and preserve the user's place.

## 41. Assignment prompts

- **41a** Keep a local recoverable draft keyed to the saved prompt version.
- **41b** Let users substitute a selected real task into the existing sample preview locally, without starting a run.
- **41c** Highlight template variables in the editor and move focus to the first invalid token.
- **41d** Show a line-by-line change preview before publishing an edited prompt.
- **41e** Keep a version history with restore and links to runs that used each version.

## 42. Assign task

- **42a** Show one short reason for Auto's recommended companion beside that choice.
- **42b** If the best match is unavailable, identify the next eligible companion and the relevant difference.
- **42c** Preview the exact selected source passages in an optional disclosure.
- **42d** When a prerequisite blocks Start, link directly to the task or setting that can resolve it.
- **42e** After Start, keep the originating task visible and give the new run an immediate link, including on a slow connection.

## 43. Runs · review queue and history

- **43a** Add a title or goal search across runs.
- **43b** Add a date range alongside the existing agent, status and harness filters.
- **43c** Show queue age for drafts awaiting review and elapsed time for completed runs.
- **43d** Group revisions with the original attempt so retries do not crowd unrelated work.
- **43e** Carry the exact lane, filters and page through the explicit return link on run detail.

## 44. Task run detail and artifact review

- **44a** Show changed passages inline when comparing a revised draft with the original.
- **44b** Let the reviewer attach a revision request to a selected passage.
- **44c** Show queued time separately from execution time so a slow start is diagnosable.
- **44d** Name the destination and resulting task status on the final approval control.
- **44e** After accepting, offer the next waiting draft in the same review queue.

## 45. Movement · Guide

- **45a** Offer starter questions tailored to the selected source types.
- **45b** Preview the exact excerpts the Guide can read before starting.
- **45c** Keep a selected source tray visible while the user searches for more evidence.
- **45d** When People access is selected, show the specific interaction fields that will be included.
- **45e** Let the user reopen a previous question with its sources as a fresh editable draft.

## 46. Movement · Briefing

- **46a** Show the date range and source freshness together before generating a briefing.
- **46b** Offer “What changed since my last briefing?” as an explicit scope.
- **46c** Let the user choose a brief or detailed output.
- **46d** List included and excluded sources together when a source cannot be read.
- **46e** Give each resulting action item a link back to the evidence that supports it.

## 47. Movement · Coordinator

- **47a** Summarize the proposed destination and number of changes at the top of the review.
- **47b** Group proposed tasks by destination project or quest before approval.
- **47c** Mark potential duplicates with links to compare the existing and proposed task.
- **47d** Show prerequisite changes as readable before-and-after task pairs.
- **47e** After apply, provide a link that opens Tasks filtered to the new work.

## 48. Imported-record review queue

- **48a** Add optional keyboard shortcuts for navigating and deferring items, with the keys shown in the interface.
- **48b** Preview how the resulting note, task or project will look before confirming conversion.
- **48c** Let users select several records for the same defer date and review the selection once.
- **48d** Show “up next” while the current decision is saving so advancing feels predictable.
- **48e** Carry the exact lane and queue position through visits to the original source.

## 49. Movement run detail

- **49a** Let a reader jump from a claim to the cited source excerpt and back.
- **49b** Distinguish the source snapshot used at execution from the current version.
- **49c** Highlight claims with missing or subsequently archived evidence.
- **49d** Offer a compact reading view that collapses request mechanics once the result is ready.
- **49e** Provide a follow-up question action that starts with the original evidence selection.

## 50. Library enrichment run detail

- **50a** Lead a completed run with the proposed tag and project changes.
- **50b** Separate previously existing metadata from newly suggested metadata.
- **50c** Show whether each suggestion is pending, applied, rejected or stale.
- **50d** Translate each failure stage into an actionable recovery step.
- **50e** Return the reviewer to the original Library item with the relevant suggestion expanded.

## 51. Retained run from a newer release

- **51a** Show the stored run type when it can be read safely.
- **51b** Display known creation time, status and originating item even when rich rendering is unavailable.
- **51c** Offer a copyable support reference for this particular run.
- **51d** Let the user open an allowlisted read-only metadata view for troubleshooting.
- **51e** Add “Check again” so the user can revisit the record after an application upgrade.

## 52. Offline copies

- **52a** Explain for each stale copy whether its age, a known source change or a failed refresh triggered the label.
- **52b** Offer “Refresh stale copies” with individual progress and retry results.
- **52c** Show local storage used by pinned copies before clearing them.
- **52d** Preview the titles affected by Clear and allow removing just the largest copies.
- **52e** Use “Task” consistently for individual pinned tasks across the heading, list and empty state.

## 53. Fixture gallery index · development tool

- **53a** Filter examples by product area and state such as loading, blocked or empty.
- **53b** List the production screen each example represents.
- **53c** Provide a direct link to an example's acceptance criterion.
- **53d** Flag which scenarios cover mobile, keyboard or offline behavior.
- **53e** Let reviewers copy a small ordered set of example links for a focused review.

## 54. Fixture scenario · development tool

- **54a** Add previous and next navigation within the current example group.
- **54b** Allow switching between populated, empty and failed variants of the same surface in place.
- **54c** Expose an optional checklist of the expected visible behaviors.
- **54d** Provide a compact keyboard-only walkthrough for interactive examples.
- **54e** After resetting the example, move focus to its starting control and announce the reset.

## 55. Performance

- **55a** Fetch the weekly candidate list on demand
- **55b** Separate agent refresh from the full Hideout read
- **55c** Pre-index the Tasks hierarchy
- **55d** Load archived Tasks when the archive is opened
- **55e** Page Scratch with a stable cursor
- **55f** Give People a compact relationship-target lookup
- **55g** Combine Runs lane counts
- **55h** Quiet background run-detail polling
- **55i** Compute area project counts in one pass
- **55j** Avoid fetching the whole weekly shortlist when it is unchanged

## 56. Stability and maintainability

- **56a** Preserve the difference between an empty section and a failed read
- **56b** Handle unknown run kinds and failed lookups separately
- **56c** Use bounded JSON reads on ordinary mutations
- **56d** Make task creates safe to reconcile after leaving the form
- **56e** Give crew mutations a per-agent pending guard
- **56f** Cancel reads when leaving a live run
- **56g** Keep failed maintenance jobs diagnosable
- **56h** Make rollover shutdown awaitable
- **56i** Separate display terminology from legacy data names
- **56j** Split the People workspace along user workflows

## 57. Product workflows

- **57a** Run a five-minute weekly closeout
- **57b** Offer a time-boxed work session
- **57c** Build a personal activity ledger
- **57d** Create optional project handoff packets
- **57e** Show the downstream impact of changing a source
- **57f** Offer a guided first real workflow
- **57g** Give agent assignments an outcome scorecard
- **57h** Add an optional local review digest
- **57i** Offer an owner-visible recovery center
- **57j** Support a private presentation mode
