# Momentum v6 — Codex Build Handoff

**Status:** Approved UX direction, production implementation not started.

Momentum is a private, single-user, cozy-RPG-inspired workspace for tasks, projects, notes, saved resources, and agent delegation. The Hideout is a normal four-button navigation hub—not an illustrated clickable map.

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
