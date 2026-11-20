# Momentum v6 — Codex Build Handoff

**Milestone:** M0 includes the responsive workspace and a gallery for reviewing its example states. Captures stay in the open page across navigation and clear on reload. Use sample material when reviewing the demo.

Momentum is a private, single-user, cozy-RPG-inspired workspace for tasks, projects, notes, saved resources, and agent delegation. The Hideout is a normal four-button navigation hub—not an illustrated clickable map.

## Run the shell

Use Node 22.14 or newer and npm. Run `npm ci` followed by `npm run dev` for local development. For a production build, run `npm run build` followed by `npm start`. The default port is 3000. The application serves Hideout at `/`, with direct routes at `/quests`, `/crew`, and `/library`. The container health probe is `GET /health`.

## Review fixture states

Select **Demo** or open `/fixtures`. Each example has its own link, screen picker, Search, Capture, and **Reset example**. Example changes are isolated from your ordinary demo workspace. Reset, reload, or open another example to start again.

Try **Offline capture** first. Enter text and context, attempt to save, reconnect using the example control, then retry. Open Library or Search to find the capture and choose Undo to remove it. In **Approval request**, inspect the proposed write and its target. **Output awaiting review** separately demonstrates accepting a finished draft. All of these interactions run in the browser.

## Check a change

Run `npm run format:check`, `npm run lint`, `npm run typecheck`, and `npm run build`. Install the browser with `npx playwright install chromium`, then run `npm test`. Set `BASE_URL` to exercise an existing build or a private release.

For a short walkthrough, open Workshop from Hideout and inspect a companion. Use Capture to add a thought with optional context. Navigate to the Library and find it with Search. Open its details, close with Escape, and use Undo. Repeat at phone width using the bottom navigation. Reloading starts a fresh demo.

## Run on Unraid

The multi-stage Dockerfile packages the standalone Next.js server. It listens on port 3000 as an unprivileged user. The M0 shell needs no runtime secrets, database, or application volume.

The private `server_manager` repository owns the LAN bind address, Compose configuration, release pin, and rollback for `momentum-stack`. To release, merge the tested app into Gitea `main`, pin that commit in the stack catalog, and run the managed repo-stack deployer's plan and apply for Momentum. Verify the health response and browser flow on the private address after applying. Keep deployment credentials on the release workstation.

## Open these in order

1. `PRODUCT.md` — product intent, UX rules, user journeys, exclusions.
2. `UX.md` — screen-level UX contracts and responsive design.
3. `ARCHITECTURE.md` — recommended implementation boundary and alternatives.
4. `DATA_MODEL.md` — canonical data and integrity constraints.
5. `AGENT_EXECUTION.md` — execution, tools, approvals, and provenance.
6. `ROADMAP.md` — milestone-by-milestone engineering tasks.
7. `ACCEPTANCE.md` — measurable completion criteria.
8. `AGENTS.md` — persistent instructions for a coding agent working in the repository.
9. `CODEX_KICKOFF.md` — ready-to-paste kickoff prompt.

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
