# Instructions for coding agents in this repo

Read `README.md`, `PRODUCT.md`, `UX.md`, `ARCHITECTURE.md`, `DATA_MODEL.md`, `AGENT_EXECUTION.md`, `ROADMAP.md` and `ACCEPTANCE.md` before editing code.

## Non-negotiables

- One small milestone/task per branch or change set. Produce tested, reviewable commits.
- Preserve the approved v6 UX direction: **dark cozy RPG, characters, four normal camp buttons**, no map UI, no marketing copy.
- The reference HTML is a **demo**, not a production system. Do not reuse its in-memory fake execution as real logic.
- Mobile first for capture and agent review; desktop depth for project editing.
- Prefer the simplest maintainable implementation; do not add new infrastructure or abstractions without a clear reason.
- No hardcoded personal information, fake provider credentials, real paid model invocations in tests, or autonomous external actions.
- Agent permission enforcement must live server-side and fail closed. All consequential effects require explicit approval.
- Do not substitute simulated data for working functionality without labeling it and making scope clear.
- Content sources and notes remain linked canonically; reversible archive before destructive delete.
- Create/update tests alongside every behavior; include responsive accessibility checks.

## Required response on each implementation task

1. Brief plan and files affected.
2. Changes made.
3. Tests run and results.
4. Known limitations/next task.
5. Any architecture decision documented as an ADR.

Start with M0-01 and M0-02 only. Stop after building and testing the responsive frontend shell; do not silently proceed to agent integration.
