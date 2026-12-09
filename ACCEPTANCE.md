# ACCEPTANCE — Executable product behaviors

Each shipped milestone needs repeatable automated tests and a short human walkthrough.

## Critical user journeys

- **A01 — One-step capture.** Press Capture from any page, enter "idea for a recipe app", and save. Confirm the exact raw text appears in Scratch and Library after reload.
- **A02 — Cross-device persistence:** Capture a URL on phone; open the workspace on desktop over the private LAN; find it with universal search; opening item preserves original URL and comment.
- **A03 — Idempotent linking:** Convert saved item into a quest; Library still contains one canonical item linked to exactly one new quest; repeated click doesn't create accidental duplicates.
- **Scratch conversion.** Convert separate Scratch items to Task, Note, and Review. Verify each leaves Scratch only after saving and links to the destination. Verify Task copies the capture text, archives the linked original, and offers Undo. Repeat a stale conversion and verify it creates nothing.
- **A04 — Archive/restore:** Archive item; it leaves active browse, remains in Archived, can be restored with same links and notes.
- **A05 — Manual task:** Create a quest, move its status, complete it without an AI agent.
- **A06 — Resume factuality:** Pause project, add last decision and next action, return after reload; recap uses stored activity. Unknown facts remain absent, not hallucinated.
- **A07 — Recruitment:** Recruit Sage, refresh, and see Sage still enabled. No false claim that a provider is connected.
- **A08 — Workshop enforcement:** Remove Field Glass from Scout; any worker tool request for web research is denied, even if client attempts manual API request.
- **A09 — Mock execution:** Assign quest, queued state appears, worker starts, emits real stored events, and finishes with a reviewable mock artifact labeled simulated.
- **A10 — Approval:** Completed run does not mark quest Done; only Accept does. Request changes creates a new attempt while preserving previous artifact.
- **A11 — Recovery:** Worker crash + restart resumes safely or fails transparently, without double side effects or double starlight.
- **A12 — Real agent:** When an adapter is configured, run produces a real result and records model/connector, relevant inputs and permissions. Disconnected or unavailable adapter never claims execution.
- **A12a — Harness compatibility:** The same recruited companion can use different compatible adapters on separate quests while retaining one identity and history.
- **A12b — Real execution boundary:** A configured OpenCode run records genuine adapter events, model/version/session metadata, selected sources, and a durable artifact. Tools and unselected context are denied.
- **A12c — Harness failure:** Disconnect, timeout, worker crash, duplicate delivery, and confirmed cancellation remain truthful and never create duplicate artifacts or hidden side effects. Retry creates a new attempt.
- **A12d — Hosted inference:** Selecting OpenCode Go discloses the external data transfer. The internal runner can reach only the constrained inference gateway. A synthetic fixture proves session forwarding and denial of tools, non-text inputs, and other models without subscription usage.
- **A12e — Library suggestions:** A confirmed request includes only the previewed item and eligible project names. The worker uses the existing scoped runner and preserves the original capture. The owner can apply selected valid tags and links, dismiss the draft, or retry after a failure.
- **A12f — Previews and Discover:** An approved URL produces a bounded, escaped text preview. Denied URLs and failed refreshes have a clear status. Discover shows one active item and a factual reason. Keep, Skip, Archive, and Make quest each take effect once.
- **A12g — Android capture:** The installed Android Chrome share target opens a draft. Offline submission survives reload, syncs once across retries, and offers Undo after the desktop Library can see the saved item.
- **A12h — Workstation execution:** Only a fresh enrolled runner offering the pinned model can receive a currently authorized attempt. Cancellation, lease loss, and duplicate delivery preserve one canonical outcome. Disabled adapters explain their availability.
- **A12i — Run review:** Open a pending quest or Library review from its companion and inspect the run's preserved artifacts. The next-waiting-draft shortcut opens the next review directly without exposing a Runs history index.
- **A12j — Queue capacity:** Eight waiting runs fit alongside the active run. A new assignment receives a clear busy response at capacity. Replays and cancellation still work.
- **Generalist delegation** uses a single editable task prompt. Review the hosted model, current prompt, automatically attached task and parent context, and up to five linked Library excerpts. A change after preview requires a fresh review. The queued scope remains intact after Start and a changed Generalist definition blocks dispatch.
- **A12k — Offline workspace:** After the first complete download, reopen the installed app without a network connection or with the private server unreachable while the device still reports internet access. The cached offline workspace opens within three seconds and local records and queued changes render before network sync completes. Search a previously unpinned note, open an attachment, and create a linked project, quest and task. After reconnecting, a second device sees one copy with the same relationships. Conflicting edits remain recoverable. An application update preserves pending operations, share drafts and pinned copies. Previously unsent assignment starts return as review conflicts. Confirm a fresh Generalist assignment online.
- **A12l — Original images:** The source checksum and byte length match the file recovered from a synchronized device, the server and a portable export. Interrupt an upload and a backfill batch, retry them and verify that repeated work leaves one canonical attachment. Reclaim only verified redundant bytes after the rollback window.
- **A12l — Movement Guide and Briefing.** Review the selected facts and OpenCode destination before sending. Earlier guide answers and accepted written briefings reopen from history. A changed source marks the saved briefing stale.
- **A12m — Review web summary.** Selecting a Review item automatically loads a bounded preview from its linked public HTTPS URL when no current preview exists. With Field Glass enabled, the worker searches the public web using only the item title, stores bounded results and their checksum in run history, and cites web results with links. OpenCode tools remain denied; without the grant, no web query is made.
- **A12m — Coordinator.** Review a generated plan, edit its draft, select an explicit subset, accept it and apply it once. Existing text edits and new work use workspace validation. Stale data leaves the previous artifact and workspace intact. Companion and equipment suggestions require a separate assignment review.

## UX / accessibility

- **Tasks workspace.** Open Tasks from the main navigation at phone and desktop widths. Verify the list and the bottom action rail leave room for the main navigation and the last row. Create an area, project, quest, and task from **+** with their applicable parents. Use **Hide empty parents** and verify it retains a branch with a task at any depth. Filter the tree by a partial project name and select a result by keyboard. Open area and project pages through their titles and use their type icons to expand the branches. Create items from each applicable row and verify their parents. On Tasks and in Hideout’s **New This Week** dialog, verify selectors and optional fields follow the main actions in visual and tab order. Scroll through nested parents and verify each pins as it reaches the existing sticky stack. Add a task to This Week with the calendar, remove it, then add it again. Archive and restore it without recreating its weekly entry. Verify legacy workspace bookmarks and weekly links still open their destinations. Check that each Scratch row keeps all four actions on one line at a phone width.

- **Repeat creation.** Turn on Create multiple and save twice with the same text. Verify two distinct records, retained parent and type, cleared fields, and focus on the next entry. Simulate a lost response and confirm that retry returns the first committed record. Verify a durable offline capture advances once and syncs once.
- **Tasks search.** Start in a fresh browser and verify empty parents are hidden. Change the preference, expand a branch, visit a detail, and return. Search for a task and verify its ancestor path opens. Clear search and verify the saved expansion returns.
- **A13:** Open Hideout, Tasks, Recurring, Scratch, Library, and Settings from desktop or mobile navigation. Verify the icon-only Capture (+) button has an accessible name and sits beside Assistant at the header's right edge at every width. Verify all six mobile links and labels stay in one row. Check keyboard focus return, direct Settings navigation, and phone widths down to 320px.
- **A14:** Hideout follows the saved weekly order, groups a quest's tasks once, and persists inline task completion and run review. Verify the Generalist assignment dialog, membership-only removal, and automatic Sunday rollover. Verify off-week runs, prerequisite blocks, stale decisions, and focus after a card leaves the list.
- **Library and notes.** At 320 px and desktop widths, open pending Review under the Library toolbar, browse a tag group, and verify raw Scratch captures stay in Scratch. Delete a note card, restore it with Undo, and verify a stale version leaves the latest note in place. Edit the title, Markdown body, and tags in place using pointer and keyboard controls. Verify shared autosave and focus return after Done. Attach multiple files from the editor, retry an interrupted upload, and verify the gallery updates while editing continues. Archive and restore at the bottom and verify existing heading and gallery links.
- **A15:** Keyboard can operate menus, dialogs, board/list, assign, review, Settings sections, and capture. `Esc` closes overlays.
- **A16.** At 320, 393, 768, 1024, 1366 and 1440px, content fits the document client width with classic and overlay scrollbars. Include a populated Tasks list and verify the last control clears bottom navigation.
- **A17:** Reduced-motion support, visible focus, descriptive statuses without relying on color alone.
- **A18:** Empty data, missing previews, offline, unavailable adapters, denied actions and failed runs have truthful states.

## Security / ops

- **A19:** Clients on the trusted LAN can use one workspace without signing in. The web service binds to the configured LAN address. PostgreSQL has no published port. Browser writes from another origin are rejected.
- **A20:** Secrets are never sent to browser, logs, public traces or repository. Worker not exposed over public internet.
- **A21:** Stored external/untrusted content cannot instruct worker to grant additional tools, execute arbitrary commands, or skip approval.
- **A22:** Database and uploaded assets can be backed up and restored in a clean environment.
- **A23:** Destructive actions require explicit confirmation; high-impact agent proposals require owner approval before tool execution.
- **A24:** User can distinguish queued, running, completed, awaiting review, accepted, blocked, and failed.
- **A25:** Unsupported live approvals and capabilities are unavailable in the assignment UI. The mock approval path remains clearly simulated.
- **A26 — Native source evidence.** Verify the reviewed inventory, copy referenced notes and attachments, compare exact bytes, and check that repeated migration preserves their identity. Confirm unreferenced files remain available in recovery.
- **A27 — Movement Review.** Open the collapsed Hideout Quick actions and start reviewing. Copy an ordered source list once, resume at the next pending item, and make a linked workspace record. Navigate three items with touch and keyboard at phone widths, checking focus, queue position, sticky action and pagination rails, and the stop at either end. Verify the status label above the smaller title, a one-row action rail at 320px and 393px, Note / Task / Project conversion labels, position without a redundant waiting count, a compact success checkmark toast that dismisses automatically, accessible Undo without wrapping or overflowing the action rail, absence of a Keep action or assistant requests on the Review page, inline text previews, the 30-day retention boundary, and disposable recovery.
- **A28 — Retired workspace pages.** Activity, Project handoff, Timeboxed session, Weekly closeout, and the Runs history index return 404 and have no More-menu or offline-navigation entries. Individual run details, assignment/review APIs, and the next-waiting-draft shortcut continue to work.
- **A29 — Independent habits.** Create a daily habit and one scheduled for selected weekdays on Hideout. Verify neither appears as a task or Library item. Mark and undo today's check-in, edit a past day in the same Sunday–Saturday week, and verify unscheduled and future days cannot be changed. Collapse the initially open disclosure and confirm it remembers the choice after reload. Archive and restore a habit and confirm its history remains. With the server unavailable, confirm cached habits render and check-ins queue; after reconnecting, verify one canonical update and a recoverable conflict link to Settings → Sync. Export and restore a selected habit with all check-in dates, and confirm older bundles without habit records still validate.

## Definition of done

For each task: automated tests pass, error/empty states covered, desktop and mobile verified, accessibility basics verified, persistent migrations included where appropriate, security implications reviewed, and documentation updated. Provide screenshots plus a note explaining what was tested.

- **A30 — Independent recurring tasks.** Create a daily and weekly recurring
  task, optionally linked to a project and quest. Verify the due item appears
  only in the Recurring Tasks Home disclosure and dedicated page, with one open
  item even when several schedule dates were missed. Completing it removes it
  without refreshing This Week and leaves the series waiting until a future
  scheduled date. Verify archive/restore and occurrence history. Confirm
  quest-mode legacy routines migrate with history retained, paused/archived
  routines become archived, and project-sequence recurrences remain in the
  legacy planner. Queue a cached due completion offline and verify it applies
  once after reconnect. Check nav, responsive layout, keyboard controls, and Axe.
