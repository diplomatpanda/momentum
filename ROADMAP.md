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

## M4 — Harness-agnostic agent execution

- **M4-01:** Add a typed adapter contract and registry over the existing PostgreSQL worker and canonical run records. Preserve MockAdapter as the deterministic default. Store adapter, model, version, native session, and truthful connection metadata per attempt.
- **M4-02:** Integrate the pinned OpenCode 1.19.3 local serve API behind a dedicated isolated runner. Start with read-only research and drafting. Supply only explicitly selected notes and Library items, deny all tools, enforce one runner job, timeouts, leases, fences, and crash-safe cancellation.
- **M4-03:** Extend assignment and review with harness compatibility, real event normalization, source references, immutable artifacts, revision attempts, and explicit human acceptance. Live approval scenarios remain unsupported until a harness exposes a safe approval boundary.
- **M4-04:** Add Codex compatibility fixtures and registry contracts for future harnesses.

**Exit:** Assign a scoped research or draft quest from the phone. Verify the
real adapter's events and provenance, then review and accept or revise its
stored artifact.

## M5 — Enrichment and polish

- **M5-01:** Request DeepSeek suggestions for a saved item with explicitly confirmed data and up to 25 eligible active project names. Review proposed tags and links before applying them.
- **M5-02:** Fetch private Library previews from approved public sites. Share one persistent Discover queue between Library and Hideout.
- **M5-03:** Serve a private HTTPS capture app on Unraid. Receive links and notes from the Android Chrome share sheet and sync offline captures through the idempotent Library API.
- **M5-04:** Show clear milestone progress and verify the capture, Discover, and review paths on the live release.

**Exit:** Share a link or note from the installed Android app, queue a capture offline, and find each saved item once in the desktop Library after reconnect. Fetch an approved preview and apply reviewed suggestions with the original capture preserved.

## M6 — Performance and expansion

M6 measures the private LAN deployment and introduces on-demand Codex
execution using the existing ChatGPT subscription.

- **M6-01:** Establish performance baselines for page loads, search, capture,
  assignment, worker throughput, database queries, and hosted inference
  latency. Add regression budgets and lightweight observability.
- **M6-02:** Improve responsiveness and resource use across mobile and desktop,
  including queue backpressure, bounded concurrency, caching, and database
  indexing where measurements justify each change.
- **M6-03:** Verify a restricted Codex adapter through the workstation relay
  with GPT-6 Luna and the existing ChatGPT sign-in. Prove authorization,
  scope revocation, cancellation, recovery, and artifact review.
- **M6-05:** Add a Runs view for pending reviews and past attempts across
  quest assignments and Library suggestions.

**M6 release record.** M6-01, M6-02, M6-03 and M6-05 shipped in `f44c9e7`.
The release carried a performance waiver after repeated same-revision API controls
exceeded the 15% variation limit. A passing final performance comparison is still
unverified. M9 recorded the follow-up controls and search profile. Runs and on-demand workstation Codex
shipped. M6-04 and M7 were retired.

## After M6 — planned milestones

Start with the [planning index](docs/planning/README.md) for dependencies,
parallel first tasks and release evidence. Each linked brief records its scope and release evidence.

| Milestone | Owner outcome |
| --- | --- |
| [M8 · Vault discovery (complete)](docs/planning/m08-vault-discovery.md) | Verified inventory, workflow decisions and a synthetic migration handoff. |
| [M9 · Web performance (complete)](docs/planning/m09-performance.md) | Benchmark tooling and Unraid evidence delivered. Optimization and deployment deferred after the controls failed. |
| [M10 · Maintainability](docs/planning/m10-maintainability.md) | **Complete.** Verify durable capture through reconnect and update, and recover stale run reviews. |
| [M11 · PWA and offline work](docs/planning/m11-offline-work.md) | **Complete.** Read selected projects and quests offline alongside the capture outbox. |
| [M12 · Project continuity (complete)](docs/planning/m12-project-continuity.md) | **Complete.** Reopen a project to see its goal, state, checkpoint, linked sources, milestones, and next eligible quest. |
| [M13 · Quest planning](docs/planning/m13-quest-planning.md) | **Complete.** Dependencies, grouping, reviewed templates, one-date recurrence and batch planning APIs are live. The Portfolio page was retired. |
| [M15 · UX and accessibility](docs/planning/m15-ux-accessibility.md) | Complete five core journeys with touch, keyboard or assistive technology. |
| [M16 · Everyday friction](docs/planning/m16-friction.md) | **Complete.** Capture to a quest draft in one action, resume from Hideout, and open a pending review from its project. |
| [M17 · Movement assistant](docs/planning/m17-movement.md) | **Complete.** Guide, written Briefing, and reviewed Coordinator are live on Unraid. |
| [M18 · Harness evaluation](docs/planning/m18-harness-evaluation.md) | **Fixture evaluation complete.** Hermes and Octop runtime qualification is deferred for research, drafting and planning. |
| [M19 · Contextual RPG experiences](docs/planning/m19-magic.md) | Complete. Factual suggestions, return summaries, completion trails, and quiet states are live. Disposable concurrency and recovery checks passed. |
| [M20 · Portability and recovery](docs/planning/m20-portability.md) | **Complete.** Both accepted vault pilots restored and replayed in disposable PostgreSQL. The restored quest source and gallery passed mobile and desktop checks. |
| [M21 · Shared agent system](docs/planning/m21-agent-system.md) | Complete. Inspect an assignment, recover interrupted work and compare revisions across harnesses. |
| [M22 · Weekly shortlist](docs/planning/m22-weekly-shortlist.md) | **Complete.** Choose and reorder the week’s important quests and carry unfinished work forward explicitly. |
| [M23 · Linked notes, memory, and review collections](docs/planning/m23-linked-notes-and-collections.md) | Complete. Generated collections and selected portable recovery are live on `6d5cdba` alongside note links, Memories, and manual collections. |
| [M24 · Media library and galleries](docs/planning/m24-media-galleries.md) | **Complete.** Gallery recovery and verified streaming up to 128 MiB are live on `df8c9e4`. The M8 format-size review is recorded. |
| [M25 · People and relationships](docs/planning/m25-people-and-relationships.md) | Complete on Unraid. People follow-ups, reviewed Guide context, and selected People recovery are live. M26 uses the verified synthetic People mapping. |
| [M26 · Vault migration](docs/planning/m26-vault-migration.md) | M26-01 through M26-03 are complete for the accepted project and media pilots. M26-04 remains open for reviewed family expansion. |
| [M27 · Code quality and agent maintainability](docs/planning/m27-maintainability.md) | **Complete.** Reduce duplication, clarify shared boundaries, and make verification easier for maintainers and agents. |

M8's [coverage matrix](docs/vault-audit/workflow-map.md) identifies the
workflow checks for each M26 batch. The staged migration previously used M14.

M27 delivered the shared maintenance work. M10 verified capture durability and
stale review recovery. M11 shipped read-only offline copies. M12 shipped the factual project overview and checkpoint conflict recovery.

## Priority rule

The MVP is M0–M2. The first real **agent-enabled** release adds M3–M4.
