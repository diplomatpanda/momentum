import { sql } from "drizzle-orm";
import { getDb } from "../../lib/db/client";

export const runtime = "nodejs";

const requiredMigrations = [
  "0001_content_items",
  "0002_content_item_originals",
  "0003_content_item_tags",
  "0004_workspace",
  "0005_workspace_library",
  "0006_project_checkpoints",
  "0007_agents",
  "0008_agent_grants",
  "0009_agent_runs",
  "0010_harness_execution",
  "0011_library_enrichment",
  "0012_library_previews_discover",
  "0013_workstation_relay",
  "0014_library_search_trigrams",
  "0015_quest_prerequisites",
  "0016_media_attachments",
  "0017_weekly_shortlist",
  "0018_movement_assistant",
  "0019_quest_grouping",
  "0020_note_relations",
  "0021_people_identity",
  "0022_relevance_suggestions",
  "0023_workspace_templates",
  "0024_people_interactions",
  "0025_review_collections",
  "0026_synthetic_import_ledger",
  "0027_portfolio",
  "0028_recurrence",
  "0033_m17_coordinator_schema",
  "0034_m17_coordinator_apply_receipts",
  "0036_gallery_occurrences",
  "0038_generated_collection_persistence",
  "0039_people_followups_privacy",
  "0040_import_operation_proofs",
  "0041_reviewed_vault_import",
  "0042_movement_review",
  "0043_movement_review_assistant",
  "0044_project_resume_intent",
  "0045_task_prerequisites",
  "0046_quest_groups",
  "0047_weekly_work_items",
  "0048_project_hierarchy",
  "0049_library_note_subtypes",
  "0050_weekly_note_reviews",
  "0051_hq_migration",
  "0052_hq_graph",
  "0053_weekly_movement_review_bridge",
  "0054_task_archive",
  "0055_weekly_rollover",
  "0056_companion_default_harness",
  "0057_agent_prompts",
  "0058_note_relation_resolutions",
  "0059_workflow_prompt_catalog",
  "0060_native_source_provenance",
  "0061_scratch_conversion_undo",
  "0062_product_workflows",
  "0063_workflow_prompt_extensions",
  "0064_m17_live_scope_compatibility",
  "0065_offline_sync",
  "0066_image_storage_representations",
  "0067_attachment_upload_sessions",
  "0068_offline_operation_receipts",
  "0069_attachment_upload_wire_identity",
  "0070_m17_scope_restore_qualification",
  "0071_offline_restore_generation",
  "0072_scratch_task_receipt_provenance",
  "0073_crew_profiles_assets",
  "0074_generalist_run_identity",
  "0075_generalist_prompt",
  "0076_retire_library_metadata",
  "0077_workspace_assistant",
  "0078_sunday_week_boundary",
  "0079_habits",
  "0080_recurring_tasks",
];

export async function GET() {
  try {
    const { db } = getDb();
    const migration = await db.execute(sql`
      SELECT 1 FROM schema_migrations WHERE id IN (
        ${sql.join(
          requiredMigrations.map((id) => sql`${id}`),
          sql`, `,
        )}
      )
    `);
    await db.execute(
      sql`SELECT workflow_kind, payload, version FROM product_workflows LIMIT 0`,
    );
    await db.execute(
      sql`SELECT event_kind, subject_id FROM product_activity_events LIMIT 0`,
    );
    await db.execute(
      sql`SELECT verified, restored_at FROM verified_backup_receipts LIMIT 0`,
    );
    if (migration.length !== requiredMigrations.length)
      throw new Error("Required migrations are not applied");
    await db.execute(sql`
      SELECT owner_key, prompt_key, companion_id, body, version, updated_at FROM agent_prompts LIMIT 0
    `);
    await db.execute(sql`
      SELECT owner_key, prompt_key, companion_id, version, body, action FROM agent_prompt_history LIMIT 0
    `);
    await db.execute(
      sql`SELECT content_item_id, source_checksum FROM native_source_provenance LIMIT 0`,
    );
    await db.execute(sql`SELECT 1 FROM workspace_assistant_turns LIMIT 0`);
    await db.execute(
      sql`SELECT id, owner_key, request_id, title, weekdays, state, archived_at, version FROM habits LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, habit_id, check_in_date, completed, version FROM habit_check_ins LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, title, project_id, quest_group_id, legacy_recurrence_id,
        timezone, start_date, end_date, frequency, schedule_interval, weekdays, month_day,
        due_offset_days, state, archived_from_state, archived_at, last_satisfied_on, version
      FROM recurring_tasks LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, recurring_task_id, occurrence_key, scheduled_on, due_on,
        state, completed_at, version FROM recurring_task_occurrences LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, request_id, command, task_id, payload_hash, result_json
      FROM recurring_task_receipts LIMIT 0`,
    );
    await db.execute(
      sql`SELECT epoch, restore_generation FROM offline_sync_state LIMIT 0`,
    );
    await db.execute(
      sql`SELECT source_item_id, source_version, task_created FROM scratch_conversions LIMIT 0`,
    );
    await db.execute(sql`
      SELECT relation_id, resolved_version, prior_target_status, prior_anchor_status,
        prior_target_candidate_ids FROM note_relation_resolutions LIMIT 0
    `);
    await db.execute(sql`
      SELECT id, owner_key, mode, template_id, template_version, target_project_id,
        timezone, start_date, frequency, due_offset_days, state, version
      FROM recurrences LIMIT 0
    `);
    await db.execute(sql`
      SELECT id, owner_key, recurrence_id, occurrence_key, original_scheduled_on,
        effective_scheduled_on, effective_due_on, instance_project_id,
        instance_quest_id, state, version FROM recurrence_occurrences LIMIT 0
    `);
    await db.execute(sql`
      SELECT owner_key, request_id, command, payload_hash, normalized_payload, result_json
      FROM recurrence_receipts LIMIT 0
    `);
    await db.execute(sql`
      SELECT id, owner_key, recurrence_id, occurrence_id, request_id, event_type,
        recurrence_version, occurrence_version, template_id, template_version, details
      FROM recurrence_events LIMIT 0
    `);
    await db.execute(
      sql`SELECT owner_key, occurrence_key, content_item_id, source_version,
          source_checksum_sha256, occurrence_locator, source_position, raw_reference,
          raw_target, raw_fragment, raw_pipe, caption, alt_text, confirmed_width,
          status, attachment_id, created_at, updated_at FROM content_item_gallery_occurrences LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, body, original_url, original_body, tags, status, version FROM content_items LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, display_name, normalized_display_name, organization, contact_channels, notes, version, created_at, updated_at FROM people LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, person_id, alias, normalized_alias, source_item_id, source_item_version, created_at FROM person_aliases LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, person_id, field_name, field_key, source_item_id, source_item_version, source_locator, created_at FROM person_field_sources LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, person_id, version, display_name, normalized_display_name, organization, contact_channels, notes, aliases, recorded_at FROM person_versions LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, left_person_id, right_person_id, evidence, status, version, decided_at, created_at, updated_at FROM person_merge_candidates LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, candidate_id, request_id, from_status, to_status, candidate_version, decided_at FROM person_identity_decisions LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, request_payload_hash, person_id, occurred_at, summary, channel, follow_up_on, source_item_id, source_item_version, version, created_at, updated_at FROM person_interactions LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, interaction_id, version, occurred_at, summary, channel, follow_up_on, source_item_id, source_item_version, recorded_at FROM person_interaction_versions LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, interaction_id, field_name, field_key, source_item_id, source_item_version, source_locator, import_batch_key, recorded_at FROM person_interaction_sources LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, person_id, library_item_id, project_id, quest_id, version, removed_at, removed_request_id, created_at, updated_at FROM person_relationships LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, relationship_id, relationship_version, request_id, removed_at FROM person_relationship_removals LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, source_item_id, source_version, source_checksum, occurrence_locator, target_item_id, target_status, anchor_status, relation_status, retired_at, version FROM note_relations LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, signal_id, request_id, source_item_id, source_item_version, decision, evidence_fingerprint, cooldown_until, created_at, updated_at FROM discover_relevance_decisions LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, name, state, last_decision, next_action, checkpoint_at, priority, target_start_date, target_end_date, source_template_id, source_template_kind, source_template_version, version FROM projects LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, project_id, parent_quest_id, milestone_id, priority, target_start_date, target_end_date, source_template_id, source_template_kind, source_template_version, title, status, version FROM quests LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, project_id, quest_id, prerequisite_quest_id, removed_at, version FROM quest_prerequisites LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, project_id, legacy_root_task_id, version FROM quest_groups LIMIT 0`,
    );
    await db.execute(
      sql`SELECT quest_group_id, task_request_digest FROM quests LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, checksum_sha256, byte_size, state, staging_name FROM content_asset_blobs LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, content_item_id, source_key, checksum_sha256, position, version FROM content_item_attachments LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, week_start, version FROM weekly_weeks LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, week_start, quest_id, quest_group_id, position FROM weekly_quest_memberships LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, content_item_id, review_state, pending_token, review_due_on, version FROM note_features LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, review_item_id, review_enrollment_id, week_start, position, outcome, reason, request_id FROM note_review_outcomes LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, project_id, position, completed_at, version FROM project_milestones LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, project_id, event_type, payload FROM project_events LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, name, description, archived_at, version FROM project_areas LIMIT 0`,
    );
    await db.execute(
      sql`SELECT parent_project_id, area_id FROM projects LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, request_id, fingerprint, http_status, result_json FROM portfolio_batch_receipts LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, quest_id, sequence, event_type, payload, request_id FROM quest_events LIMIT 0`,
    );
    await db.execute(
      sql`SELECT epoch, restore_generation FROM offline_sync_state LIMIT 0`,
    );
    await db.execute(
      sql`SELECT source_item_id, archived_at FROM quests LIMIT 0`,
    );
    await db.execute(
      sql`SELECT project_id, item_id FROM project_library_items LIMIT 0`,
    );
    await db.execute(
      sql`SELECT quest_id, item_id FROM quest_library_items LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, name, description, version, created_at, updated_at FROM project_templates LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, project_template_id, title, notes, estimate_minutes, blocked_reason, position, version, created_at, updated_at FROM quest_templates LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, request_id, mode, project_template_id, quest_template_id, template_version, payload_hash, normalized_payload, target_project_id, target_project_version, project_id, quest_ids, created_at FROM template_apply_receipts LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, name, status, version,
        created_at, updated_at FROM review_collections LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, collection_id, item_id, position, item_version, item_status, member_status, origin, decision, decision_at, version FROM review_collection_members LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, request_id, collection_id, action, payload_hash, result, created_at FROM review_collection_action_receipts LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, source_kind, state, lease_fence, manifest_checksum FROM import_batches LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, batch_id, sequence, source_key, status, planned_fingerprint FROM import_ledger_entries LIMIT 0`,
    );
    await db.execute(
      sql`SELECT batch_id, checksum_sha256, lease_fence, state FROM import_blob_leases LIMIT 0`,
    );
    await db.execute(
      sql`SELECT batch_id, entry_id, sequence, operation, request_id, receipt_checksum FROM import_operation_receipts LIMIT 0`,
    );
    await db.execute(sql`
      SELECT 1 FROM import_apply_receipt_proofs LIMIT 0
    `);
    await db.execute(sql`
      SELECT 1 FROM import_rollback_authorizations LIMIT 0
    `);
    await db.execute(sql`
      SELECT 1 FROM import_rollback_receipt_proofs LIMIT 0
    `);
    const importGuards = await db.execute(sql`
      SELECT 1 FROM pg_trigger t JOIN (VALUES
        ('public.import_batches'::regclass, 'import_batches_reviewed_scope'),
        ('public.import_scope_reviews'::regclass, 'import_scope_reviews_immutable'),
        ('public.import_scope_revocations'::regclass, 'import_scope_revocations_immutable'),
        ('public.import_scope_revocations'::regclass, 'import_scope_revocations_lock'),
        ('public.import_scope_acceptances'::regclass, 'import_scope_acceptances_immutable'),
        ('public.import_scope_acceptances'::regclass, 'import_scope_acceptances_reconciled'),
        ('public.import_apply_receipt_proofs'::regclass, 'import_apply_receipt_proofs_append_only'),
        ('public.import_apply_receipt_proofs'::regclass, 'import_apply_receipt_proofs_validate_receipt'),
        ('public.import_rollback_authorizations'::regclass, 'import_rollback_authorizations_append_only'),
        ('public.import_rollback_receipt_proofs'::regclass, 'import_rollback_receipt_proofs_append_only'),
        ('public.import_rollback_receipt_proofs'::regclass, 'import_rollback_receipt_proofs_validate_receipt')
      ) AS required(table_id, trigger_name)
      ON t.tgrelid=required.table_id AND t.tgname=required.trigger_name
      WHERE t.tgenabled IN ('O', 'A') AND NOT t.tgisinternal
    `);
    if (importGuards.length !== 11)
      throw new Error("Import proof and approval guards are unavailable");
    await db.execute(
      sql`SELECT id, owner_key, template_id, name, role, purpose, instructions, specialties, default_harness_id, enabled, version, created_at, updated_at FROM agents LIMIT 0`,
    );
    await db.execute(
      sql`SELECT agent_id, capability_id, enabled FROM agent_grants LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, quest_id, agent_id, scope, status, review_state, next_step, version, adapter_id,
        native_session_id, model, harness_version, started_at, finished_at,
        cancellation_requested_at, cleanup_pending, execution_key, run_kind, content_item_id, assistant_request_id FROM agent_runs LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, request_id, kind, question, scope, fingerprint, destination, created_at, updated_at FROM assistant_requests LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, content_item_id, source_id, source_checksum, source_version
        FROM movement_review_items LIMIT 0`,
    );
    await db.execute(
      sql`SELECT owner_key, source_id, source_checksum, source_version, occurrence_key
        FROM movement_review_tombstones LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, review_item_id, assistant_request_id, run_id,
        request_id, item_version, item_checksum, created_at
        FROM movement_review_assistant_turns LIMIT 0`,
    );
    await db.execute(
      sql`SELECT content_item_id, run_id, item_version, status, generated_at, suggestion_json, version FROM library_suggestions LIMIT 0`,
    );
    await db.execute(
      sql`SELECT item_id, source_url, final_url, excerpt, status, content_sha256, fetched_at, request_id FROM library_item_previews LIMIT 0`,
    );
    await db.execute(
      sql`SELECT item_id, decision, skipped_until FROM library_discover_decisions LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, run_id, sequence, type, payload FROM run_events LIMIT 0`,
    );
    await db.execute(
      sql`SELECT run_id, body, checksum FROM run_artifacts LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, run_id, action, target, status FROM run_approvals LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, run_id, run_kind, proposal_version,
        immutable_artifact_checksum, selection_fingerprint, selected_item_ids,
        result, created_at FROM coordinator_apply_receipts LIMIT 0`,
    );
    await db.execute(
      sql`SELECT id, owner_key, request_id, run_id, run_kind,
        accepted_run_version, proposal_version, immutable_artifact_checksum,
        selection_fingerprint, approval_fingerprint, selected_item_ids,
        expected_items, result, result_checksum, created_at
        FROM coordinator_apply_results LIMIT 0`,
    );
    await db.execute(sql`
      SELECT owner_key, person_id, interaction_id, request_id, expected_version,
        resulting_version, calendar_on, payload_hash, result_checksum
      FROM person_follow_up_actions LIMIT 0
    `);
    const peopleGuards = await db.execute(sql`
      SELECT 1 FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled IN ('O', 'A') AND (
        (tgrelid = 'public.person_follow_up_actions'::regclass AND
          tgname IN ('person_follow_up_actions_validate',
            'person_follow_up_actions_no_update', 'person_follow_up_actions_no_delete'))
        OR (tgrelid = 'public.person_interactions'::regclass AND
          tgname = 'm25_legacy_follow_up_guard')
        OR (tgrelid = 'public.person_interaction_versions'::regclass AND
          tgname = 'm25_legacy_snapshot_follow_up_guard')
      )
    `);
    if (peopleGuards.length !== 5)
      throw new Error("People follow-up schema guards are unavailable");
    const movementGuards = await db.execute(sql`
      SELECT 1 FROM pg_trigger
      WHERE NOT tgisinternal AND tgenabled IN ('O', 'A') AND (
        (tgrelid = 'public.run_events'::regclass AND tgname = 'm17_coordinator_acceptance_event_guard')
        OR (tgrelid = 'public.agent_runs'::regclass AND tgname = 'm17_coordinator_accepted_run_guard')
        OR (tgrelid = 'public.coordinator_apply_results'::regclass
          AND tgname IN ('coordinator_apply_results_no_update', 'coordinator_apply_results_no_delete'))
      )
    `);
    if (movementGuards.length !== 4)
      throw new Error("Movement schema guards are unavailable");
    await db.execute(
      sql`SELECT id, checked_at, status, harnesses FROM worker_heartbeat LIMIT 0`,
    );
    await db.execute(
      sql`SELECT runner_id, adapters, last_seen_at FROM workstation_runners LIMIT 0`,
    );
    await db.execute(
      sql`SELECT request_id, run_id, execution_key, state, lease_expires_at FROM workstation_requests LIMIT 0`,
    );
    await db.execute(
      sql`SELECT request_id, sequence, event_type FROM workstation_events LIMIT 0`,
    );
    return Response.json({ status: "ok" });
  } catch {
    return Response.json(
      { status: "unavailable", error: "Database unavailable" },
      { status: 503 },
    );
  }
}
