# Momentum v6 — Codex Build Handoff

Momentum saves Library captures, projects, milestones, tasks, and quests in PostgreSQL. Open Momentum on your trusted LAN, save a note or URL from any workspace page, and reopen it from another browser. Anyone with network access to the service can use the same workspace.

Task assignments use Generalist on the isolated OpenCode Go runner. Momentum manages delegation and review. Open `/fixtures` for the isolated example gallery.

## Run locally

Use Node 22.14 or newer and an empty PostgreSQL 17 database for development. Set `DATABASE_URL` in the shell to its connection string. Run `npm ci`, `npm run migrate`, then `npm run dev`. For a production build run `npm run build` followed by `npm start`. The default port is 3000. `GET /health` checks the process and `GET /ready` checks the database and schema.

## Try a saved capture

Momentum opens on **Hideout**, including when launched as an installed app. Open **Capture**, enter text or a URL, and select **Save** to add it to Scratch. Offline captures queue on this device and sync when Momentum reconnects. The confirmation links to the Scratch entry. Undo archives a new capture.

**Scratch** lists active items tagged `scratch`, newest first. Use **Load more** to reach older items. Its action row offers **Task** to create a linked task and archive its original capture, **Note** to keep the capture as a Library note, **Review** to send it to the Review inbox, and **Archive** to move it to Settings → Archive with an Undo action.

After converting a Scratch item to a Task, add it to This Week from Tasks or from its detail page. Hideout shows how many directly listed tasks are complete.

## Search and tag saved items

Use the search controls in Library, Tasks, and the offline workspace to find saved records. Library results open their saved records. Use the **Tags** icon to search tag groups, view counts, and open a group. Move a Scratch item to **Note** when you want it in Library.

On a note, click the title or body to edit it in place. Add and remove tags below the title. Edits autosave together. Choose **Done** to close the editor or **Source** to work directly in Markdown. Use the editor’s paperclip to upload files to the note’s gallery. **Archive** is at the bottom of the note. **Delete** on a note card moves it to Archive and offers Undo. Open **Settings → Archive** to search for and restore archived items. The worker removes unlinked items after 30 days in Archive. Items with saved links, stored attachments or workflow history stay available.

Browse, Notes, and Archive load 25 cards at a time. Select
**Load more** to reach older items. Returning from a saved item restores the
card you opened and your position in the list.

Use **Fetch preview** on approved Library links to save a bounded text excerpt alongside the original. **Discover** shows one saved item at a time with a reason. Use Keep or Skip to move on, or turn the item into a quest.

Use **Suggest tags and projects** to review the information sent to DeepSeek through OpenCode Go. Choose which suggestions to apply once the draft is ready.

## Native source records

Reviewed source evidence and attachments are migrated into native Library and
Review records with their original path, occurrence and SHA-256 provenance.
Unresolved references remain readable plain text, while approved public URLs
remain ordinary saved links. The reviewed migration keeps a recovery copy of files outside the native selection.

Open **Unresolved note links** at `/library/relations` to review authored references and their known candidates.

Open **Settings → Backups** to check verified backup contents and the last successful restore drill. Device-only captures remain available from **Settings → Sync** until they are confirmed by the workspace. If an older device has an unsent closeout, work session, or handoff, use **Download draft** in Sync to save a copy.

## Review a saved collection

Open a saved collection to add and order Library items manually. Review
decisions stay with their canonical items.

## Work through a review list

Open **Library → Review items** to open the reader for pending decisions below the Library toolbar. Choose **Review** on a Scratch item to add it to the queue.

Read the item and its inline text preview, then defer it or turn it into a
saved note, task, or project. When you turn a capture into a task or project,
Momentum archives the original review and copies its text to the new work.
Choose **Note** to save a Library note. Open the standalone Movement Review
reader to convert a deferred item. The Movement inbox appears in Collections
with a link to its review controls.
Item status appears above its title. Actions and
Previous / Next stay in two sticky rails at the bottom of the Review page.
Archive moves a Review item to Settings → Archive with Undo. Restore it before the
displayed 30-day deadline. The review retention sweep removes expired items
and their review-only assistant history. Linked native source notes and
independently saved records stay available.

## Capture from Android

Use the private HTTPS address from the Unraid runbook and trust the verified public CA certificate on your phone. Install Momentum in Android Chrome and choose it when sharing text or a link. Review the draft before saving. **Queued on this device** means the browser has saved the capture in its outbox. Reopen Momentum after reconnecting to sync it with the Library. A queued share can reopen from the same share page. If the Library reports a conflict, the capture stays on this device and you can choose **Retry sync**. **Saved to Library** confirms the Library returned its stored item.

## Work offline and sync

Open Momentum on its private HTTPS address while connected to prepare this browser. **Settings → Sync** shows download progress, pending edits, restore-paused captures and conflicts. Wait for the workspace and attachments to finish downloading before disconnecting. The installed app opens at Hideout and retains its existing share-target identity. If the private server does not respond within three seconds, the app opens its cached offline workspace even when the device still has internet access. Momentum retries when it is open and the server becomes reachable, including on the next launch. Resolve competing edits on the device that made them. Confirm permission changes, artifact approvals and recovery operations while connected.

The [offline workspace decision](docs/adr/0046-offline-workspace-and-images.md) describes storage, queued assignment checks and original-image recovery.

## Work on tasks, quests, and projects

Open **Tasks** from the main navigation. The list groups projects by area and shows their quests and tasks. Type in **Project filter** to find project names and paths, or choose a project to see its branch. Use **Search tasks** to narrow the results by task. The bottom action rail has **Expand all** and **Hide empty parents**, which is on by default and remembers your choice in this browser. The rail’s **+** creates an area, project, quest, or task and offers the parent choices for that type. Select an area or project title to open it, or use its chevron to expand the branch. Add projects from area rows, subprojects, quests, or tasks from project rows, and tasks from quest rows. On task rows, the calendar adds or removes the task from This Week and **×** archives it. Use **Undo** or **Archived tasks** to restore it. The worker removes unlinked archived tasks after 30 days. Tasks with canonical sources, linked Library items, prerequisites, agent runs, recurrences, People links, project resume intent, historical Weekly references, child tasks, legacy quest groups, or stored workflow history stay available.

Use **Create multiple** in Quick Capture and repeatable creation dialogs to enter several records. After each save, choose the link to open the result or enter the next record. The dialog keeps its type and parent while clearing the entry fields.

Choose **Task** on a Scratch item or **Make task** on a Library item to create a task with a source link. Open **Planning tools** on Tasks for templates and recurrence.

Use **+** next to **This week** on Hideout to create a task directly in the week. Weeks run Sunday through Saturday in America/New_York, and unfinished selected work carries forward at Sunday midnight. On a Task card, use the checkmark to complete it or **Assign to Generalist** to open the assignment dialog. Agent progress updates below its task. Runs for off-week tasks have a separate section. Expand a companion card to review its proposal or result.

The **Habits** disclosure above This Week is for recurring routines that stay
separate from tasks and Library notes. Add a habit with a daily or selected
weekday schedule, check or undo a day in the current week, and archive or
restore it without losing history. Check-ins queue on this device while
offline; habit setup and edits need a connection. Habits do not create streaks
or affect task completion. Workspace backups include habits and their dated
check-ins.

Open a project to edit its title or goal in place. Use **Project details** to change its area, parent, or state.

Open **Tasks → Planning tools → Recurrence** to preview dates from a project or quest template.
Review and confirm one date to create its workspace records. Skip or reschedule
from the same page, and use its history to open the generated work.

## Delegate to Generalist

With the web app and database running, start the worker with the same `DATABASE_URL` and the isolated OpenCode Go configuration. Run `npm run worker:build` and `npm run worker`. The worker reports when Generalist is available. Edit the task delegation prompt from **Settings → Task delegation**.

Choose **Assign to Generalist** from a ready task or Hideout. Edit the goal and review the automatically attached task notes, parent context, and linked Library excerpts before choosing **Start**. The approved context goes to DeepSeek V4.1 Flash through OpenCode Go. Accept a finished result to finish the task, or request changes to create a linked attempt. Assignment requires an online review.

## Configure OpenCode

The [OpenCode runner guide](ops/opencode/README.md) covers local inference and the OpenCode Go overlay, model configuration, diagnostics, and loopback acceptance tests. OpenCode 1.19.3 supports scoped drafting and source summaries. The Go option sends the scoped assignment context through a dedicated inference gateway. Codex drafting uses the [on-demand workstation runner](ops/workstation/README.md).

## Review a Movement request

Open Movement Review from a saved Review item or the Library's Review queue, then choose **Open guide**. In Guide, choose the saved records that should
support an answer. In Briefing, review the facts that should be summarized.
In Coordinator, describe the goal and choose where proposed work would go.

Review the exact selected text and OpenCode destination before sending.
Accepted briefings remain in Movement history and show when a source has
changed. In a Coordinator result, edit the draft, select the workspace
changes, accept the reviewed selection, then apply it. Starting an assignment
requires its own review in Quests.

Live sends require `MOMENTUM_ENABLE_MOVEMENT_LIVE=1` and a healthy isolated
OpenCode runner. The [Movement decision record](docs/adr/0029-movement-live-review.md)
describes execution, rollback, and backup boundaries.

## Open People profiles

Use an existing People link to open a profile, edit relationships, or log an interaction.

In **Movement → Guide**, enable People access to select one person and
individual summaries. Before submitting, review the text and the named
destination. The Guide checks this selection again before it dispatches
the run. Use [People recovery](docs/planning/m25-people-and-relationships.md)
for the ownership and recovery contract.

## Review fixture states

Open `/fixtures`. Each example has its own link, screen picker, Search, Capture, and **Reset example**. Example changes are isolated from your saved Library. Reset, reload, or open another example to start again.

Try **Offline capture** first. Enter text, attempt to save, reconnect using the example control, then retry. Open Library or Search to find the capture and choose Undo to remove it. In **Approval request**, inspect the proposed write and its target. **Output awaiting review** separately demonstrates accepting a finished draft. All of these interactions run in the browser.

## Check a change

Run `npm run verify` after `npm ci` for formatting, lint, type checks and
fixture-based adapter, relay, preview, vault and benchmark tests. It needs no
PostgreSQL server, browser installation or provider credentials.

For integration, install Chromium with `npx playwright install chromium`.
Set `TEST_DATABASE_URL` to a disposable PostgreSQL 17 instance with a role that
can create databases, then run `npm run verify:integration`. It builds the web
app and worker. Storage and worker suites create and drop their own databases
using the test server, and the desktop and phone browser suites share a
separate disposable database. The queue test uses a separate
pass with the worker stopped. The run workflow uses a local simulation worker.
Screenshot generation and live harness checks are opt-in.

Existing individual checks remain available for focused work. Direct Playwright
runs use `DATABASE_URL` and a migrated disposable database. Set both database
URL variables to that same database for browser tests that seed records by SQL.

## Run on Unraid

The private operations repository owns the Compose definition, LAN binding, release pin, database password, and durable data directory for `momentum-stack`. PostgreSQL, the simulation worker, and the local runner have no published ports. The one-shot migrator, web process, worker, and runner use reviewed images on isolated networks. Schema migrations must finish before web and worker start.

Merge through private Gitea, pin the merged app commit in the operations catalog, then review and apply the managed release plan for this stack. Check readiness and open a saved item on the LAN. Use the operations repository’s Momentum PostgreSQL backup/restore drill to verify a dump against a disposable database. Source rollback preserves the database directory. See the [M1 closeout](docs/m1-closeout.md) for the verified release and recovery evidence.

## Open these in order

1. `PRODUCT.md` — product intent, UX rules, user journeys, exclusions.
2. `UX.md` — screen-level UX contracts and responsive design.
3. `ARCHITECTURE.md` — recommended implementation boundary and alternatives.
4. `DATA_MODEL.md` — canonical data and integrity constraints.
5. `AGENT_EXECUTION.md` — execution, tools, approvals, and provenance.
6. `ROADMAP.md` — milestone-by-milestone engineering tasks.
7. `ACCEPTANCE.md` — measurable completion criteria.
8. `AGENTS.md` — persistent instructions for a coding agent working in the repository.
9. `CODEX_KICKOFF.md` — historical M0 kickoff prompt.

## Maintain the repository

Start from the current milestone brief in `docs/planning/README.md`, then use
the owning module and its tests as the change boundary. M10 owns capture
outbox and offline synchronization. M21 owns worker lifecycle, permissions
and run review. M27 owns shared maintenance seams, repeatable verification
and agent-facing documentation. Keep one focused change per branch and use
fixture or mock providers for tests.

`assets/prototype.html` is the **interaction reference** only. Its state is simulated in browser memory; do not copy its architecture or assume any agent behavior is already real. The screenshots under `assets/` are visual references.

## Product priority order

1. Capture, read, search, organize, and restore saved information.
2. Projects and quests with status, links, milestones, and resume context.
3. Durable agent assignment, activity, approvals, and outputs.
4. First **real** scoped agent adapter.
5. Richer RPG flavor, achievements, advanced connectors, and automation.

Do not start building a full game engine, village scene, inventory economy, multi-user collaboration, or proprietary agent orchestration platform.

## Go / no-go for initial implementation

First implementation should pass the acceptance scenarios for **M0–M2** with real persistence and test coverage before starting real agent execution. The first useful release is not a static mockup and does not require third-party AI.

## Recurring Tasks

Create and manage recurring work from the dedicated **Recurring Tasks** page.
Each recurring task is its own record with a title, civil schedule, and optional
project and quest links. It is not a Task or a Quest. When the schedule becomes
due, Momentum creates one due occurrence for that recurring task; missed dates
coalesce into that one item. Completing it removes it from the Home disclosure
and waits until a later scheduled date. It never creates a normal task.

Home and the Recurring Tasks page reconcile schedules when opened, and refresh
at the local date boundary while open. No background worker is needed to
trigger schedules. The separate **Tasks → Planning tools → Recurrence** page
continues to create project sequences from project templates.

Quest-mode Task routines from the old recurrence planner migrate into the new
domain. Their source recurrence, generated work, and occurrence/event history
remain available as history. Paused and archived routines migrate archived.
