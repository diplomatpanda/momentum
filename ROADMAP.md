# ROADMAP — Small, independently testable builds

Scope the coding agent to one milestone and one focused commit/PR at a time. Include tests and screenshots where there are visible changes.

## M0 — Foundation and design system (first Codex assignment)

- **M0-01:** Initialize repo, TypeScript app, lint/format/test tooling and Docker-friendly runtime scripts. No real provider credentials.
- **M0-02:** Build responsive shell and tokens from approved dark theme. Standard four camp buttons. Home, Quests, Crew, Library routes. `Ctrl/Cmd+K` search overlay and quick-capture dialog. All major buttons keyboard accessible.
- **M0-03:** Make storybook-like fixtures for all core states: empty, full, loading, offline, error, approvals, failed/blocked runs. No claim of persistence yet.

**Exit:** Visual parity in primary flows at desktop/tablet/mobile, no overflow at 320px width, and reliable navigation tests. Do not implement backend until M0 is demonstrably usable.

## M1 — Real saved information

- **M1-01:** Trusted-LAN single workspace. Deploy PostgreSQL migrations and durable capture, active Library browse/detail, saved-item search, and reversible Undo.
- **M1-02:** Edit saved items and add general archive/restore controls while preserving original URLs and notes.
- **M1-03:** Unified search across saved Library items and labeled sample projects and quests. Add editable Library tags and filters by type, tag, and archive status.
- **M1-04 (complete):** Deploy Docker Compose to the private LAN test environment and exercise the scripted backup and restore. See the [M1 closeout](docs/m1-closeout.md).

**Exit:** Save from phone, refresh, open on desktop, search, edit, archive and restore. No data loss. No external agent yet.

## M2 — Real quests and project continuity

- **M2-01:** Projects with idea/exploring/active/paused/done states, milestones, Kanban/list quests and persistent task details.
- **M2-02:** Link saved items to persisted projects and quests, including conversion of a saved item into a quest with its canonical link. Tasks can be manual and require no agent.
- **M2-03:** Resume view with factual last decision, recent events, and next actionable quest; no synthetic details or hard-coded recap.
- **M2-04:** Low-pressure Home lists next quest, reviews/blocks, compact crew and one optional Discover item.

**Exit:** Pause project, refresh after a day, return and resume a real quest; link original saved material without duplicate records.

## M3 — Agent management and durable simulated delegation

- **M3-01:** Recruit/enable agent profiles; keep starter templates and optional Sage/Pip. Mark provider connection status accurately.
- **M3-02:** Workshop loads real stored gear grants; enforce scopes on server, even if no external runner exists yet.
- **M3-03:** Durable queue/worker, MockAdapter, run events and artifacts; simulated runs explicitly labeled demo.
- **M3-04:** Assign → queue → progress → review → Accept/Request changes, including cancellation and failure recovery.

**Exit:** Kill/restart worker mid-run and verify no duplicate result; user approval required before quest done; all state transitions auditable.

## M4 — First actual agent

- **M4-01:** Choose and implement a safe adapter supported by an authenticated local runner (OpenCode or Codex; validate current CLI and entitlement). Restrict first agent to read-only research or draft output.
- **M4-02:** Per-run isolation, bounded workspace, connector status, tool authorization, secret isolation, limits, event logging.
- **M4-03:** Real output artifact, review gate and request-revision flow, plus integration and failure tests.

**Exit:** Assign a genuine research quest from phone → worker actually runs → view real artifact + provenance → accept/revise. Clearly no auto-publish or destructive commands.

## M5 — Enrichment and polish (only after real utility)

- Optional auto-tags and project suggestions with human override.
- Permitted content snapshot/preview and smarter discover queue.
- PWA improvements, native share capture, offline capture sync.
- Optional cosmetic milestones and animations; no streak pressure.
- Additional runners, provider settings, deep source integrations, and more autonomy only as justified.

## Priority rule

The MVP is M0–M2. First real **agent-enabled** release adds M3–M4. Don't confuse mock delegation with a completed agent integration.
