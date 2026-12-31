# DATA MODEL — Canonical content, tasks, quests, agents, and review

Use UUID/ULID identifiers, `created_at`/`updated_at` timestamps, owner ID (even if only one user), optimistic update/version column for editable records, and explicit foreign keys.

| Table/entity | Critical fields | Invariants |
|---|---|---|
| `projects` | id, name, description, state, next_action, last_decision, paused_at | State ∈ idea/exploring/active/paused/done/archived; no invented AI recap |
| `project_milestones` | id, project_id, title, rank, completed_at | Order fixed per project; completion tracked individually |
| Tasks (stored in `quests`) | id, project_id, quest_group_id, title, notes, status, archived_at, estimate_minutes, source_item_id | Stable IDs preserve canonical source, prerequisite, run and historical Weekly references. Archive is reversible and removes the Task’s direct membership from the current week. Daily retention removes unlinked archived Tasks after 30 days; those references protect a Task. Project and quest links are independently optional. |
| `quest_groups` | id, project_id, title, notes, version | Progress is derived from member tasks. A quest with zero tasks stays open. |
| Task prerequisites (stored in `quest_prerequisites`) | owner, task IDs, optional project audit reference, version | An owner-scoped acyclic graph spans the workspace. |
| Weekly membership | owner, civil Sunday, position, task ID or quest group ID | One canonical target per entry and a versioned, ordered list per Sunday–Saturday week. |
| `habits` | id, owner_key, request_id, title, weekdays, state, archived_at, version | A standalone routine domain. Habits are not Library content or tasks. Archive is reversible and retains check-in history. |
| `habit_check_ins` | id, owner_key, habit_id, check_in_date, completed, version | One date-only state per habit and day. The date uses the workspace's Sunday–Saturday boundary; check-ins never change task completion or This Week membership. |
| `content_items` | id, kind, title, original_url nullable, body, status, tags, captured_at, normalized_url nullable, original_body nullable | Snapshot the submitted body on first edit. Preserve the source URL and record ID through archive and restore. |
| `content_links` | item_id, target_type, target_id, relation | One item can appear in many projects; no duplicate source content |
| `note_relations` | id, owner_key, caller_id, import_id, source_item_id/version/checksum, occurrence_locator, raw_target/fragment/label, relation_type, target_item_id nullable, target_status, anchor_status, target_candidate_ids | Additive owner-scoped note graph. Exact authored references and canonical IDs survive archive/rename; unresolved rows never guess a target or expose filesystem paths. |
| Library tags | normalized labels in `content_items.tags` | Tags are user-authored. Save them with the item version. See ADR 0002 for shared tag records. |
| Review collections | `review_collections`, `review_collection_members`, and `review_collection_action_receipts` | Manual members retain canonical item IDs, order, and review decisions across removal and re-addition. |
| Movement Review | Review-kind Library item, manual collection membership, source checksum and occurrence, action receipts, conversion links, scoped assistant turns | The original remains separately addressable. An expired Review item can be removed with its private copy and assistant history while canonical outputs survive. |
| `library_item_previews` | item_id, source_url, final_url, title, excerpt, content_sha256, fetched_at, status | One bounded preview per canonical item. A failed fetch leaves the last successful excerpt available. |
| `library_discover_decisions` | item_id, decision, skipped_until | Keep clears one item from Discover. Skip has a server-side expiration. Both leave the saved item intact. |
| `agents` | id, name, role, template_id, purpose, instructions, specialties, enabled, default_harness_id | Generalist has an internal identity for new task runs. Historical rows preserve older attempts and specialized workflows. |
| `capabilities` | id, literal_name, visible_gear_name, risk_level | Gear is a visual alias, risk level enforced server-side |
| `agent_grants` | agent_id, capability_id, enabled | Current grants intersect with the attempt's saved scope and adapter policy |
| `agent_runs` | id, run_kind, quest_id, content_item_id, agent_id, adapter_id, model, harness_version, native_session_id, previous_run_id, scope, status, review_state, request_id, started_at, finished_at, cancellation_requested_at, error_message | Scope snapshots confirmed inputs, permissions, and the Generalist configuration fingerprint for new task runs. |
| `library_suggestions` | id, content_item_id, run_id, item_version, project_candidates, status, model, generated_at | Proposed edits and links remain separate until the owner applies a selection. |
| `run_events` | id, run_id, sequence, type, created_at, payload | Append-only, with allowlisted execution metadata and owner decisions |
| `run_artifacts` | id, run_id, body, checksum, created_at | One immutable text artifact per attempt |
| `run_approvals` | id, run_id, action, target, status, decided_at | Explicit owner decision for the simulation approval scenario |
| `worker_heartbeat` | id, status, checked_at, harnesses | Fresh adapter health and capability snapshot for assignment. No secrets |
| `progress_events` | id, source_type, source_id, reward_type, awarded_at | Unique source ensures starlight cannot duplicate from retries |

## Semantic boundaries

- A **quest is not a run**. Tasks can be completed manually, can have zero or many agent runs, and may require revisions.
- An **agent is not a provider key**. Character profile, allowed capabilities, and connector setup are different concerns.
- A **tool grant is not an approval**. Grants bound available action classes; each high-impact action requires its own review.
- An **output is not accepted work**. Run finished → review pending → approved/revised; quest only completes after owner acceptance.
- A **Library item is canonical**. Creating a quest from a saved link adds an association; never copies the content into a second item.
- A **note relation** preserves the authored reference, source version, and import provenance. The Library reads bounded forward and back links and allows the owner to select an active canonical target for an unresolved reference. A separate versioned receipt records the prior target and anchor state for Undo. The source text and import proofs retain their original form.
- **Source capture vs AI enrichment** must be distinguishable. Store source metadata, capture time, enrichment time/model, and confidence or reason.
- Run identity and runtime metadata remain separate. Task attempts retain the verified Generalist runner and model for review.
- **Native session IDs** are provider metadata, never canonical Momentum IDs. Store them for continuation and diagnostics only.

## Migration / seed notes

Migrations `0033_m17_coordinator_schema` and
`0034_m17_coordinator_apply_receipts` extend the owner-scoped assistant
request and run targets. The resolved scope captures approved source
references, versions and checksums. A run keeps its own immutable result.
Coordinator edits and acceptance are ordered events. One append-only apply
result records the selection, canonical workspace IDs, and replay checksum.
Use the operational database backup to recover Movement history.

Migration `0013_workstation_relay` adds workstation presence and delivery
records. A delivery references the canonical run and its current execution
fence. The worker takes verified events and the draft into the existing run
history. The relay clears the transferred snapshot and draft after delivery.

Seed Scout, Patch, Muse as agent templates with no live provider enabled; Sage and Pip may be recruited. Seed gear definitions in a migration or settings fixture. Do **not** seed real personal projects or agent credentials into production. Example fixture data is test-only and clearly labeled demo.

## Search contract

M1-03 groups saved notes and links with labeled sample projects and quests. Library results include type, source, updated time, and a detail URL. Search matches exact URLs and case-insensitive title, tag, and body text. Type, tag, and archive controls narrow the result set.


## People follow-up history

Migration \`0039_people_followups_privacy\` adds follow-up status, snooze and
completion fields to the current interaction and each historical version.
A \`person_follow_up_actions\` receipt binds a local owner, person and
interaction to a request ID, consecutive versions, the expected and
requested dates, the recorded workspace day, and the result checksum.
The first accepted request writes the next version and receipt before
advancing the projection in the same transaction. Exact retries read the
immutable result. See the [M25 architecture decision](docs/adr/m25-follow-ups-guide-and-recovery.md).

Weekly rollover writes one receipt per processed week, in the same transaction that appends carried memberships. Membership and review outcome history for earlier weeks stays available.

## Recurring tasks

| Record | Table | Key fields | Purpose |
| --- | --- | --- | --- |
| Recurring work | `recurring_tasks` | id, title, project_id, quest_group_id, civil schedule, state, last_satisfied_on, version | Independent scheduled record; at most one open occurrence; completing the occurrence waits for a schedule date after completion day. |
| Recurring occurrence | `recurring_task_occurrences` | id, recurring_task_id, occurrence_key, scheduled_on, due_on, state, completed_at, version | Separate history for due/complete states. Overdue dates coalesce into one open occurrence. |
| Recurring mutation receipt | `recurring_task_receipts` | owner_key, request_id, command, task_id, payload_hash, result_json | Idempotent create, update, and completion replay. |

Legacy quest-mode recurrence rows are copied into recurring_tasks with template
title and schedule. Existing recurrence occurrences, events, and generated
Quest rows stay intact and are linked through legacy_recurrence_id. Paused and
archived Task routines map to archived records. Project-mode recurrence rows
remain in the legacy planner.
