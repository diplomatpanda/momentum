# Momentum v6 — Codex Build Handoff

Momentum saves Library captures, projects, milestones, and quests in PostgreSQL. Open Momentum on your trusted LAN, save a note or URL from any workspace page, and reopen it from another browser. Anyone with network access to the service can use the same workspace.

Crew saves companions and Workshop saves their permissions. A local worker runs deterministic simulations by default and can use a configured harness through the adapter registry. **Examples** opens the isolated fixture gallery.

## Run locally

Use Node 22.14 or newer and an empty PostgreSQL 17 database for development. Set `DATABASE_URL` in the shell to its connection string. Run `npm ci`, `npm run migrate`, then `npm run dev`. For a production build run `npm run build` followed by `npm start`. The default port is 3000. `GET /health` checks the process and `GET /ready` checks the database and schema.

## Try a saved capture

Open Capture, enter raw text or a URL, and optionally add context. After the save confirmation, open Library or Search from a second browser on the LAN. Opening the item gives it a shareable local detail URL. Undo on the saving page archives that capture and removes it from active results. Open a saved item to edit its title, note text, or context. Edits save as you type. Use **Archive** to move the item to the **Archived** tab, where you can reopen and restore it.

## Search and tag saved items

Open Search with the button or Ctrl/Cmd+K. Library results open the saved item. Project and quest results open their saved details. Use filters for type and exact tag, or include archived items. You can search by tag with the main search field empty.

On a saved item, select **Edit**, enter a tag, and press Enter or use **Add tag**. Tags save with your other edits. Browse shows active items and Archived shows items you can restore.

Browse, Notes, Review items, and Archived load 25 cards at a time. Select
**Load more** to reach older items. Returning from a saved item restores the
card you opened and your position in the list.

Use **Fetch preview** on approved Library links to save a bounded text excerpt alongside the original. **Discover** shows one saved item at a time with a reason. Use Keep or Skip to move on, or turn the item into a quest.

Use **Suggest tags and projects** to review the information sent to DeepSeek through OpenCode Go. Choose which suggestions to apply once the draft is ready.

## Open preserved Obsidian files

Open **Library → More in Library → Obsidian originals** to find a preserved file by its
name, path, or family. Global Search can send its current query to the originals browser.
Read a text preview or download the exact original.
When a file already has a canonical record, open that record from the
original's detail page. The copy is read-only. Keep the Obsidian vault for
editing any workflows you still use there.

Use **Library → More in Library → Unresolved note links** to inspect an authored
reference and its known candidates before deciding how it should be mapped.

The [vault operator guide](scripts/vault/README.md#publish-a-complete-source-copy)
describes publication and recovery.

## Review a saved collection

In a Library item, open **Edit** to set its Stage and optional Priority.
Open **Library → More in Library → Collections**, select a collection, and use **Edit rule** to preview a rule to
match a Stage and sort by Priority. Save the reviewed rule, then use
**Refresh** to update its list. Manually pinned items stay first. Review
decisions stay with their canonical items, including when an item leaves
the filter and returns later.

## Work through a review list

Open **Quick actions → Start reviewing** on Hideout or **Library → Review items
→ Start reviewing**. Capture a note or link as **Review** to add it to the
queue. Review items also appear in Library and global Search.

Read the item and its inline text preview, then defer it or turn it into a
saved note, task, or project. Open **Deferred** to convert a deferred item.
The Movement inbox appears in Collections with a link to its review controls.
Item status appears above its title. Actions and
Previous / Next stay in two sticky rails at the bottom of the Review page.
Delete moves a Review item to Archived with Undo. Restore it before the
displayed 30-day deadline. The review retention sweep removes expired items
and their review-only assistant history. Linked Obsidian originals and
independently saved records stay available.

## Capture from Android

Use the private HTTPS address from the Unraid runbook and trust the verified public CA certificate on your phone. Install Momentum in Android Chrome and choose it when sharing text or a link. Review the draft before saving. **Queued on this device** means the browser has saved the capture in its outbox. Reopen Momentum after reconnecting to sync it with the Library. A queued share can reopen from the same share page. If the Library reports a conflict, the capture stays on this device and you can choose **Retry sync**. **Saved to Library** confirms the Library returned its stored item.

## Read selected work offline

On the private HTTPS address, open a project or quest and choose **Pin for offline**. Open **Offline work** from Capture to read the copy on that browser after disconnecting. The reader shows when each copy was last checked. Reconnect and choose **Refresh copy** on the selected record for the latest data. If refresh fails, the existing copy is still readable. **Remove copy** and **Clear pinned copies** free local storage without changing workspace records or queued captures.

## Work on projects and quests

Open **Quests** to create a project or a quest. Use **Board** for status lanes or the task list, **Weekly** for your ordered shortlist, **Projects** for project details, and **Portfolio** for planning across projects. A quest can also stand on its own. Set the project state and append milestones from the project detail. Move a quest through Ready, In progress, Review, and Done. Use a blocker reason to flag what is holding it up. Archive a project to hide it and its quests. The project detail can restore the previous state and all its quests.

Open a project or quest to link active Library items. A saved item lists the records that use it. **Make quest** creates one quest with a permanent reference to that item. The source and quest stay linked when the quest changes projects. Ordinary references can be removed separately.

Open the project from Quests or the milestone trail in Hideout to see its goal, state, progress, and linked Library items. Use **Save checkpoint** to keep your last decision and next action. The Resume section shows those notes, recent project events, and a ready or in-progress quest you can act on. Use **Resume project** to return a paused project to Active. If the project changed while you were editing a checkpoint, compare the latest saved text with your draft before choosing **Save my checkpoint**.

Open **Quests → Planning tools → Recurrence** to preview dates from a project or quest template.
Review and confirm one date to create its workspace records. Skip or reschedule
from the same page, and use its history to open the generated work.

## Run a local simulation

With the web app and database running, start the worker in a second shell with the same `DATABASE_URL`. Run `npm run worker:build` and `npm run worker`. Enable a companion in Crew and request **Draft writing** in Workshop. Request **Read selected Library items** if the companion needs linked context.

Open a ready quest or a companion's profile to assign a run. Choose a harness, enter the goal, and select the context it may use. Select **Review assignment** to check the saved inputs, instructions, effective permissions, and runner limits. Confirm to queue the attempt. The server asks for a fresh preview if the inputs, permissions, or runner change before confirmation. The local simulation supports a demo approval checkpoint. A configured OpenCode harness supports read-only or draft work with tools denied. Review the finished artifact and accept it to finish the quest. Requesting changes creates a linked attempt. Hideout links directly to pending reviews.

## Configure OpenCode

The [OpenCode runner guide](ops/opencode/README.md) covers local inference and the OpenCode Go overlay, model configuration, diagnostics, and loopback acceptance tests. OpenCode 1.19.3 supports scoped drafting and source summaries. The Go option sends the displayed assignment context through a dedicated inference gateway. Codex drafting uses the [on-demand workstation runner](ops/workstation/README.md).

## Review a Movement request

Open **Quick actions → Open guide** from Hideout. In Guide, choose the saved records that should
support an answer. In Briefing, review the facts that should be summarized.
Hideout's **Local briefing** refresh still reads only the workspace. In
Coordinator, describe the goal and choose where proposed work would go.

Review the exact selected text and OpenCode destination before sending.
Accepted briefings remain in Movement history and show when a source has
changed. In a Coordinator result, edit the draft, select the workspace
changes, accept the reviewed selection, then apply it. Starting an assignment
requires its own review in Quests.

Live sends require `MOMENTUM_ENABLE_MOVEMENT_LIVE=1` and a healthy isolated
OpenCode runner. The [Movement decision record](docs/adr/0029-movement-live-review.md)
describes execution, rollback, and backup boundaries.

## Manage People follow-ups

Open **Library → People → Follow-ups** to review overdue, today, upcoming,
and completed items. Record a date when adding an interaction, and use its
follow-up actions to snooze, complete, or reschedule it. The Unraid workspace
uses America/New_York calendar dates.

In **Movement → Guide**, enable People access to select one person and
individual summaries. Before submitting, review the text and the named
destination. The Guide checks this selection again before it dispatches
the run. Use [People recovery](docs/planning/m25-people-and-relationships.md)
for the ownership and recovery contract.

## Review fixture states

Select **Demo** or open `/fixtures`. Each example has its own link, screen picker, Search, Capture, and **Reset example**. Example changes are isolated from your saved Library. Reset, reload, or open another example to start again.

Try **Offline capture** first. Enter text and context, attempt to save, reconnect using the example control, then retry. Open Library or Search to find the capture and choose Undo to remove it. In **Approval request**, inspect the proposed write and its target. **Output awaiting review** separately demonstrates accepting a finished draft. All of these interactions run in the browser.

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
