# Momentum — Historical handoff

This file describes the original M0 handoff. For current work, start with
`docs/planning/README.md` and `AGENTS.md`.

The visual concept is ready for a small implementation milestone. **Do not ask a coding agent to build the whole application in a single prompt.**

1. Create a new empty repository (for example `momentum`).
2. Unzip the handoff archive into that repository root.
3. Open `assets/prototype.html` to review the v6 interactions. The four camp destinations are normal buttons now.
4. Run Codex (or another coding agent) from this repository and paste `CODEX_KICKOFF.md` as the first assignment.
5. Review M0 screenshots and tests before approving M1 storage work.
6. Continue in `ROADMAP.md` order, refusing fake agent execution in production.

**Initial release:** M0–M2 delivers a real personal tasks/projects/notes/links workspace. **Agent-enabled release:** M3–M4 adds durable delegation and actual scoped runner execution.

**Host assumption:** A self-hosted container deployment is a sensible fit, but not a requirement. The plan is deliberately portable. Confirm remote access and authentication before opening the service to your phone outside the home network.
