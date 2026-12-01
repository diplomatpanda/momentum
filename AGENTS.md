# Instructions for coding agents in this repo

Read `README.md`, `PRODUCT.md`, `UX.md`, `ARCHITECTURE.md`, `DATA_MODEL.md`, `AGENT_EXECUTION.md`, `ROADMAP.md` and `ACCEPTANCE.md` before editing code.

## Non-negotiables

- One small milestone/task per branch or change set. Produce tested, reviewable commits.
- Preserve the approved v6 UX direction: **dark cozy RPG, characters, standard sidebar and bottom navigation, and no global Workshop shortcut**, no map UI, no marketing copy.
- The reference HTML is a **demo**, not a production system. Do not reuse its in-memory fake execution as real logic.
- Mobile first for capture and agent review; desktop depth for project editing.
- Prefer the simplest maintainable implementation; do not add new infrastructure or abstractions without a clear reason.
- No hardcoded personal information, fake provider credentials, real paid model invocations in tests, or autonomous external actions.
- Agent permission enforcement must live server-side and fail closed. All consequential effects require explicit approval.
- Do not substitute simulated data for working functionality without labeling it and making scope clear.
- Content sources and notes remain linked canonically; reversible archive before destructive delete.
- Create/update tests alongside every behavior; include responsive accessibility checks.

## Current task routing

This repository is past the initial M0 shell. Read the milestone brief and
the owning module before changing code. Use one focused branch and commit per
task. Keep the canonical checks close to the change, and update the relevant
brief when behavior or validation changes.

- Library capture, IndexedDB outbox, reconnect and share-target behavior belong
  to M10 and `lib/capture-outbox.ts`.
- Project and quest editing, links and resume data belong to the workspace
  routes and `lib/db/workspace*.ts`.
- Agent assignment, permissions, queue recovery and run review belong to M21
  and the worker and run data modules.
- Adapter-specific behavior belongs to the adapter registry and its focused
  worker tests. Do not create a second agent runtime.

Run the smallest relevant check first, then the repository verification
command documented in `README.md`. Use fixture or mock providers in tests.
Never place credentials, personal data or provider prompts in tracked files or
logs.

## Required response on each implementation task

1. Brief plan and files affected.
2. Changes made.
3. Tests run and results.
4. Known limitations/next task.
5. Any architecture decision documented as an ADR.

Report the worktree path, branch, main-checkout integration state and whether
the change is unstaged, staged, committed or pushed. State tests and known
limitations. Do not silently expand a task into a later milestone.
