# DATA MODEL — Canonical content, quests, agents, and review

Use UUID/ULID identifiers, `created_at`/`updated_at` timestamps, owner ID (even if only one user), optimistic update/version column for editable records, and explicit foreign keys.

| Table/entity | Critical fields | Invariants |
|---|---|---|
| `projects` | id, name, description, state, next_action, last_decision, paused_at | State ∈ idea/exploring/active/paused/done/archived; no invented AI recap |
| `project_milestones` | id, project_id, title, rank, completed_at | Order fixed per project; completion tracked individually |
| `quests` | id, project_id nullable, title, description, status, estimate_minutes, assigned_agent_id nullable, source_item_id nullable | Only accepted human or approved automation transitions to done |
| `content_items` | id, kind, title, original_url nullable, body, user_comment, status, captured_at, normalized_url nullable, original_body nullable, original_user_comment nullable | Snapshot the submitted text and context on first edit. Preserve the source URL and record ID through archive and restore. |
| `content_links` | item_id, target_type, target_id, relation | One item can appear in many projects; no duplicate source content |
| `tags` / `content_tags` | tag, item_id | AI suggestions can be distinct from confirmed tags |
| `agents` | id, name, role, template_id, enabled, connector, availability | Recruitment creates/enables config; doesn't create provider account |
| `capabilities` | id, literal_name, visible_gear_name, risk_level | Gear is a visual alias, risk level enforced server-side |
| `agent_grants` | agent_id, capability_id, enabled, scope | Grant restricts, never overrides approval policy |
| `agent_runs` | id, quest_id, agent_id, connector, status, idempotency_key, started_at, ended_at, error_code | Immutable identity; one state machine; explicit transitions |
| `run_events` | id, run_id, sequence, event_type, timestamp, payload | Append only, timestamps and sequence ordered |
| `artifacts` | id, run_id, kind, storage_ref, summary, checksum, created_at | Provenance kept; durable storage, no blind trust |
| `approvals` | id, run_id, action_type, proposal_json, status, decided_at, decision_note | Explicit owner decision, never silently auto-approve external effect |
| `progress_events` | id, source_type, source_id, reward_type, awarded_at | Unique source ensures starlight cannot duplicate from retries |

## Semantic boundaries

- A **quest is not a run**. Tasks can be completed manually, can have zero or many agent runs, and may require revisions.
- An **agent is not a provider key**. Character profile, allowed capabilities, and connector setup are different concerns.
- A **tool grant is not an approval**. Grants bound available action classes; each high-impact action requires its own review.
- An **output is not accepted work**. Run finished → review pending → approved/revised; quest only completes after owner acceptance.
- A **Library item is canonical**. Creating a quest from a saved link adds an association; never copies the content into a second item.
- **Source capture vs AI enrichment** must be distinguishable. Store source metadata, capture time, enrichment time/model, and confidence or reason.

## Migration / seed notes

Seed Scout, Patch, Muse as agent templates with no live provider enabled; Sage and Pip may be recruited. Seed gear definitions in a migration or settings fixture. Do **not** seed real personal projects or agent credentials into production. Example fixture data is test-only and clearly labeled demo.

## Search contract

Search projects, quests, notes and saved items in one UI. Expose type, source, updated time, and destination link. Handle exact URL, case-insensitive title, tags, and note body. Provide filter for archived material and clear empty-result state.
