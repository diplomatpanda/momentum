# UX — Responsive interaction specification

Use `assets/prototype.html` and screenshots as **visual and interaction references**, not production code. Preserve the midnight / plum / lamplight palette, generous rounded controls, gentle accent color, and playful character avatars. Avoid promotional explanatory text.

## Global chrome

Desktop: sidebar with Hideout, Quests, Crew, Library; top search, quick capture. Tablet/mobile: bottom navigation; allow full feature access. Keep interactive targets at least 44 × 44 CSS pixels where feasible, with visible focus and non-color status cues.

`Ctrl/Cmd+K` → universal search; `Esc` closes dialogs; capture accessible from every screen. The only required capture field is text/URL; optional context and destination are collapsed. No required title or category. Successful capture saves immediately and provides unobtrusive feedback with an undo path for reversible actions.

## App-wide design rules

Quick capture keeps the primary Save control within the visible sheet while
typing. Details contains the optional capture type and context. Back closes
the sheet to its opener. Opening Capture again restores the unfinished draft
and selection, including after a browser restart on the same device.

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

1. Short heading and no marketing introduction.
2. Four **normal navigation buttons**, not an image or painted scenery:
   - Quests — Projects & tasks
   - Crew — Recruit & assign
   - Library — Notes & saved links
   - Workshop — Tools & permissions
3. Collapsed **Quick actions** beneath the camp buttons includes **Start reviewing**.
4. Primary "Next quest" card with Resume.
5. "At camp": at most three outstanding items, ordered: approval needed, blocked runs, available task.
6. Compact crew activity; one current milestone trail; optional collapsed Library suggestion.
7. Empty state shows one capture affordance plus one create-project action. No task pressure.

## Quests / Projects

- Quests opens on Board, with its project filter and Board/List controls above the tasks. Weekly, Projects and Portfolio have their own addressable views. Open Planning tools for Templates and Recurrence.

- Project switcher, status (Idea, Exploring, Active, Paused, Done, Archived), milestone trail, Resume button.
- Task board: Ready, In progress, Review, Done; list view toggle. Keyboard and touch navigation supported; drag/drop is not necessary for first release.
- Quest details: name, notes, estimate, links, dependencies, current owner/agent, approval state, activity, outputs.
- Agent delegation always displays **actual** capabilities and the execution scope before start.
- Resume must derive its recap from real project activity; if no evidence exists, say "No previous session yet".

## Crew

- Distinct original character images, readable names and statuses. Status: Available, Queued, Working, Needs review, Blocked, Paused, Failed, Completed.
- Recruitment enables a profile; it never implicitly provisions external provider access.
- Character detail: role, purpose, active quest, prior runs, loadout, whether agent is connected and available.
- Assign button from both quest detail and crew page.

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
- Discover shows one item, a relevance reason, and Keep / Explore / Make quest / Skip / Archive.
- Obsidian originals keeps the submitted search, family, and page when you open an original and return to the list.
- Returning to a saved-item list restores its visible card within that view.
  Returning to a Library search restores its query, filters and last result.

## Run review

Show the draft and its sources before the execution details. Keep the
review decision reachable while reading. After a decision, show the saved
outcome in the review and history lists. If a reply is interrupted, check
the saved run before offering another decision.

## Movement Review

Capture a Review item or send an existing Library item to the Review inbox.
Review opens directly on a single row of status filters for pending, deferred
and archived items. Kept items remain available in Library. The queue shows
one item at a time.
Previous and Next stop at the ends of the queue. Moving to another item
brings its heading into view and announces its position. Both controls
have at least a 44 × 44 CSS pixel hit area.

Defer an item or review what will be created as a note, task or project.
Delete offers Undo and a deadline for restoring the item. A saved text excerpt
appears inline when available and loads automatically from a linked public
HTTPS page when the item opens. The status sits above a smaller title. Actions
and Previous / Next occupy two sticky bottom rails, above mobile navigation.
The action rail stays on one line at 320px; conversion buttons are labeled
Note, Task and Project. Queue position shows “1 of N” without a redundant
waiting count. Successful review actions use a compact check mark instead of
an explanatory banner. The check mark appears in a short-lived toast, while
archive Undo remains available in the action rail.

## Responsive states

- Desktop ≥1100px: full sidebar, four camp buttons in a row, two-column Home, multi-lane project board.
- Medium 700–1099px: bottom nav or collapsible sidebar, camp buttons 2×2, boards may stack.
- Small <700px: bottom nav, camp buttons 2×2, one-column content; drawer becomes a full-height or bottom-sheet detail view.
- 320px viewport: content fits the document client width, including with a classic scrollbar. Keep focus and the last control clear of fixed navigation.

## Non-happy states

- Empty project / no tasks; empty Library; no search matches; missing link preview.
- Agent connector unconfigured; insufficient permissions; approval required; offline; provider rate limiting; run cancelled; run failed; result rejected; stale content; duplicate link captured.
- No fake positive states: queued is not running, completed is not accepted, demo data is not real data.

## Accessibility

Use semantic button elements, keyboard navigation, visible focus, proper dialog focus management, color contrast appropriate for dark mode, screen-reader agent status labels, reduced-motion support, descriptive error strings. RPG language must not obscure the literal action.
