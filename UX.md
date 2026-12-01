# UX — Responsive interaction specification

Use `assets/prototype.html` and screenshots as **visual and interaction references**, not production code. Preserve the midnight / plum / lamplight palette, generous rounded controls, gentle accent color, and playful character avatars. Avoid promotional explanatory text.

## Global chrome

Momentum opens on Hideout. The phone and tablet bottom bar offers Hideout, Tasks, Scratch, Library, Capture, and More. The desktop sidebar also links to Tasks. More opens Review, Crew, and Settings. Workshop controls are available from companion profiles, and Sync is available in Settings on phones and desktop. The compact header shows the current screen. Keep interactive targets at least 44 × 44 CSS pixels where feasible, with visible focus and non-color status cues.

`Esc` closes dialogs. Capture is accessible from every screen and requires text or a URL. Context is optional. Successful capture saves immediately and provides unobtrusive feedback with an undo path.

## App-wide design rules

Quick Capture saves Scratch items. Show text or a URL and optional context.
Keep Cancel and Save reachable in that order while typing. Cancel, Escape, and Back preserve
the unfinished draft.

Repeatable creation dialogs offer an unchecked **Create multiple** control.
After a successful save or a durable offline capture, clear the entry fields,
keep the type and parent, announce the result, and focus the first writing
field. Closing the dialog ends the batch.

1. Start with the task. Put the content or control people came for first.
2. Give each screen a clear focus. Show one record at a time for a sequential decision and use status badges for meaningful states.
3. Bring context to the point of use. Show useful saved excerpts and keep setup and tools in clearly labeled disclosures.
4. Use short labels that name the action or outcome. Preview consequential changes before confirmation.
5. Keep frequent controls within reach. Give long decision workflows a sticky action area with visible focus and touch targets.
6. Show progress once. Keep navigation separate from decisions and make the ends of a sequence clear.
7. Match feedback to the outcome. Use a brief checkmark with a screen reader announcement for routine success. Keep errors, pending states and approvals readable where the user can act.
8. Keep recovery and follow-up available. Undo, retry, and links to created records should outlast a toast.
9. Design for the narrowest viewport. Allow wrapping where needed and keep content and focus clear of sticky controls and app navigation.

## Hideout

Workshop permissions are managed from companion profiles, without a global Hideout shortcut.

1. Show the week in saved order. The **+** opens a form for a task title and optional notes. Saving adds the new task to This Week immediately. Unfinished work carries into the next week automatically.
2. A Task card offers a completion checkmark and an action to delegate to Crew. Expanded Weekly entries can be removed from the week. A quest expands into its member tasks and shows their completion count.
3. Agent progress appears below its task and updates in place. Off-week activity has a separate section. Expand a card to see the run, proposal, or draft.
4. Completed work goes into a collapsed section. An empty week offers the same task creation control. Refreshes retain open cards and move focus to the week heading when a focused card leaves.

## Tasks

- Tasks shows a list of collapsible areas, projects, quests, and task details. Areas start expanded. The bottom action rail holds **+**, **Expand all**, and **Hide empty parents**. The **+** opens one form for areas, projects, quests, and tasks. Projects can belong to an area or parent project, quests to a project, and tasks to a project or quest. Area and project titles open their detail pages and their type icons expand the branch. Area rows offer project creation. Project rows offer subproject, quest, and task creation. Quest rows offer task creation. Task rows offer a calendar toggle for This Week and reversible **Archive**. Nested parent rows pin against the bottom of the active sticky stack.

- The project filter shows matching project names and paths while typing and narrows the tree at the same time. Select a suggestion to see that branch. Clearing the filter restores the list's collapse state.
- **Hide empty parents** is on by default and removes any parent branch with no unarchived task descendants. The browser remembers an explicit override. Search reveals matching branches without changing saved expansion. A new empty parent remains reachable from its creation confirmation.
- Task details show notes, estimate, links, prerequisites, runs, and approval state. The quest detail shows member tasks and progress. A task may have its own project or no project independently of its quest.
- Agent delegation uses the companion's effective permissions. Run details record the runner and approved scope.
- Resume must derive its recap from real project activity; if no evidence exists, say "No previous session yet".

## Scratch

- List active Scratch captures newest first with their titles and optional context. Titles open the existing Library records.
- Show Task, Note, Review, and Archive in one row on every item. A task conversion archives the capture, copies its text and context to a new task, and offers a link and Undo. Note and Review conversions offer their own destination links. Failures leave the Scratch entry available.
- **Delete** moves the capture to Archived and offers a link to restore it from its Library record.

## Crew

- Distinct original character images, readable names and statuses. Status: Available, Queued, Working, Needs review, Blocked, Paused, Failed, Completed.
- Recruitment enables a profile; it never implicitly provisions external provider access.
- Character detail: role, purpose, active quest, prior runs, loadout, whether agent is connected and available.
- Set the default harness on the companion's Crew profile. New assignments show Companion and Goal once the target is known. Goal starts with the task title. Auto is the default from tasks and Hideout. A Crew profile preselects its companion. Start validates and queues the assignment. Revision and retry show the effective harness and scope before confirmation.

## Workshop

- Recruited agent list → select agent → see gear paired with literal capability (web research, read Library, code workspace, draft writing, browser, external actions).
- Toggles update **stored requested permissions**; the backend separately enforces which capabilities the selected connector can actually provide.
- Always display "Requires approval" beside external writes/destructive operations. Tool grant cannot override owner approval.
- Unavailable capabilities shown disabled with a human explanation; never fake availability.

## Library

- Tabs include Discover, Browse, Notes, Review and Archived.
- Rich but compact cards with type, original link, user notes, optional preview.
- Search + filters by tag/type/status, note edits with autosave, and project link picker.
- Archive and Restore are reversible; deletion asks for confirmation and is not present in the basic review queue.
- Discover shows one item, a relevance reason, and Keep / Explore / Make task / Skip / Archive.
- Library shows the saved source passage and linked tasks. The repair queue groups unresolved links by their literal target.
- Returning to a saved-item list restores its visible card within that view.
  Returning to a Library search restores its query, filters and last result.

## Run review

Show the draft and its sources before the execution details. Keep the
review decision reachable while reading. After a decision, show the saved
outcome in the review and history lists. If a reply is interrupted, check
the saved run before offering another decision.

## Movement Review

Send a Scratch or Library item to the Review inbox.
Review opens directly on a single row of status filters for pending, deferred
and archived items. Kept items remain available in Library. The queue shows
one item at a time.
Previous and Next stop at the ends of the queue. Moving to another item
brings its heading into view and announces its position. Both controls
have at least a 44 × 44 CSS pixel hit area.

Defer an item or review what will be created as a note, task or project.
Archive offers Undo and a deadline for restoring the item. A saved text excerpt
appears inline when available and loads automatically from a linked public
HTTPS page when the item opens. The status sits above a smaller title. Actions
and Previous / Next occupy two sticky bottom rails, above mobile navigation.
The action rail stays on one line at 320px; conversion buttons are labeled
Note, Task and Project. Queue position shows “1 of N” without a redundant
waiting count. Successful review actions use a compact check mark instead of
an explanatory banner. The check mark appears in a short-lived toast, while
archive Undo remains available in the action rail.

## Responsive states

- Desktop ≥1100px: full sidebar, a single Hideout list, and a multi-lane task board.
- Medium 700–1099px: bottom nav, with task boards that may stack.
- Small <700px: bottom nav and one-column content. All five bottom navigation items share equal widths. A drawer may use a full-height or bottom-sheet detail view.
- 320px viewport: content fits the document client width, including with a classic scrollbar. Keep focus and the last control clear of fixed navigation.

## Non-happy states

- Empty project / no tasks; empty Library; no search matches; missing link preview.
- Agent connector unconfigured; insufficient permissions; approval required; offline; provider rate limiting; run cancelled; run failed; result rejected; stale content; duplicate link captured.
- No fake positive states: queued is not running, completed is not accepted, demo data is not real data.

## Accessibility

Use semantic button elements, keyboard navigation, visible focus, proper dialog focus management, color contrast appropriate for dark mode, screen-reader agent status labels, reduced-motion support, descriptive error strings. RPG language must not obscure the literal action.
