import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  canonicalJson,
  exportSyntheticCompletionTrailFixture,
  exportSyntheticFixture,
  exportSyntheticGroupingFixture,
  exportSyntheticGroupingMediaFixture,
  exportSyntheticMediaFixture,
  exportSyntheticNoteRelationFixture,
} from "../scripts/m20-export.mjs";
import {
  buildRestorePlan,
  dryRunRestore,
  restoreToDisposable,
} from "../scripts/m20-restore.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");

async function tempDirectory() {
  return mkdtemp(join(tmpdir(), "momentum-m20-restore-"));
}

async function removeTaskPlanningSchema(sql) {
  const [applied] =
    await sql`SELECT id FROM schema_migrations WHERE id = '0047_weekly_work_items'`;
  if (!applied) return;
  await sql`ALTER TABLE weekly_quest_memberships
    DROP CONSTRAINT weekly_quest_memberships_pkey,
    DROP COLUMN quest_group_id,
    ALTER COLUMN quest_id SET NOT NULL,
    ADD PRIMARY KEY (owner_key, week_start, quest_id)`;
  await sql`DROP INDEX weekly_quest_memberships_task_idx`;
  await sql`ALTER TABLE quests
    DROP CONSTRAINT quests_legacy_parent_owner_fk,
    DROP CONSTRAINT quests_milestone_requires_project,
    DROP COLUMN quest_group_id,
    DROP COLUMN task_request_digest,
    ADD CONSTRAINT quests_parent_same_project_fk
      FOREIGN KEY (owner_key, project_id, parent_quest_id)
      REFERENCES quests (owner_key, project_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT quests_group_requires_project CHECK (
      project_id IS NOT NULL OR (parent_quest_id IS NULL AND milestone_id IS NULL)
    )`;
  await sql`DROP TABLE quest_groups`;
  await sql`DROP INDEX quest_prerequisites_owner_graph_idx`;
  await sql`ALTER TABLE quest_prerequisites ALTER COLUMN project_id SET NOT NULL`;
  await sql`DELETE FROM schema_migrations WHERE id IN (
    '0045_task_prerequisites', '0046_quest_groups', '0047_weekly_work_items'
  )`;
}

// Historical restore fixtures intentionally downgrade the current disposable
// database. Remove the additive offline/media/upload migrations as a unit so
// their triggers, foreign keys and representation columns cannot leak into an
// older exact-schema simulation.
async function removeOfflineSchema(sql) {
  await sql`DROP TABLE IF EXISTS recurring_task_receipts,
    recurring_task_occurrences, recurring_tasks CASCADE`;
  await sql`ALTER TABLE weekly_weeks
    DROP CONSTRAINT IF EXISTS weekly_weeks_sunday_start_ck`;
  await sql`ALTER TABLE weekly_rollover_receipts
    DROP CONSTRAINT IF EXISTS weekly_rollover_receipts_sunday_week_start_ck,
    DROP CONSTRAINT IF EXISTS weekly_rollover_receipts_sunday_previous_week_start_ck`;
  await sql`UPDATE weekly_quest_memberships SET week_start = week_start + 1`;
  await sql`UPDATE weekly_weeks SET week_start = week_start + 1`;
  await sql`UPDATE note_review_outcomes SET week_start = week_start + 1`;
  await sql`UPDATE weekly_rollover_receipts
    SET week_start = week_start + 1,
        previous_week_start = previous_week_start + 1`;
  await sql`ALTER TABLE weekly_weeks
    ADD CONSTRAINT weekly_weeks_check
      CHECK (EXTRACT(ISODOW FROM week_start) = 1)`;
  await sql`ALTER TABLE weekly_rollover_receipts
    ADD CONSTRAINT weekly_rollover_receipts_week_start_check
      CHECK (EXTRACT(ISODOW FROM week_start) = 1),
    ADD CONSTRAINT weekly_rollover_receipts_previous_week_start_check
      CHECK (EXTRACT(ISODOW FROM previous_week_start) = 1)`;
  // The latest disposable schema also carries the OpenCode generalist and
  // crew asset suffix. Historical restore fixtures must remove that suffix
  // before asserting an older exact migration/table set.
  await sql`DROP TABLE IF EXISTS crew_agent_assets, crew_assets CASCADE`;
  await sql`ALTER TABLE agents
    DROP COLUMN IF EXISTS profile_kind,
    DROP COLUMN IF EXISTS archived_at`;
  await sql`DELETE FROM agent_grants
    WHERE agent_id='c624e67d-92b4-4c11-b0c5-8f4a581847d5'`;
  await sql`DELETE FROM agents
    WHERE id='c624e67d-92b4-4c11-b0c5-8f4a581847d5'`;
  await sql`DROP FUNCTION IF EXISTS momentum_offline_sync_capture() CASCADE`;
  await sql`DROP TABLE IF EXISTS offline_operation_receipts CASCADE`;
  await sql`DROP TABLE IF EXISTS attachment_upload_sessions CASCADE`;
  await sql`DROP TABLE IF EXISTS offline_sync_bootstrap_records CASCADE`;
  await sql`DROP TABLE IF EXISTS offline_sync_bootstraps CASCADE`;
  await sql`DROP TABLE IF EXISTS offline_sync_changes CASCADE`;
  await sql`DROP TABLE IF EXISTS offline_sync_state CASCADE`;
  await sql`DROP TABLE IF EXISTS workspace_assistant_turns CASCADE`;
  await sql`DROP TABLE IF EXISTS habit_check_ins CASCADE`;
  await sql`DROP TABLE IF EXISTS habits CASCADE`;
  await sql`DROP INDEX IF EXISTS content_asset_blobs_storage_format_idx`;
  await sql`ALTER TABLE content_asset_blobs
    DROP CONSTRAINT IF EXISTS content_asset_blobs_stored_checksum_check,
    DROP CONSTRAINT IF EXISTS content_asset_blobs_stored_size_check,
    DROP CONSTRAINT IF EXISTS content_asset_blobs_original_media_type_check,
    DROP COLUMN IF EXISTS storage_format,
    DROP COLUMN IF EXISTS stored_checksum_sha256,
    DROP COLUMN IF EXISTS stored_byte_size,
    DROP COLUMN IF EXISTS original_media_type`;
  await sql`DELETE FROM schema_migrations WHERE id IN (
    '0065_offline_sync', '0066_image_storage_representations',
    '0067_attachment_upload_sessions', '0068_offline_operation_receipts',
    '0069_attachment_upload_wire_identity', '0070_m17_scope_restore_qualification',
    '0071_offline_restore_generation', '0072_scratch_task_receipt_provenance',
    '0073_crew_profiles_assets', '0074_generalist_run_identity',
    '0075_generalist_prompt', '0076_retire_library_metadata',
    '0077_workspace_assistant', '0078_sunday_week_boundary', '0079_habits',
    '0080_recurring_tasks'
  )`;
}

// The disposable destination is built from the current schema. Historical
// restore fixtures must remove the later HQ suffix before asserting an exact
// pre-HQ migration set; otherwise a 0019/0025 target is really a mixed schema.
async function removeHqSchema(sql) {
  await removeOfflineSchema(sql);
  await sql`DROP TABLE IF EXISTS product_activity_events,product_workflows,verified_backup_receipts,scratch_conversions,native_source_provenance,agent_prompt_history`;
  await sql`ALTER TABLE movement_review_sources DROP COLUMN IF EXISTS native_source_item_id`;
  await sql`DELETE FROM schema_migrations WHERE id IN ('0059_workflow_prompt_catalog','0060_native_source_provenance','0061_scratch_conversion_undo','0062_product_workflows','0063_workflow_prompt_extensions','0064_m17_live_scope_compatibility')`;
  await sql`DROP TABLE IF EXISTS note_relation_resolutions`;
  await sql`DELETE FROM schema_migrations WHERE id = '0058_note_relation_resolutions'`;
  await sql`DROP TABLE IF EXISTS agent_prompts`;
  await sql`DELETE FROM schema_migrations WHERE id = '0057_agent_prompts'`;
  await sql`ALTER TABLE agents DROP COLUMN IF EXISTS default_harness_id`;
  await sql`DELETE FROM schema_migrations WHERE id = '0056_companion_default_harness'`;
  await sql`DROP TABLE IF EXISTS weekly_rollover_receipts`;
  await sql`DELETE FROM schema_migrations WHERE id = '0055_weekly_rollover'`;
  await sql`ALTER TABLE quests DROP COLUMN IF EXISTS archived_at`;
  await sql`DELETE FROM schema_migrations WHERE id = '0054_task_archive'`;
  await sql`DROP INDEX IF EXISTS movement_review_items_canonical_source_idx`;
  await sql`DELETE FROM schema_migrations WHERE id = '0053_weekly_movement_review_bridge'`;

  await sql`DROP TABLE IF EXISTS hq_graph_migration_entries CASCADE`;
  await sql`DROP TABLE IF EXISTS hq_graph_migration_batches CASCADE`;
  await sql`DROP FUNCTION IF EXISTS hq_graph_migration_entries_immutable_identity()`;
  await sql`DELETE FROM schema_migrations WHERE id = '0052_hq_graph'`;

  await sql`DROP TABLE IF EXISTS hq_migration_effects CASCADE`;
  await sql`DROP TABLE IF EXISTS hq_migration_entries CASCADE`;
  await sql`DROP TABLE IF EXISTS hq_migration_batches CASCADE`;
  await sql`DROP FUNCTION IF EXISTS hq_migration_effects_identity()`;
  await sql`DROP FUNCTION IF EXISTS hq_migration_entries_immutable_identity()`;
  await sql`DELETE FROM schema_migrations WHERE id = '0051_hq_migration'`;

  await sql`DROP INDEX IF EXISTS note_review_outcomes_enrollment_idx`;
  await sql`DROP INDEX IF EXISTS note_review_outcomes_item_idx`;
  await sql`DROP INDEX IF EXISTS note_features_pending_idx`;
  await sql`DROP TABLE IF EXISTS note_review_outcomes CASCADE`;
  await sql`DROP TABLE IF EXISTS note_features CASCADE`;
  await sql`ALTER TABLE weekly_quest_memberships
    DROP CONSTRAINT IF EXISTS weekly_memberships_review_item_fk,
    DROP CONSTRAINT IF EXISTS weekly_quest_memberships_review_item_fk,
    DROP CONSTRAINT IF EXISTS weekly_quest_memberships_one_item_ck,
    DROP COLUMN IF EXISTS review_enrollment_id,
    DROP COLUMN IF EXISTS review_item_id`;
  await sql`DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='weekly_quest_memberships'
          AND column_name='quest_group_id'
      ) AND NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid='weekly_quest_memberships'::regclass
          AND conname='weekly_quest_memberships_one_item_ck'
      ) THEN
        ALTER TABLE weekly_quest_memberships
          ADD CONSTRAINT weekly_quest_memberships_one_item_ck
          CHECK ((quest_id IS NOT NULL) <> (quest_group_id IS NOT NULL));
      END IF;
    END
  $$`;
  await sql`DELETE FROM schema_migrations WHERE id = '0050_weekly_note_reviews'`;

  await sql`DROP FUNCTION IF EXISTS momentum_library_note_subtype(TEXT, TEXT[])`;
  await sql`DELETE FROM schema_migrations WHERE id = '0049_library_note_subtypes'`;

  await sql`DROP TRIGGER IF EXISTS projects_no_cycle ON projects`;
  await sql`DROP FUNCTION IF EXISTS momentum_projects_no_cycle()`;
  await sql`DROP INDEX IF EXISTS projects_parent_updated_idx`;
  await sql`DROP INDEX IF EXISTS projects_area_updated_idx`;
  await sql`ALTER TABLE projects
    DROP COLUMN IF EXISTS parent_project_id,
    DROP COLUMN IF EXISTS area_id`;
  await sql`DROP TABLE IF EXISTS project_areas CASCADE`;
  await sql`DELETE FROM schema_migrations WHERE id = '0048_project_hierarchy'`;
}

// The disposable database starts at the current schema. Historical M20
// profiles must remove the promoted M17 compatibility layer as well as its
// later tables, otherwise exact migration/table inventory checks see a
// reachable 0033/0034 schema in an intended pre-M17 target.
async function removeMovementCoordinatorSchema(sql) {
  await removeHqSchema(sql);
  await removeTaskPlanningSchema(sql);
  await sql`DROP TABLE IF EXISTS movement_review_assistant_turns CASCADE`;
  await sql`DROP TABLE IF EXISTS movement_review_tombstones CASCADE`;
  await sql`DROP TABLE IF EXISTS movement_review_conversions CASCADE`;
  await sql`DROP TABLE IF EXISTS movement_review_action_receipts CASCADE`;
  await sql`DROP TABLE IF EXISTS movement_review_items CASCADE`;
  await sql`DROP TABLE IF EXISTS movement_review_sources CASCADE`;
  await sql`DROP FUNCTION IF EXISTS reject_review_content_reference() CASCADE`;
  await sql`DROP FUNCTION IF EXISTS guard_movement_review_status() CASCADE`;
  await sql`DROP FUNCTION IF EXISTS guard_movement_review_membership() CASCADE`;
  await sql`DROP FUNCTION IF EXISTS guard_movement_review_inbox() CASCADE`;
  await sql`DELETE FROM schema_migrations
    WHERE id IN ('0042_movement_review','0043_movement_review_assistant','0044_project_resume_intent')`;
  await sql`ALTER TABLE projects DROP COLUMN IF EXISTS resume_quest_id`;
  await sql`ALTER TABLE content_items DROP CONSTRAINT IF EXISTS content_items_kind_check`;
  await sql`ALTER TABLE content_items ADD CONSTRAINT content_items_kind_check
    CHECK (kind IN ('Note', 'Link'))`;
  await sql`DROP TRIGGER IF EXISTS m17_coordinator_accepted_run_guard ON agent_runs`;
  await sql`DROP TRIGGER IF EXISTS m17_coordinator_acceptance_event_guard ON run_events`;
  await sql`DROP INDEX IF EXISTS agent_runs_open_live_assistant_idx`;
  await sql`DROP INDEX IF EXISTS agent_runs_open_coordinator_idx`;
  await sql`DROP TABLE IF EXISTS coordinator_apply_results`;
  await sql`DROP TABLE IF EXISTS coordinator_apply_receipts`;
  await sql`DROP FUNCTION IF EXISTS m17_coordinator_apply_results_append_only()`;
  await sql`ALTER TABLE agent_runs
    DROP CONSTRAINT IF EXISTS agent_runs_assistant_kind_fk,
    DROP CONSTRAINT IF EXISTS agent_runs_coordinator_shape_check,
    DROP CONSTRAINT IF EXISTS agent_runs_coordinator_scope_check,
    DROP CONSTRAINT IF EXISTS agent_runs_assistant_adapter_check`;
  await sql`ALTER TABLE agent_runs
    DROP CONSTRAINT IF EXISTS agent_runs_owner_id_kind_key CASCADE`;
  await sql`ALTER TABLE agent_runs
    DROP COLUMN IF EXISTS assistant_request_kind CASCADE`;
  await sql`ALTER TABLE assistant_requests
    DROP CONSTRAINT IF EXISTS assistant_requests_destination_kind_check,
    DROP CONSTRAINT IF EXISTS assistant_requests_movement_scope_check,
    DROP CONSTRAINT IF EXISTS assistant_requests_coordinator_scope_check,
    DROP CONSTRAINT IF EXISTS assistant_requests_owner_id_kind_key,
    DROP CONSTRAINT IF EXISTS assistant_requests_kind_check,
    DROP CONSTRAINT IF EXISTS assistant_requests_destination_check`;
  await sql`ALTER TABLE assistant_requests
    ADD CONSTRAINT assistant_requests_kind_check CHECK (kind = 'guide'),
    ADD CONSTRAINT assistant_requests_destination_check CHECK (destination = 'mock')`;
  await sql`ALTER TABLE agent_runs
    DROP CONSTRAINT IF EXISTS agent_runs_run_kind_check,
    DROP CONSTRAINT IF EXISTS agent_runs_kind_target_check`;
  await sql`ALTER TABLE agent_runs
    ADD CONSTRAINT agent_runs_run_kind_check CHECK (
      run_kind IN ('quest', 'library_enrichment', 'assistant_guide')
    ),
    ADD CONSTRAINT agent_runs_kind_target_check CHECK (
      (run_kind = 'quest' AND quest_id IS NOT NULL AND content_item_id IS NULL AND assistant_request_id IS NULL)
      OR (run_kind = 'library_enrichment' AND quest_id IS NULL AND content_item_id IS NOT NULL AND assistant_request_id IS NULL)
      OR (run_kind = 'assistant_guide' AND quest_id IS NULL AND content_item_id IS NULL AND assistant_request_id IS NOT NULL)
    )`;
  await sql`DROP FUNCTION IF EXISTS m17_guard_coordinator_accepted_run()`;
  await sql`DROP FUNCTION IF EXISTS m17_guard_coordinator_acceptance_event()`;
  await sql`DROP FUNCTION IF EXISTS m17_movement_scope_valid(jsonb, text)`;
  await sql`DROP FUNCTION IF EXISTS m17_coordinator_scope_valid(jsonb, boolean)`;
  await sql`DELETE FROM schema_migrations
    WHERE id IN ('0033_m17_coordinator_schema', '0034_m17_coordinator_apply_receipts')`;
}

async function removeLedgerSchema(sql) {
  await sql`DROP TRIGGER IF EXISTS import_batches_reviewed_scope ON import_batches`;
  await sql`DROP TABLE IF EXISTS import_scope_acceptances, import_scope_revocations, import_scope_reviews`;
  await sql`DROP FUNCTION IF EXISTS require_reviewed_import_scope()`;
  await sql`DROP FUNCTION IF EXISTS require_reconcilable_import_scope()`;
  await sql`DROP FUNCTION IF EXISTS lock_import_scope_for_revocation()`;
  await sql`DROP FUNCTION IF EXISTS prevent_import_scope_mutation()`;
  await sql`DROP TABLE IF EXISTS import_rollback_receipt_proofs, import_rollback_authorizations, import_apply_receipt_proofs`;
  await sql`DROP FUNCTION IF EXISTS momentum_validate_import_apply_receipt_proof()`;
  await sql`DROP FUNCTION IF EXISTS momentum_validate_import_rollback_receipt_proof()`;
  await sql`DROP FUNCTION IF EXISTS momentum_reject_import_apply_proof_mutation()`;
  await sql`DROP FUNCTION IF EXISTS momentum_reject_import_rollback_authorization_mutation()`;
  await sql`DROP FUNCTION IF EXISTS momentum_reject_import_rollback_receipt_proof_mutation()`;
  await sql`DELETE FROM schema_migrations WHERE id IN ('0040_import_operation_proofs','0041_reviewed_vault_import')`;
  await removeMovementCoordinatorSchema(sql);
  await sql`DROP TABLE IF EXISTS review_collection_refresh_proofs CASCADE`;
  await sql`DROP FUNCTION IF EXISTS reject_review_collection_refresh_proof_change()`;
  await sql`ALTER TABLE review_collection_action_receipts
    DROP CONSTRAINT IF EXISTS review_collection_receipts_proof_identity_unique,
    DROP CONSTRAINT IF EXISTS review_collection_action_receipts_action_check`;
  await sql`ALTER TABLE review_collection_action_receipts
    ADD CONSTRAINT review_collection_action_receipts_action_check CHECK (
      action IN ('create', 'add', 'remove', 'reorder', 'decision', 'archive', 'restore')
    )`;
  await sql`ALTER TABLE review_collection_members DROP COLUMN IF EXISTS origin`;
  await sql`ALTER TABLE review_collections
    DROP CONSTRAINT IF EXISTS review_collections_generated_definition_ck,
    DROP COLUMN IF EXISTS generated_definition,
    DROP COLUMN IF EXISTS generated_filter_fingerprint,
    DROP COLUMN IF EXISTS generated_source_evidence,
    DROP COLUMN IF EXISTS generated_source_evidence_checksum,
    DROP COLUMN IF EXISTS generated_preview_fingerprint,
    DROP COLUMN IF EXISTS generated_refreshed_at`;
  await sql`DROP INDEX IF EXISTS content_items_review_stage_idx`;
  await sql`ALTER TABLE content_items
    DROP COLUMN IF EXISTS review_stage,
    DROP COLUMN IF EXISTS review_priority`;
  await sql`DELETE FROM schema_migrations WHERE id = '0038_generated_collection_persistence'`;
  await sql`ALTER TABLE projects
    DROP COLUMN IF EXISTS recurrence_id,
    DROP COLUMN IF EXISTS recurrence_occurrence_key,
    DROP COLUMN IF EXISTS recurrence_generated_request_id`;
  await sql`ALTER TABLE quests
    DROP COLUMN IF EXISTS recurrence_id,
    DROP COLUMN IF EXISTS recurrence_occurrence_key,
    DROP COLUMN IF EXISTS recurrence_generated_request_id`;
  await sql`DROP TABLE IF EXISTS recurrence_events`;
  await sql`DROP TABLE IF EXISTS recurrence_receipts`;
  await sql`DROP TABLE IF EXISTS recurrence_occurrences`;
  await sql`DROP TABLE IF EXISTS recurrences`;
  await sql`DELETE FROM schema_migrations WHERE id = '0028_recurrence'`;
  await sql`DROP TABLE IF EXISTS content_item_gallery_occurrences`;
  await sql`ALTER TABLE content_item_attachments DROP CONSTRAINT IF EXISTS content_item_attachments_owner_item_id_unique`;
  await sql`DELETE FROM schema_migrations WHERE id = '0036_gallery_occurrences'`;
  await sql`DROP TABLE IF EXISTS quest_events`;
  await sql`DROP TABLE IF EXISTS portfolio_batch_receipts`;
  await sql`DROP INDEX IF EXISTS projects_portfolio_order_idx`;
  await sql`DROP INDEX IF EXISTS quests_portfolio_order_idx`;
  await sql`ALTER TABLE projects
    DROP CONSTRAINT IF EXISTS projects_priority_check,
    DROP CONSTRAINT IF EXISTS projects_target_window_check,
    DROP COLUMN IF EXISTS priority,
    DROP COLUMN IF EXISTS target_start_date,
    DROP COLUMN IF EXISTS target_end_date`;
  await sql`ALTER TABLE quests
    DROP CONSTRAINT IF EXISTS quests_priority_check,
    DROP CONSTRAINT IF EXISTS quests_target_window_check,
    DROP COLUMN IF EXISTS priority,
    DROP COLUMN IF EXISTS target_start_date,
    DROP COLUMN IF EXISTS target_end_date`;
  await sql`DELETE FROM schema_migrations WHERE id = '0027_portfolio'`;
  await sql`DROP TABLE IF EXISTS import_operation_receipts`;
  await sql`DROP TABLE IF EXISTS import_blob_leases`;
  await sql`DROP TABLE IF EXISTS import_ledger_entries`;
  await sql`DROP TABLE IF EXISTS import_batches`;
  await sql`DELETE FROM schema_migrations WHERE id = '0026_synthetic_import_ledger'`;
}

async function removeCollectionsSchema(sql) {
  await removePeopleFollowUpSchema(sql);
  await removeLedgerSchema(sql);
  await sql`DROP TABLE IF EXISTS review_collection_action_receipts`;
  await sql`DROP TABLE IF EXISTS review_collection_members`;
  await sql`DROP TABLE IF EXISTS review_collections`;
  await sql`ALTER TABLE content_items DROP CONSTRAINT IF EXISTS content_items_owner_id_unique`;
  await sql`DELETE FROM schema_migrations WHERE id = '0025_review_collections'`;
}

async function removeTemplateSchema(sql) {
  await sql`DROP TABLE IF EXISTS template_apply_receipts`;
  await sql`DROP TABLE IF EXISTS quest_templates`;
  await sql`DROP TABLE IF EXISTS project_templates`;
  await sql`DROP INDEX IF EXISTS projects_owner_id_uq`;
  await sql`DROP INDEX IF EXISTS quests_owner_id_uq`;
  await sql`ALTER TABLE projects
    DROP CONSTRAINT IF EXISTS projects_source_template_kind_ck,
    DROP CONSTRAINT IF EXISTS projects_source_template_version_ck,
    DROP COLUMN IF EXISTS source_template_id,
    DROP COLUMN IF EXISTS source_template_kind,
    DROP COLUMN IF EXISTS source_template_version`;
  await sql`ALTER TABLE quests
    DROP CONSTRAINT IF EXISTS quests_source_template_kind_ck,
    DROP CONSTRAINT IF EXISTS quests_source_template_version_ck,
    DROP COLUMN IF EXISTS source_template_id,
    DROP COLUMN IF EXISTS source_template_kind,
    DROP COLUMN IF EXISTS source_template_version`;
  await sql`DELETE FROM schema_migrations WHERE id = '0023_workspace_templates'`;
}

async function removePeopleFollowUpSchema(sql) {
  await sql`DROP TABLE IF EXISTS person_follow_up_actions CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_validate_follow_up_action() CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_follow_up_actions_append_only() CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_preserve_legacy_snapshot_follow_up() CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_guard_legacy_follow_up_write() CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_follow_up_snapshot_checksum(
    TEXT, UUID, UUID, INTEGER, TIMESTAMPTZ, TEXT, TEXT, DATE, TEXT, DATE,
    TIMESTAMPTZ, UUID, INTEGER
  ) CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_follow_up_checksum_text(TEXT) CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_follow_up_date(TIMESTAMPTZ, TEXT) CASCADE`;
  await sql`DROP FUNCTION IF EXISTS m25_is_follow_up_writer() CASCADE`;
  await sql`ALTER TABLE person_interactions
    DROP CONSTRAINT IF EXISTS person_interactions_follow_up_state_ck,
    DROP CONSTRAINT IF EXISTS person_interactions_owner_person_id_uq,
    DROP COLUMN IF EXISTS follow_up_status,
    DROP COLUMN IF EXISTS follow_up_snoozed_until,
    DROP COLUMN IF EXISTS follow_up_completed_at`;
  await sql`ALTER TABLE person_interaction_versions
    DROP CONSTRAINT IF EXISTS person_interaction_versions_follow_up_state_ck,
    DROP CONSTRAINT IF EXISTS person_interaction_versions_owner_interaction_version_uq,
    DROP COLUMN IF EXISTS follow_up_status,
    DROP COLUMN IF EXISTS follow_up_snoozed_until,
    DROP COLUMN IF EXISTS follow_up_completed_at`;
  await sql`ALTER TABLE people DROP CONSTRAINT IF EXISTS people_owner_id_uq`;
  await sql`ALTER TABLE agent_grants
    DROP CONSTRAINT IF EXISTS agent_grants_capability_id_check`;
  await sql`ALTER TABLE agent_grants ADD CONSTRAINT agent_grants_capability_id_check CHECK (
    capability_id IN (
      'web_research', 'read_library', 'write_draft', 'code_workspace',
      'browser', 'external_action'
    )
  )`;
  await sql`DELETE FROM schema_migrations WHERE id = '0039_people_followups_privacy'`;
}

async function removeRelevanceSchema(sql) {
  await removeCollectionsSchema(sql);
  await sql`DROP TABLE IF EXISTS person_relationship_removals`;
  await sql`DROP TABLE IF EXISTS person_relationships`;
  await sql`DROP TABLE IF EXISTS person_interaction_sources`;
  await sql`DROP TABLE IF EXISTS person_interaction_versions`;
  await sql`DROP TABLE IF EXISTS person_interactions`;
  await sql`DELETE FROM schema_migrations WHERE id = '0024_people_interactions'`;
  await removeTemplateSchema(sql);
  await sql`DROP TABLE discover_relevance_decisions`;
  await sql`DELETE FROM schema_migrations WHERE id = '0022_relevance_suggestions'`;
}

async function removePeopleSchema(sql) {
  await sql.begin(async (tx) => {
    await removeRelevanceSchema(tx);
    await tx`
      DROP TABLE person_identity_decisions, person_merge_candidates,
        person_versions, person_field_sources, person_aliases, people
    `;
    await tx`DELETE FROM schema_migrations WHERE id = '0021_people_identity'`;
  });
}

async function rewriteRecords(bundle, rows, manifestPatch = () => {}) {
  const bytes = Buffer.from(
    rows.map((row) => canonicalJson(row)).join("\n") + "\n",
    "utf8",
  );
  await writeFile(join(bundle, "records.jsonl"), bytes);
  const manifestPath = join(bundle, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.recordsSha256 = digest(bytes);
  manifestPatch(manifest);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

async function writeMixedMediaBundle(bundle, exportFixture) {
  await exportFixture(bundle, {
    generatedAt: "2026-01-01T00:00:00.000Z",
  });
  const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  const attachment = rows.find((row) => row.type === "attachment");
  const artifact = rows.find((row) => row.type === "artifact");
  assert.ok(attachment);
  assert.ok(artifact);
  attachment.record.sourceRefs.push({
    type: "artifact",
    id: artifact.id,
    field: "supportingFile",
  });
  for (const row of rows)
    row.recordSha256 = digest(
      canonicalJson({ type: row.type, id: row.id, record: row.record }),
    );
  await rewriteRecords(bundle, rows, (manifest) => {
    manifest.attachments = rows
      .filter((row) => row.type === "attachment")
      .map((row) => row.record);
  });
  return attachment;
}

test("dry-run builds the bounded synthetic restore plan without DATABASE_URL or attachment writes", async () => {
  const root = await tempDirectory();
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "must-not-be-read";
  try {
    const bundle = join(root, "bundle");
    await exportSyntheticFixture(bundle);
    const plan = await buildRestorePlan(bundle);
    assert.equal(
      plan.orderedRows.some((row) => row.type === "attachment"),
      false,
    );
    assert.equal(plan.pendingAttachments.length, 1);
    assert.equal(
      plan.pendingAttachments[0].status,
      "pending_m24_attachment_contract",
    );
    assert.equal(
      plan.orderedRows.some((row) => row.type === "quest_prerequisite"),
      true,
    );
    assert.equal(
      plan.orderedRows.some((row) => row.type === "run_event"),
      true,
    );
    const acceptedArtifact = plan.rows.find(
      (row) => row.type === "artifact" && row.id.endsWith("00b"),
    );
    assert.equal(
      acceptedArtifact.record.provenance.citations[0].marker,
      "[SOURCE 1]",
    );
    assert.equal(
      acceptedArtifact.record.provenance.unknownMarkers[0],
      "[source 9]",
    );
    const dryRun = await dryRunRestore(bundle);
    assert.equal(dryRun.mode, "dry_run");
    assert.deepEqual(dryRun.restoreOrder.slice(0, 4), [
      "content_item",
      "project",
      "quest_group",
      "milestone",
    ]);
    assert.equal(dryRun.pendingAttachments.length, 1);
    assert.equal(
      (await readFile(join(bundle, "manifest.json"), "utf8")).length > 0,
      true,
    );
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("dry-run rejects an unsupported schema before any destination work", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "unsupported");
    await exportSyntheticFixture(bundle);
    const manifestPath = join(bundle, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.schemaVersion = 999;
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    await assert.rejects(
      () => dryRunRestore(bundle),
      /unsupported manifest contract/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("completion trail restore plan preserves immutable payload and legacy event", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "completion-trail");
    await exportSyntheticCompletionTrailFixture(bundle);
    const plan = await buildRestorePlan(bundle);
    const events = plan.rows.filter((row) => row.type === "project_event");
    assert.equal(events.length, 5);
    const legacy = events.find(
      (row) =>
        row.record.eventType === "milestone_updated" &&
        !Object.hasOwn(row.record.payload, "completionTrail"),
    );
    assert.ok(legacy);
    const completion = events.find((row) =>
      Object.hasOwn(row.record.payload, "completionTrail"),
    );
    assert.ok(completion);
    assert.equal(
      completion.record.payload.completionTrail.completionEventId,
      completion.id,
    );
    const dryRun = await dryRunRestore(bundle);
    assert.equal(dryRun.mode, "dry_run");
    assert.equal(dryRun.counts.project_event, 5);
    assert.deepEqual(
      plan.orderedRows
        .filter((row) => row.type === "project_event")
        .map((row) => row.record.eventType),
      [
        "project_created",
        "checkpoint_saved",
        "milestone_updated",
        "run_accepted",
        "milestone_updated",
      ],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("composed v3 completion trail plan preserves grouping, media, relations, and regroup divergence", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "completion-v3");
    await exportSyntheticCompletionTrailFixture(bundle, {
      grouping: true,
      media: true,
      noteRelations: true,
      regroup: true,
    });
    const plan = await buildRestorePlan(bundle);
    assert.equal(plan.manifest.schemaVersion, 3);
    assert.equal(plan.grouping, true);
    assert.equal(plan.noteRelations, true);
    assert.equal(plan.pendingAttachments.length, 3);
    assert.equal(plan.mediaAttachments.length, 3);
    const trailEvent = plan.rows.find(
      (row) =>
        row.type === "project_event" &&
        Object.hasOwn(row.record.payload, "completionTrail"),
    );
    assert.equal(
      trailEvent.record.payload.completionTrail.quests[0].membership
        .milestoneId,
      "00000000-0000-4000-8000-000000000003",
    );
    const currentQuest = plan.rows.find(
      (row) =>
        row.type === "quest" &&
        row.id === "00000000-0000-4000-8000-000000000004",
    );
    assert.equal(
      currentQuest.record.milestoneId,
      "00000000-0000-4000-8000-000000000017",
    );
    assert.equal(
      plan.rows.filter((row) => row.type === "note_relation").length,
      4,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  "mixed M24 media refs in v2 and v3 fail before asset or row creation",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const formats = [
      ["v2", exportSyntheticMediaFixture],
      [
        "v3",
        (bundle, options) =>
          exportSyntheticNoteRelationFixture(bundle, {
            ...options,
            media: true,
          }),
      ],
    ];
    const root = await tempDirectory();
    try {
      for (const [label, exportFixture] of formats) {
        const bundle = join(root, `mixed-${label}`);
        const assetRoot = join(root, `managed-assets-${label}`);
        const attachment = await writeMixedMediaBundle(bundle, exportFixture);
        await withDisposableDatabase(
          `momentum_m20_mixed_${label}`,
          async (database) => {
            const plan = await buildRestorePlan(bundle);
            assert.equal(plan.unsupportedMediaAttachments.length, 1);
            assert.deepEqual(plan.unsupportedMediaAttachments[0], {
              id: attachment.id,
              sourceRefs: attachment.record.sourceRefs,
              status: "unsupported_m24_media_source_refs",
              reason:
                "media source references include provenance that the current destination schema cannot persist losslessly",
            });
            const dryRun = await dryRunRestore(bundle);
            assert.equal(dryRun.unsupportedMediaAttachments.length, 1);
            await assert.rejects(
              () =>
                restoreToDisposable({
                  sandbox: database.restoreSandbox,
                  bundleDirectory: bundle,
                  disposable: true,
                  assetRoot,
                }),
              new RegExp(
                `unsupported M24 media source references.*${attachment.id}`,
              ),
            );
            await assert.rejects(
              () => readFile(assetRoot),
              /ENOENT|directory/i,
            );
            const [counts] = await database.sql`
              SELECT
                (SELECT count(*) FROM content_item_attachments) AS media_attachments,
                (SELECT count(*) FROM content_asset_blobs) AS media_blobs
            `;
            assert.deepEqual(
              Object.fromEntries(
                Object.entries(counts).map(([key, value]) => [
                  key,
                  Number(value),
                ]),
              ),
              { media_attachments: 0, media_blobs: 0 },
            );
          },
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("M24 media validation rejects duplicate and distinct multiple content refs", async () => {
  const cases = [
    ["duplicate-occurrence", (ref) => [ref, { ...ref }]],
    [
      "distinct-content-items",
      (ref) => [
        ref,
        {
          type: "content_item",
          id: "00000000-0000-4000-8000-000000000031",
          field: ref.field,
        },
      ],
    ],
  ];
  for (const [name, sourceRefs] of cases) {
    const root = await tempDirectory();
    try {
      const bundle = join(root, name);
      await exportSyntheticNoteRelationFixture(bundle, { media: true });
      const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const attachment = rows.find((row) => row.type === "attachment");
      assert.ok(attachment);
      attachment.record.sourceRefs = sourceRefs(
        attachment.record.sourceRefs[0],
      );
      for (const row of rows)
        row.recordSha256 = digest(
          canonicalJson({ type: row.type, id: row.id, record: row.record }),
        );
      await rewriteRecords(bundle, rows, (manifest) => {
        manifest.attachments = rows
          .filter((row) => row.type === "attachment")
          .map((row) => row.record);
      });
      if (name === "duplicate-occurrence") {
        await assert.rejects(
          () => buildRestorePlan(bundle),
          /duplicate media attachment source key/,
        );
      } else {
        const plan = await buildRestorePlan(bundle);
        assert.equal(plan.unsupportedMediaAttachments.length, 1);
        assert.deepEqual(
          plan.unsupportedMediaAttachments[0].sourceRefs,
          attachment.record.sourceRefs,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test(
  "disposable restore preserves missing trail references and marks unavailable links",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    const bundle = join(root, "missing-trail-references");
    const assetRoot = join(root, "managed-assets");
    try {
      await exportSyntheticCompletionTrailFixture(bundle, {
        grouping: true,
        media: true,
      });
      const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const completion = rows.find(
        (row) =>
          row.type === "project_event" &&
          Object.hasOwn(row.record.payload, "completionTrail"),
      );
      assert.ok(completion);
      const trail = completion.record.payload.completionTrail;
      const [quest] = trail.quests;
      const missingId = (suffix) =>
        `00000000-0000-4000-8000-000000000${suffix}`;
      quest.completionEventId = missingId("901");
      quest.decisions[0].eventId = missingId("902");
      quest.provenance.sourceIds = [missingId("903")];
      const missingRun = missingId("904");
      trail.quests.push({
        ...structuredClone(quest),
        id: missingId("905"),
        completionEventId: missingId("906"),
        decisions: [
          {
            ...quest.decisions[0],
            eventId: missingId("907"),
            runId: missingRun,
          },
        ],
        acceptedArtifact: { ...quest.acceptedArtifact, runId: missingRun },
      });
      const acceptedRunId = trail.quests[0].acceptedArtifact.runId;
      const omittedArtifact = rows.find(
        (row) => row.type === "artifact" && row.record.runId === acceptedRunId,
      );
      assert.ok(omittedArtifact);
      const nextRows = rows
        .filter((row) => row !== omittedArtifact)
        .map((row) => {
          if (row.type === "attachment")
            row.record.sourceRefs = row.record.sourceRefs.filter(
              (ref) => ref.type !== "artifact",
            );
          row.recordSha256 = digest(
            canonicalJson({ type: row.type, id: row.id, record: row.record }),
          );
          return row;
        });
      await rewriteRecords(bundle, nextRows, (manifest) => {
        manifest.recordCounts.artifact -= 1;
        for (const attachment of manifest.attachments)
          attachment.sourceRefs = attachment.sourceRefs.filter(
            (ref) => ref.type !== "artifact",
          );
      });

      await withDisposableDatabase(
        "momentum_m20_missing_trail",
        async (database) => {
          const restored = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
            assetRoot,
          });
          assert.equal(restored.mode, "restored");
          const [event] = await database.sql`
            SELECT payload FROM project_events
            WHERE id = ${completion.id}
          `;
          assert.deepEqual(event.payload.completionTrail, trail);
          const [artifactState] = await database.sql`
            SELECT count(*) AS count FROM run_artifacts
            WHERE run_id = ${acceptedRunId}
          `;
          assert.equal(Number(artifactState.count), 0);

          const { createJiti } = await import("jiti");
          const jiti = createJiti(import.meta.url, {
            interopDefault: false,
            alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
          });
          const { readMilestoneCompletionTrail } = await jiti.import(
            "../lib/db/completion-trail.ts",
          );
          const records = await readMilestoneCompletionTrail(
            trail.project.id,
            trail.milestoneId,
            database.sql,
          );
          const read = records.find(({ eventId }) => eventId === completion.id);
          assert.deepEqual(read.trail, trail);
          assert.equal(
            read.evidence.quests[missingId("905")].status,
            "unavailable",
          );
          assert.equal(read.evidence.runs[missingRun].status, "unavailable");
          assert.equal(read.evidence.runs[acceptedRunId].status, "available");
          assert.equal(
            read.evidence.artifacts[acceptedRunId].status,
            "unavailable",
          );
          assert.equal(
            read.evidence.provenance[missingId("903")].status,
            "unavailable",
          );
        },
        { resources: [] },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("media dry-run preserves gallery order, captions, duplicate references, and does not provision bytes", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "media");
    const assetRoot = join(root, "managed-assets");
    await exportSyntheticMediaFixture(bundle);
    const plan = await buildRestorePlan(bundle);
    assert.deepEqual(
      plan.mediaAttachments.map((row) => [
        row.record.position,
        row.record.sourceKey,
      ]),
      [
        [0, "note:synthetic-gallery:0"],
        [1, "note:synthetic-gallery:1"],
        [2, "note:synthetic-gallery:2"],
      ],
    );
    assert.equal(
      plan.mediaAttachments[0].record.caption,
      "A caption with <special> & characters",
    );
    assert.equal(
      plan.mediaAttachments[0].record.checksumSha256,
      plan.mediaAttachments[2].record.checksumSha256,
    );
    const dryRun = await dryRunRestore(bundle);
    assert.equal(dryRun.mediaAttachments.length, 3);
    await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("grouping codec preserves parent and milestone fields in dependency order", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "grouping");
    await exportSyntheticGroupingFixture(bundle);
    const plan = await buildRestorePlan(bundle);
    const quests = plan.orderedRows.filter((row) => row.type === "quest");
    assert.equal(plan.grouping, true);
    assert.equal(quests[0].record.parentQuestId, null);
    assert.equal(quests[1].record.parentQuestId, quests[0].id);
    assert.equal(
      quests[1].record.milestoneId,
      "00000000-0000-4000-8000-000000000003",
    );
    const dryRun = await dryRunRestore(bundle);
    assert.equal(dryRun.grouping, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("combined grouping media fixture proves both projections before restore", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "grouping-media");
    await exportSyntheticGroupingMediaFixture(bundle, {
      generatedAt: "2026-01-01T00:00:00.000Z",
    });
    const plan = await buildRestorePlan(bundle);
    const quests = plan.orderedRows.filter((row) => row.type === "quest");
    assert.equal(plan.grouping, true);
    assert.equal(quests.length, 2);
    assert.equal(quests[0].record.parentQuestId, null);
    assert.equal(quests[1].record.parentQuestId, quests[0].id);
    assert.equal(plan.mediaAttachments.length, 3);
    assert.deepEqual(
      plan.mediaAttachments.map((row) => row.record.position),
      [0, 1, 2],
    );
    assert.equal(
      new Set(plan.mediaAttachments.map((row) => row.record.checksumSha256))
        .size,
      2,
    );
    assert.ok(
      plan.mediaAttachments.every(
        (row) =>
          /^[a-f0-9]{64}$/.test(row.record.checksumSha256) &&
          row.record.byteSize > 0 &&
          row.record.sourceRefs.some((ref) => ref.type === "content_item"),
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("v3 note relation fixture is deterministic and preserves raw states", async () => {
  const root = await tempDirectory();
  try {
    const firstBundle = join(root, "relations-first");
    const secondBundle = join(root, "relations-second");
    const options = { generatedAt: "2026-01-01T00:00:00.000Z" };
    await exportSyntheticNoteRelationFixture(firstBundle, options);
    await exportSyntheticNoteRelationFixture(secondBundle, options);
    assert.equal(
      await readFile(join(firstBundle, "records.jsonl"), "utf8"),
      await readFile(join(secondBundle, "records.jsonl"), "utf8"),
    );
    const firstManifest = JSON.parse(
      await readFile(join(firstBundle, "manifest.json"), "utf8"),
    );
    assert.equal(firstManifest.schemaVersion, 3);
    assert.equal(firstManifest.recordCounts.note_relation, 4);
    const plan = await buildRestorePlan(firstBundle);
    assert.equal(plan.grouping, true);
    assert.equal(plan.noteRelations, true);
    assert.equal(plan.mediaAttachments.length, 3);
    const noteSource = plan.orderedRows.find(
      (row) => row.type === "content_item" && row.id.endsWith("030"),
    );
    const noteTarget = plan.orderedRows.find(
      (row) => row.type === "content_item" && row.id.endsWith("031"),
    );
    assert.equal(noteSource.record.status, "archived");
    assert.equal(noteSource.record.version, 4);
    assert.equal(noteTarget.record.status, "archived");
    assert.equal(noteTarget.record.version, 3);
    const relations = plan.orderedRows.filter(
      (row) => row.type === "note_relation",
    );
    assert.equal(relations.length, 4);
    assert.equal(relations[0].record.occurrenceLocator, "line:1:0");
    assert.equal(relations[1].record.relationStatus, "retired");
    assert.equal(relations[2].record.occurrenceLocator, "line:2:0");
    assert.deepEqual(relations[3].record.targetCandidateIds, [
      "00000000-0000-4000-8000-000000000031",
      "00000000-0000-4000-8000-000000000032",
    ]);
    assert.equal(relations[3].record.occurrenceLocator, "line:10:0");
    assert.equal(relations[3].record.targetStatus, "ambiguous");
    assert.equal(relations[2].record.targetStatus, "unresolved");
    assert.equal(relations[2].record.anchorStatus, "missing");
    assert.equal(relations[1].record.retiredAt, "2026-01-03T05:04:05.123456Z");
    assert.equal(relations[1].record.sourceVersion, 3);
    assert.equal(
      relations[1].record.sourceChecksum,
      digest("[[Target note#Garden|read this]]\n[[Alias|maybe]]\n"),
    );
    assert.notEqual(
      relations[1].record.sourceChecksum,
      digest(noteSource.record.body),
    );
    assert.equal((await dryRunRestore(firstBundle)).noteRelations, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("grouping validation rejects parent cycles and child-before-parent order", async () => {
  const root = await tempDirectory();
  try {
    const cyclic = join(root, "cyclic");
    await exportSyntheticGroupingFixture(cyclic);
    const cyclicRows = (await readFile(join(cyclic, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const quests = cyclicRows.filter((row) => row.type === "quest");
    quests[0].record.parentQuestId = quests[1].id;
    for (const row of quests)
      row.recordSha256 = digest(
        canonicalJson({ type: row.type, id: row.id, record: row.record }),
      );
    await rewriteRecords(cyclic, cyclicRows);
    await assert.rejects(() => buildRestorePlan(cyclic), /quest parent cycle/);

    const reordered = join(root, "reordered");
    await exportSyntheticGroupingFixture(reordered);
    const reorderedRows = (
      await readFile(join(reordered, "records.jsonl"), "utf8")
    )
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const questIndexes = reorderedRows
      .map((row, index) => (row.type === "quest" ? index : -1))
      .filter((index) => index >= 0);
    [reorderedRows[questIndexes[0]], reorderedRows[questIndexes[1]]] = [
      reorderedRows[questIndexes[1]],
      reorderedRows[questIndexes[0]],
    ];
    await rewriteRecords(reordered, reorderedRows);
    await assert.rejects(
      () => buildRestorePlan(reordered),
      /quest parent must precede child/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("portable validation rejects envelope identity drift before restore planning", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "identity");
    await exportSyntheticFixture(bundle);
    const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const project = rows.find((row) => row.type === "project");
    project.id = "00000000-0000-4000-8000-000000000099";
    project.recordSha256 = digest(
      canonicalJson({
        type: project.type,
        id: project.id,
        record: project.record,
      }),
    );
    await rewriteRecords(bundle, rows);
    await assert.rejects(
      () => buildRestorePlan(bundle),
      /envelope ID does not match record ID/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("grouping validation rejects cross-project parent and milestone references", async () => {
  const root = await tempDirectory();
  try {
    const parentBundle = join(root, "parent-project");
    await exportSyntheticGroupingFixture(parentBundle);
    const parentRows = (
      await readFile(join(parentBundle, "records.jsonl"), "utf8")
    )
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const child = parentRows.find(
      (row) => row.type === "quest" && row.record.parentQuestId !== null,
    );
    child.record.projectId = null;
    child.recordSha256 = digest(
      canonicalJson({ type: child.type, id: child.id, record: child.record }),
    );
    await rewriteRecords(parentBundle, parentRows);
    await assert.rejects(
      () => buildRestorePlan(parentBundle),
      /quest parent must stay in the same project/,
    );

    const milestoneBundle = join(root, "milestone-project");
    await exportSyntheticGroupingFixture(milestoneBundle);
    const milestoneRows = (
      await readFile(join(milestoneBundle, "records.jsonl"), "utf8")
    )
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const milestoneChild = milestoneRows.find(
      (row) => row.type === "quest" && row.record.parentQuestId !== null,
    );
    milestoneChild.record.parentQuestId = null;
    milestoneChild.record.projectId = null;
    milestoneChild.recordSha256 = digest(
      canonicalJson({
        type: milestoneChild.type,
        id: milestoneChild.id,
        record: milestoneChild.record,
      }),
    );
    await rewriteRecords(milestoneBundle, milestoneRows);
    await assert.rejects(
      () => buildRestorePlan(milestoneBundle),
      /quest milestone must stay in the same project/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("restore plan topologically orders child attempts before stable UUID ties", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "reordered");
    await exportSyntheticFixture(bundle);
    const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const attempts = rows.filter((row) => row.type === "attempt");
    assert.equal(attempts.length, 2);
    const predecessor = attempts.find(
      (row) => row.record.previousRunId === null,
    );
    const child = attempts.find((row) => row.record.previousRunId !== null);
    const positions = attempts.map((row) => rows.indexOf(row));
    [rows[positions[0]], rows[positions[1]]] = [
      rows[positions[1]],
      rows[positions[0]],
    ];
    await rewriteRecords(bundle, rows);
    const plan = await buildRestorePlan(bundle);
    const ordered = plan.orderedRows
      .filter((row) => row.type === "attempt")
      .map((row) => row.id);
    assert.equal(ordered[0], predecessor.id);
    assert.equal(ordered[1], child.id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rehashed cyclic attempt tamper is rejected before restore", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "cyclic");
    await exportSyntheticFixture(bundle);
    const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const attempt = rows.find(
      (row) => row.type === "attempt" && row.record.previousRunId === null,
    );
    attempt.record.previousRunId = attempt.id;
    attempt.recordSha256 = digest(
      canonicalJson({
        type: attempt.type,
        id: attempt.id,
        record: attempt.record,
      }),
    );
    await rewriteRecords(bundle, rows);
    await assert.rejects(() => buildRestorePlan(bundle), /cyclic/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("portable restore rejects unsupported Movement attempts", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "movement");
    await exportSyntheticFixture(bundle);
    const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    for (const row of rows.filter((entry) => entry.type === "attempt")) {
      row.record.runKind = "assistant_guide";
      row.recordSha256 = digest(
        canonicalJson({
          type: row.type,
          id: row.id,
          record: row.record,
        }),
      );
    }
    await rewriteRecords(bundle, rows);
    await assert.rejects(
      () => buildRestorePlan(bundle),
      /unsupported restore run kind: assistant_guide/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("database restore rejects an arbitrary SQL client instead of granting mutation", async () => {
  await assert.rejects(
    () =>
      restoreToDisposable({
        sql: { begin: async () => undefined },
        bundleDirectory: "not-read",
        disposable: true,
      }),
    /factory-issued disposable sandbox/,
  );
});

test(
  "completion trail restore replays the immutable event payload",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "completion-trail");
      await exportSyntheticCompletionTrailFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_completion_trail",
        async (database) => {
          const first = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
          });
          assert.equal(first.mode, "restored");
          const replay = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
          });
          assert.equal(replay.mode, "replay");
          const [row] = await database.sql`
          SELECT payload
          FROM project_events
          WHERE event_type='milestone_updated'
            AND payload ? 'completionTrail'
        `;
          assert.equal(row.payload.completionTrail.schemaVersion, 1);
          assert.equal(
            row.payload.completionTrail.quests[0].membership.projectId,
            "00000000-0000-4000-8000-000000000001",
          );
          assert.equal(row.payload.completionTrail.quests[0].status, "done");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "composed v3 completion trail restores and replays equal state",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "completion-v3");
      const assetRoot = join(root, "assets");
      await exportSyntheticCompletionTrailFixture(bundle, {
        grouping: true,
        media: true,
        noteRelations: true,
        regroup: true,
      });
      await withDisposableDatabase(
        "momentum_m20_completion_v3",
        async (database) => {
          const first = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            assetRoot,
            disposable: true,
          });
          assert.equal(first.mode, "restored");
          const replay = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            assetRoot,
            disposable: true,
          });
          assert.equal(replay.mode, "replay");
          const events = await database.sql`
          SELECT event_type, payload
          FROM project_events
          ORDER BY created_at,id
        `;
          assert.deepEqual(
            events.map((row) => row.event_type),
            [
              "project_created",
              "checkpoint_saved",
              "milestone_updated",
              "run_accepted",
              "milestone_updated",
            ],
          );
          const trailEvent = events.find((row) => row.payload?.completionTrail);
          assert.equal(trailEvent.payload.completionTrail.schemaVersion, 1);
          assert.equal(
            trailEvent.payload.completionTrail.quests[0].membership.milestoneId,
            "00000000-0000-4000-8000-000000000003",
          );
          const [quest] = await database.sql`
          SELECT status,milestone_id,title FROM quests
          WHERE id='00000000-0000-4000-8000-000000000004'
        `;
          assert.deepEqual(quest, {
            status: "ready",
            milestone_id: "00000000-0000-4000-8000-000000000017",
            title: "Regrouped historical quest",
          });
          const [counts] = await database.sql`
          SELECT
            (SELECT count(*) FROM note_relations) AS note_relations,
            (SELECT count(*) FROM content_item_attachments) AS attachments,
            (SELECT count(*) FROM content_asset_blobs) AS blobs
        `;
          assert.deepEqual(
            Object.fromEntries(
              Object.entries(counts).map(([key, value]) => [
                key,
                Number(value),
              ]),
            ),
            { note_relations: 4, attachments: 3, blobs: 2 },
          );
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("database restore rejects a structural sandbox spoof before begin", async () => {
  let called = false;
  const spoof = {
    name: "momentum_m20_spoof",
    nonce: "spoof-nonce",
    begin: async () => {
      called = true;
    },
  };
  await assert.rejects(
    () =>
      restoreToDisposable({
        sandbox: spoof,
        bundleDirectory: "not-read",
        disposable: true,
      }),
    /factory-issued disposable sandbox/,
  );
  assert.equal(called, false);
});

test(
  "disposable restore is transactional, reports pending attachments, and replays equal state",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const goodBundle = join(root, "good");
      await exportSyntheticFixture(goodBundle);
      await withDisposableDatabase("momentum_m20_restore", async (database) => {
        const first = await restoreToDisposable({
          sandbox: database.restoreSandbox,
          bundleDirectory: goodBundle,
          disposable: true,
        });
        assert.equal(first.mode, "restored");
        assert.equal(first.pendingAttachments.length, 1);
        assert.equal(first.restoredRecords, 16);
        const [precision] = await database.sql`
          SELECT
            to_char(captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at,
            (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM agent_runs LIMIT 1) AS run_created_at
          FROM content_items
        `;
        assert.equal(precision.captured_at, "2026-01-01T03:04:05.123456Z");
        assert.equal(precision.run_created_at, "2026-01-02T04:04:05.123456Z");
        const replay = await restoreToDisposable({
          sandbox: database.restoreSandbox,
          bundleDirectory: goodBundle,
          disposable: true,
        });
        assert.equal(replay.mode, "replay");
        const [counts] = await database.sql`
          SELECT
            (SELECT count(*) FROM projects) AS projects,
            (SELECT count(*) FROM quests) AS quests,
            (SELECT count(*) FROM quest_prerequisites) AS prerequisites,
            (SELECT count(*) FROM run_events) AS run_events,
            (SELECT count(*) FROM run_artifacts) AS artifacts
        `;
        assert.deepEqual(
          Object.fromEntries(
            Object.entries(counts).map(([key, value]) => [key, Number(value)]),
          ),
          {
            projects: 1,
            quests: 2,
            prerequisites: 1,
            run_events: 2,
            artifacts: 2,
          },
        );
        const mutatedBundle = join(root, "mutated");
        await exportSyntheticFixture(mutatedBundle);
        const mutatedRows = (
          await readFile(join(mutatedBundle, "records.jsonl"), "utf8")
        )
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line));
        const project = mutatedRows.find((row) => row.type === "project");
        project.record.name = "Mutated same stable ID";
        project.recordSha256 = digest(
          canonicalJson({
            type: project.type,
            id: project.id,
            record: project.record,
          }),
        );
        await rewriteRecords(mutatedBundle, mutatedRows);
        await assert.rejects(
          () =>
            restoreToDisposable({
              sandbox: database.restoreSandbox,
              bundleDirectory: mutatedBundle,
              disposable: true,
            }),
          /nonempty or conflicts/,
        );
        const [projectAfterConflict] = await database.sql`
          SELECT name FROM projects
        `;
        assert.equal(projectAfterConflict.name, "Portable recovery project");
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "divergent media restore rejects before publishing orphan bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "divergent-media");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_media_divergent",
        async (database) => {
          const now = new Date("2026-01-01T00:00:00Z");
          await database.sql`
            INSERT INTO projects
              (id, owner_key, request_id, name, description, state,
               last_decision, next_action, created_at, updated_at, version)
            VALUES
              ('00000000-0000-4000-8000-000000000001', 'local', ${randomUUID()},
               'Divergent existing project', 'Existing state', 'paused', '', '',
               ${now}, ${now}, 1)
          `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /destination is nonempty or conflicts with the bundle/,
          );
          await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "media restore provisions verified private bytes before references and proves mismatch has no new refs",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "media");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticMediaFixture(bundle);
      await withDisposableDatabase("momentum_m20_media", async (database) => {
        const first = await restoreToDisposable({
          sandbox: database.restoreSandbox,
          bundleDirectory: bundle,
          disposable: true,
          assetRoot,
        });
        assert.equal(first.mode, "restored");
        assert.equal(first.restoredMedia, 3);
        assert.equal(new Set(first.mediaChecksums).size, 2);
        const [counts] = await database.sql`
          SELECT
            (SELECT count(*) FROM content_item_attachments) AS attachments,
            (SELECT count(*) FROM content_asset_blobs) AS blobs
        `;
        assert.deepEqual(
          Object.fromEntries(
            Object.entries(counts).map(([key, value]) => [key, Number(value)]),
          ),
          { attachments: 3, blobs: 2 },
        );
        const rows = await database.sql`
          SELECT source_key,position,caption,original_reference,checksum_sha256
          FROM content_item_attachments ORDER BY position
        `;
        assert.deepEqual(
          rows.map((row) => [row.source_key, Number(row.position)]),
          [
            ["note:synthetic-gallery:0", 0],
            ["note:synthetic-gallery:1", 1],
            ["note:synthetic-gallery:2", 2],
          ],
        );
        assert.equal(rows[0].caption, "A caption with <special> & characters");
        assert.equal(rows[0].checksum_sha256, rows[2].checksum_sha256);
        const replay = await restoreToDisposable({
          sandbox: database.restoreSandbox,
          bundleDirectory: bundle,
          disposable: true,
          assetRoot,
        });
        assert.equal(replay.mode, "replay");
        const tampered = join(
          assetRoot,
          rows[0].checksum_sha256.slice(0, 2),
          rows[0].checksum_sha256,
        );
        await writeFile(tampered, Buffer.from("tampered"));
        const mismatchSandbox = await database.openRestoreSandbox();
        await assert.rejects(
          () =>
            restoreToDisposable({
              sandbox: mismatchSandbox,
              bundleDirectory: bundle,
              disposable: true,
              assetRoot,
            }),
          /managed asset checksum mismatch/,
        );
        const [after] = await database.sql`
          SELECT count(*) AS attachments FROM content_item_attachments
        `;
        assert.equal(Number(after.attachments), 3);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "grouping restore keeps canonical parent and milestone links on the 0019 disposable schema",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "grouping");
      await exportSyntheticGroupingFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_grouping",
        async (database) => {
          const first = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
          });
          assert.equal(first.mode, "restored");
          const rows = await database.sql`
          SELECT id,parent_quest_id,milestone_id
          FROM quests ORDER BY id
        `;
          const child = rows.find((row) => row.parent_quest_id !== null);
          assert.ok(child);
          assert.equal(
            String(child.parent_quest_id),
            "00000000-0000-4000-8000-000000000010",
          );
          assert.equal(
            String(child.milestone_id),
            "00000000-0000-4000-8000-000000000003",
          );
          const replay = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
          });
          assert.equal(replay.mode, "replay");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "grouping restore remains valid on the 0019-only disposable schema",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "grouping-only");
      await exportSyntheticGroupingFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_grouping_only",
        async (database) => {
          await removePeopleSchema(database.sql);
          await database.sql`DROP TABLE note_relations`;
          await database.sql`
            DELETE FROM schema_migrations WHERE id = '0020_note_relations'
          `;
          const first = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
          });
          assert.equal(first.mode, "restored");
          const [edges] = await database.sql`
            SELECT count(*) AS grouped_edges
            FROM quests
            WHERE parent_quest_id IS NOT NULL OR milestone_id IS NOT NULL
          `;
          assert.equal(Number(edges.grouped_edges), 2);
          const replay = await restoreToDisposable({
            sandbox: await database.openRestoreSandbox(),
            bundleDirectory: bundle,
            disposable: true,
          });
          assert.equal(replay.mode, "replay");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "legacy replay reads grouped columns, rejects grouped-first conflicts, and permits null legacy replay",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const groupedBundle = join(root, "grouped");
      const legacyBundle = join(root, "legacy");
      await exportSyntheticGroupingFixture(groupedBundle);
      await exportSyntheticFixture(legacyBundle);
      await withDisposableDatabase(
        "momentum_m20_grouped_first",
        async (database) => {
          await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: groupedBundle,
            disposable: true,
          });
          const groupedConflictSandbox = await database.openRestoreSandbox();
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: groupedConflictSandbox,
                bundleDirectory: legacyBundle,
                disposable: true,
              }),
            /legacy bundle cannot replay against destination with grouped quest edges/,
          );
        },
      );
      await withDisposableDatabase(
        "momentum_m20_legacy_null",
        async (database) => {
          await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: legacyBundle,
            disposable: true,
          });
          const replay = await restoreToDisposable({
            sandbox: await database.openRestoreSandbox(),
            bundleDirectory: legacyBundle,
            disposable: true,
          });
          assert.equal(replay.mode, "replay");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "grouped media restore rejects a pre-0019 target before provisioning bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "grouped-media");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase("momentum_m20_pre0019", async (database) => {
        await removePeopleSchema(database.sql);
        await database.sql`ALTER TABLE quests DROP COLUMN parent_quest_id CASCADE`;
        await database.sql`ALTER TABLE quests DROP COLUMN milestone_id CASCADE`;
        await database.sql`DELETE FROM schema_migrations WHERE id = '0019_quest_grouping'`;
        await assert.rejects(
          () =>
            restoreToDisposable({
              sandbox: database.restoreSandbox,
              bundleDirectory: bundle,
              disposable: true,
              assetRoot,
            }),
          /grouped quest bundle requires the 0019_quest_grouping migration/,
        );
        await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
        const [counts] = await database.sql`
          SELECT count(*) AS attachments FROM content_item_attachments
        `;
        assert.equal(Number(counts.attachments), 0);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0021 restore rejects existing People state before provisioning bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "people-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase("momentum_m20_people", async (database) => {
        await removeRelevanceSchema(database.sql);
        const personId = randomUUID();
        await database.sql`
          INSERT INTO people
            (id, request_id, display_name, normalized_display_name, created_at, updated_at)
          VALUES
            (${personId}, ${randomUUID()}, 'Synthetic person', 'synthetic person', now(), now())
        `;
        await assert.rejects(
          () =>
            restoreToDisposable({
              sandbox: database.restoreSandbox,
              bundleDirectory: bundle,
              disposable: true,
              assetRoot,
            }),
          /durable People state outside the portable restore contract/,
        );
        const [person] =
          await database.sql`SELECT display_name FROM people WHERE id=${personId}`;
        assert.equal(person.display_name, "Synthetic person");
        const [counts] =
          await database.sql`SELECT count(*)::int AS count FROM projects`;
        assert.equal(counts.count, 0);
        await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0025 restore rejects an existing collection before provisioning bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "collection-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_collections",
        async (database) => {
          const id = randomUUID();
          await database.sql`
            INSERT INTO review_collections (id, request_id, name)
            VALUES (${id}, ${randomUUID()}, 'Synthetic review collection')
          `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /durable review collection state outside the portable restore contract/,
          );
          const [retained] = await database.sql`
            SELECT name FROM review_collections WHERE id=${id}
          `;
          assert.equal(retained.name, "Synthetic review collection");
          assert.equal(
            (await database.sql`SELECT count(*)::int AS count FROM projects`)[0]
              .count,
            0,
          );
          await assert.rejects(() => readFile(assetRoot), { code: "ENOENT" });
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0026 restore accepts the exact empty ledger schema",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "ledger-empty-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_ledger_empty",
        async (database) => {
          const [migration] = await database.sql`
            SELECT id FROM schema_migrations
            WHERE id = '0026_synthetic_import_ledger'
          `;
          assert.equal(migration.id, "0026_synthetic_import_ledger");
          const [ledgerCounts] = await database.sql`
            SELECT
              (SELECT count(*)::int FROM import_batches) AS batches,
              (SELECT count(*)::int FROM import_ledger_entries) AS entries,
              (SELECT count(*)::int FROM import_blob_leases) AS leases,
              (SELECT count(*)::int FROM import_operation_receipts) AS receipts
          `;
          assert.deepEqual(
            { ...ledgerCounts },
            { batches: 0, entries: 0, leases: 0, receipts: 0 },
          );
          const result = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
            assetRoot,
          });
          assert.equal(result.mode, "restored");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0039 restore accepts the current additive schema and requires follow-up guards",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "m25-additive-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_m25_additive",
        async (database) => {
          const restored = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
            assetRoot,
          });
          assert.equal(restored.mode, "restored");
          const [receiptTable] = await database.sql`
            SELECT to_regclass('public.person_follow_up_actions') AS name
          `;
          assert.equal(receiptTable.name, "person_follow_up_actions");

          await database.sql`
            DROP TRIGGER person_follow_up_actions_validate
            ON person_follow_up_actions
          `;
          await assert.rejects(
            async () =>
              restoreToDisposable({
                sandbox: await database.openRestoreSandbox(),
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /People follow-up guards are not canonical/,
          );
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0026 restore rejects nonempty ledger state before provisioning bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "ledger-nonempty-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_ledger_nonempty",
        async (database) => {
          const batchId = randomUUID();
          await database.sql`
            INSERT INTO import_batches
              (id, schema_version, source_kind, fixture_revision,
               source_fingerprint, manifest_checksum, mapping_fingerprint,
               permission_snapshot, permission_snapshot_checksum)
            VALUES
              (${batchId}, 1, 'synthetic-vault-fixture', 'm26-test',
               ${"1".repeat(64)}, ${"2".repeat(64)}, ${"3".repeat(64)},
               '{}'::jsonb, ${"4".repeat(64)})
          `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /durable M26 synthetic import state outside the portable restore contract/,
          );
          const [retained] = await database.sql`
            SELECT fixture_revision FROM import_batches WHERE id=${batchId}
          `;
          assert.equal(retained.fixture_revision, "m26-test");
          assert.equal(
            (await database.sql`SELECT count(*)::int AS count FROM projects`)[0]
              .count,
            0,
          );
          await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0027 restore accepts an empty portfolio destination with legacy defaults",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "portfolio-empty-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticNoteRelationFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_portfolio_empty",
        async (database) => {
          const [migration] = await database.sql`
            SELECT id FROM schema_migrations WHERE id = '0027_portfolio'
          `;
          assert.equal(migration.id, "0027_portfolio");
          const selectedExport = await buildRestorePlan(bundle);
          assert.equal(selectedExport.manifest.schemaVersion, 3);
          const [state] = await database.sql`
            SELECT
              (SELECT count(*)::int FROM portfolio_batch_receipts) AS receipts,
              (SELECT count(*)::int FROM quest_events) AS events,
              (SELECT count(*)::int FROM projects WHERE priority <> 0 OR target_start_date IS NOT NULL OR target_end_date IS NOT NULL) AS project_values,
              (SELECT count(*)::int FROM quests WHERE priority <> 0 OR target_start_date IS NOT NULL OR target_end_date IS NOT NULL) AS quest_values
          `;
          assert.deepEqual(
            { ...state },
            { receipts: 0, events: 0, project_values: 0, quest_values: 0 },
          );
          const result = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
            assetRoot,
          });
          assert.equal(result.mode, "restored");
          const [after] = await database.sql`
            SELECT
              (SELECT count(*)::int FROM portfolio_batch_receipts) AS receipts,
              (SELECT count(*)::int FROM quest_events) AS events,
              (SELECT count(*)::int FROM projects WHERE priority <> 0 OR target_start_date IS NOT NULL OR target_end_date IS NOT NULL) AS project_values,
              (SELECT count(*)::int FROM quests WHERE priority <> 0 OR target_start_date IS NOT NULL OR target_end_date IS NOT NULL) AS quest_values
          `;
          assert.deepEqual(
            { ...after },
            { receipts: 0, events: 0, project_values: 0, quest_values: 0 },
          );
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0027 restore rejects nondefault fields, receipts, and quest events before asset writes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 180_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const cases = [
      {
        suffix: "fields",
        setup: async (database) => {
          const [project] = await database.sql`
            INSERT INTO projects (id, request_id, name, priority, target_start_date, created_at, updated_at)
            VALUES (${randomUUID()}, ${randomUUID()}, 'Portfolio divergence', 4, '2026-12-01', now(), now())
            RETURNING id
          `;
          await database.sql`
            INSERT INTO quests (id, request_id, project_id, title, target_end_date, created_at, updated_at)
            VALUES (${randomUUID()}, ${randomUUID()}, ${project.id}, 'Portfolio quest divergence', '2026-12-31', now(), now())
          `;
        },
        error: /portfolio state outside the empty 0027 portability contract/,
      },
      {
        suffix: "receipt",
        setup: async (database) => {
          await database.sql`
            INSERT INTO portfolio_batch_receipts
              (owner_key, request_id, fingerprint, http_status, result_json)
            VALUES ('local', ${randomUUID()}, ${"1".repeat(64)}, 200, '{}'::jsonb)
          `;
        },
        error: /portfolio state outside the empty 0027 portability contract/,
      },
      {
        suffix: "event",
        setup: async (database) => {
          const [quest] = await database.sql`
            INSERT INTO quests (id, request_id, title, created_at, updated_at)
            VALUES (${randomUUID()}, ${randomUUID()}, 'Standalone event divergence', now(), now())
            RETURNING id
          `;
          await database.sql`
            INSERT INTO quest_events
              (id, owner_key, quest_id, sequence, event_type, payload, request_id)
            VALUES (${randomUUID()}, 'local', ${quest.id}, 1, 'quest_created', '{}'::jsonb, ${randomUUID()})
          `;
        },
        error: /portfolio state outside the empty 0027 portability contract/,
      },
    ];
    const root = await tempDirectory();
    try {
      const bundle = join(root, "portfolio-nonempty-target");
      await exportSyntheticFixture(bundle);
      for (const entry of cases) {
        await withDisposableDatabase(
          `momentum_m20_portfolio_${entry.suffix}`,
          async (database) => {
            await entry.setup(database);
            const assetRoot = join(root, `${entry.suffix}-assets`);
            await assert.rejects(
              () =>
                restoreToDisposable({
                  sandbox: database.restoreSandbox,
                  bundleDirectory: bundle,
                  disposable: true,
                  assetRoot,
                }),
              entry.error,
            );
            await assert.rejects(
              () => readFile(assetRoot),
              /ENOENT|directory/i,
            );
            assert.equal(
              (
                await database.sql`SELECT count(*)::int AS count FROM projects`
              )[0].count,
              entry.suffix === "fields" ? 1 : 0,
            );
          },
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0024 restore rejects existing interaction state before provisioning bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "interaction-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_interactions",
        async (database) => {
          await removeCollectionsSchema(database.sql);
          const personId = randomUUID();
          await database.sql`
            INSERT INTO people
              (id, request_id, display_name, normalized_display_name,
               created_at, updated_at)
            VALUES
              (${personId}, ${randomUUID()}, 'Synthetic person',
               'synthetic person', now(), now())
          `;
          await database.sql`
            INSERT INTO person_interactions
              (id, request_id, request_payload_hash, person_id, occurred_at,
               summary, channel, version, created_at, updated_at)
            VALUES
              (${randomUUID()}, ${randomUUID()}, ${"0".repeat(64)}, ${personId},
               now(), 'Synthetic interaction', 'note', 1, now(), now())
          `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /durable M25 interaction state outside the portable restore contract/,
          );
          const [interaction] = await database.sql`
            SELECT summary FROM person_interactions WHERE person_id=${personId}
          `;
          assert.equal(interaction.summary, "Synthetic interaction");
          await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0024 restore retains the 0023 template and provenance preflight gates",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "interaction-template-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_int_templates",
        async (database) => {
          const templateId = randomUUID();
          await database.sql`
            INSERT INTO project_templates
              (id, request_id, name, created_at, updated_at)
            VALUES
              (${templateId}, ${randomUUID()}, 'Synthetic template', now(), now())
          `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /workspace template state outside the portable restore contract/,
          );
          await database.sql`DELETE FROM project_templates WHERE id=${templateId}`;
          await database.sql`
            INSERT INTO projects
              (id, request_id, name, state, source_template_id,
               source_template_kind, source_template_version, created_at,
               updated_at)
            VALUES
              (${randomUUID()}, ${randomUUID()}, 'Synthetic project', 'idea',
               ${templateId}, 'project', 1, now(), now())
          `;
          await assert.rejects(
            async () =>
              restoreToDisposable({
                sandbox: await database.openRestoreSandbox(),
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /workspace template provenance outside the portable restore contract/,
          );
          await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0022 restore rejects existing Discover decisions before provisioning bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "discover-target");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_discover",
        async (database) => {
          const sourceId = randomUUID();
          const decisionId = randomUUID();
          await database.sql`
          INSERT INTO content_items
            (id, request_id, kind, title, body, captured_at, created_at, updated_at)
          VALUES
            (${sourceId}, ${randomUUID()}, 'Note', 'Synthetic source', 'Source body', now(), now(), now())
        `;
          await database.sql`
          INSERT INTO discover_relevance_decisions
            (signal_id, request_id, source_item_id, source_item_version, decision, evidence_fingerprint)
          VALUES ('synthetic-signal', ${decisionId}, ${sourceId}, 1, 'kept', 'synthetic-evidence')
        `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot,
              }),
            /Discover decisions outside the portable restore contract/,
          );
          const [decision] = await database.sql`
          SELECT decision FROM discover_relevance_decisions WHERE request_id=${decisionId}
        `;
          assert.equal(decision.decision, "kept");
          const [counts] =
            await database.sql`SELECT count(*)::int AS count FROM projects`;
          assert.equal(counts.count, 0);
          await assert.rejects(() => readFile(assetRoot), /ENOENT|directory/i);
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "v3 restore on empty 0025 preserves relations and media, replays equal rows, and rejects drift",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "relations");
      const assetRoot = join(root, "managed-assets");
      await exportSyntheticNoteRelationFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_note_relations",
        async (database) => {
          const installed = await database.sql`
            SELECT id FROM schema_migrations
            WHERE id IN ('0021_people_identity', '0022_relevance_suggestions', '0023_workspace_templates', '0024_people_interactions', '0025_review_collections')
            ORDER BY id
          `;
          assert.deepEqual(
            installed.map(({ id }) => id),
            [
              "0021_people_identity",
              "0022_relevance_suggestions",
              "0023_workspace_templates",
              "0024_people_interactions",
              "0025_review_collections",
            ],
          );
          const [empty] = await database.sql`
            SELECT
              (SELECT count(*)::int FROM people) AS people,
              (SELECT count(*)::int FROM discover_relevance_decisions) AS decisions,
              (SELECT count(*)::int FROM project_templates) AS project_templates,
              (SELECT count(*)::int FROM quest_templates) AS quest_templates,
              (SELECT count(*)::int FROM template_apply_receipts) AS receipts,
              (SELECT count(*)::int FROM person_interactions) AS interactions,
              (SELECT count(*)::int FROM person_interaction_versions) AS interaction_versions,
              (SELECT count(*)::int FROM person_interaction_sources) AS interaction_sources,
              (SELECT count(*)::int FROM person_relationships) AS relationships,
              (SELECT count(*)::int FROM person_relationship_removals) AS removals,
              (SELECT count(*)::int FROM review_collections) AS collections,
              (SELECT count(*)::int FROM review_collection_members) AS collection_members,
              (SELECT count(*)::int FROM review_collection_action_receipts) AS collection_receipts
          `;
          assert.deepEqual(
            { ...empty },
            {
              people: 0,
              decisions: 0,
              project_templates: 0,
              quest_templates: 0,
              receipts: 0,
              interactions: 0,
              interaction_versions: 0,
              interaction_sources: 0,
              relationships: 0,
              removals: 0,
              collections: 0,
              collection_members: 0,
              collection_receipts: 0,
            },
          );
          const first = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
            assetRoot,
          });
          assert.equal(first.mode, "restored");
          assert.equal(first.restoredRelations, 4);
          assert.equal(first.restoredMedia, 3);
          const rows = await database.sql`
            SELECT id,target_status,anchor_status,target_candidate_ids,relation_status,
              to_char(retired_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS retired_at
            FROM note_relations ORDER BY id
          `;
          assert.equal(rows.length, 4);
          assert.equal(rows[1].target_status, "ambiguous");
          assert.deepEqual(rows[1].target_candidate_ids.map(String), [
            "00000000-0000-4000-8000-000000000031",
            "00000000-0000-4000-8000-000000000032",
          ]);
          assert.equal(rows[2].target_status, "unresolved");
          assert.equal(rows[3].relation_status, "retired");
          assert.equal(rows[3].retired_at, "2026-01-03T05:04:05.123456Z");
          const uppercaseBundle = join(root, "relations-uppercase");
          await exportSyntheticNoteRelationFixture(uppercaseBundle);
          const uppercaseRows = (
            await readFile(join(uppercaseBundle, "records.jsonl"), "utf8")
          )
            .trimEnd()
            .split("\n")
            .map((line) => JSON.parse(line));
          for (const row of uppercaseRows.filter(
            (entry) => entry.type === "note_relation",
          )) {
            row.record.sourceChecksum = row.record.sourceChecksum.toUpperCase();
            row.recordSha256 = digest(
              canonicalJson({
                type: row.type,
                id: row.id,
                record: row.record,
              }),
            );
          }
          await rewriteRecords(uppercaseBundle, uppercaseRows);
          await database.sql`
            UPDATE note_relations SET source_checksum = upper(source_checksum)
          `;
          const replay = await restoreToDisposable({
            sandbox: await database.openRestoreSandbox(),
            bundleDirectory: uppercaseBundle,
            disposable: true,
            assetRoot,
          });
          assert.equal(replay.mode, "replay");
          assert.equal(replay.restoredRelations, first.restoredRelations);
          assert.equal(replay.restoredMedia, first.restoredMedia);
          assert.deepEqual(replay.mediaChecksums, first.mediaChecksums);

          const mutatedBundle = join(root, "relations-mutated");
          await exportSyntheticNoteRelationFixture(mutatedBundle);
          const mutatedRows = (
            await readFile(join(mutatedBundle, "records.jsonl"), "utf8")
          )
            .trimEnd()
            .split("\n")
            .map((line) => JSON.parse(line));
          const relation = mutatedRows.find(
            (row) => row.type === "note_relation" && row.record.version === 1,
          );
          relation.record.rawLabel = "drifted";
          relation.recordSha256 = digest(
            canonicalJson({
              type: relation.type,
              id: relation.id,
              record: relation.record,
            }),
          );
          await rewriteRecords(mutatedBundle, mutatedRows);
          const mutatedSandbox = await database.openRestoreSandbox();
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: mutatedSandbox,
                bundleDirectory: mutatedBundle,
                disposable: true,
                assetRoot,
              }),
            /destination is nonempty or conflicts with the bundle/,
          );
          const [count] = await database.sql`
            SELECT count(*) AS relations FROM note_relations
          `;
          assert.equal(Number(count.relations), 4);

          const [quest] =
            await database.sql`SELECT id FROM quests ORDER BY id LIMIT 1`;
          const templateId = randomUUID();
          await database.sql`
            UPDATE quests
            SET source_template_id=${templateId}, source_template_kind='quest', source_template_version=1
            WHERE id=${quest.id}
          `;
          const replayAssets = join(root, "post-restore-provenance-assets");
          const replaySandbox = await database.openRestoreSandbox();
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: replaySandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot: replayAssets,
              }),
            /workspace template provenance outside the portable restore contract/,
          );
          await assert.rejects(() => readFile(replayAssets), {
            code: "ENOENT",
          });
          const [retained] = await database.sql`
            SELECT source_template_id FROM quests WHERE id=${quest.id}
          `;
          assert.equal(retained.source_template_id, templateId);
        },
      );

      await withDisposableDatabase(
        "momentum_m20_rel_preflight",
        async (database) => {
          await removePeopleSchema(database.sql);
          await database.sql`DROP TABLE note_relations`;
          await database.sql`
            DELETE FROM schema_migrations WHERE id = '0020_note_relations'
          `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot: join(root, "preflight-assets"),
              }),
            /note relation bundle requires the 0020_note_relations migration/,
          );
          await assert.rejects(
            () => readFile(join(root, "preflight-assets")),
            /ENOENT|directory/i,
          );
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "0023 restore rejects template rows and provenance before provisioning bytes",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "template-state");
      const templateAssets = join(root, "template-assets");
      const provenanceAssets = join(root, "provenance-assets");
      await exportSyntheticGroupingMediaFixture(bundle);
      await withDisposableDatabase(
        "momentum_m20_template_state",
        async (database) => {
          const templateId = randomUUID();
          await database.sql`
            INSERT INTO project_templates
              (id, owner_key, request_id, name, description, version, created_at, updated_at)
            VALUES
              (${templateId}, 'local', ${randomUUID()}, 'Synthetic template', '', 1, now(), now())
          `;
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: bundle,
                disposable: true,
                assetRoot: templateAssets,
              }),
            /workspace template state outside the portable restore contract/,
          );
          await assert.rejects(
            () => readFile(templateAssets),
            /ENOENT|directory/i,
          );

          await database.sql`DELETE FROM project_templates WHERE id=${templateId}`;
          await database.sql`
            INSERT INTO projects
              (id, request_id, name, source_template_id, source_template_kind, source_template_version, created_at, updated_at)
            VALUES
              (${randomUUID()}, ${randomUUID()}, 'Synthetic provenance', ${templateId}, 'project', 1, now(), now())
          `;
          await assert.rejects(
            async () =>
              restoreToDisposable({
                sandbox: await database.openRestoreSandbox(),
                bundleDirectory: bundle,
                disposable: true,
                assetRoot: provenanceAssets,
              }),
            /workspace template provenance outside the portable restore contract/,
          );
          await assert.rejects(
            () => readFile(provenanceAssets),
            /ENOENT|directory/i,
          );
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "failed predecessor insert rolls back and a valid retry succeeds",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const badBundle = join(root, "bad");
      const goodBundle = join(root, "good");
      await exportSyntheticFixture(badBundle);
      await exportSyntheticFixture(goodBundle);
      const rows = (await readFile(join(badBundle, "records.jsonl"), "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const milestoneIndex = rows.findIndex((row) => row.type === "milestone");
      const duplicate = structuredClone(rows[milestoneIndex]);
      duplicate.id = "00000000-0000-4000-8000-000000000011";
      duplicate.record.id = duplicate.id;
      duplicate.recordSha256 = digest(
        canonicalJson({
          type: duplicate.type,
          id: duplicate.id,
          record: duplicate.record,
        }),
      );
      rows.splice(milestoneIndex + 1, 0, duplicate);
      await rewriteRecords(badBundle, rows, (manifest) => {
        manifest.recordCounts.milestone += 1;
      });
      await withDisposableDatabase(
        "momentum_m20_rollback",
        async (database) => {
          await assert.rejects(
            () =>
              restoreToDisposable({
                sandbox: database.restoreSandbox,
                bundleDirectory: badBundle,
                disposable: true,
              }),
            /duplicate key|project_milestones/,
          );
          const [afterFailure] = await database.sql`
            SELECT
              (SELECT count(*) FROM content_items) AS content_items,
              (SELECT count(*) FROM projects) AS projects,
              (SELECT count(*) FROM project_milestones) AS milestones,
              (SELECT count(*) FROM quests) AS quests,
              (SELECT count(*) FROM quest_prerequisites) AS prerequisites,
              (SELECT count(*) FROM project_events) AS project_events,
              (SELECT count(*) FROM agent_runs) AS agent_runs,
              (SELECT count(*) FROM run_events) AS run_events,
              (SELECT count(*) FROM run_artifacts) AS artifacts
          `;
          assert.deepEqual(
            Object.fromEntries(
              Object.entries(afterFailure).map(([key, value]) => [
                key,
                Number(value),
              ]),
            ),
            {
              content_items: 0,
              projects: 0,
              milestones: 0,
              quests: 0,
              prerequisites: 0,
              project_events: 0,
              agent_runs: 0,
              run_events: 0,
              artifacts: 0,
            },
          );
          const retry = await restoreToDisposable({
            sandbox: database.restoreSandbox,
            bundleDirectory: goodBundle,
            disposable: true,
          });
          assert.equal(retry.mode, "restored");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "serializes concurrent identical restores into one restore and one replay",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { createDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    const database = await createDisposableDatabase("momentum_m20_same");
    try {
      const bundle = join(root, "bundle");
      await exportSyntheticFixture(bundle);
      const sandboxes = [
        database.restoreSandbox,
        await database.openRestoreSandbox(),
      ];
      const results = await Promise.all(
        sandboxes.map((sandbox) =>
          restoreToDisposable({
            sandbox,
            bundleDirectory: bundle,
            disposable: true,
          }),
        ),
      );
      assert.deepEqual(results.map(({ mode }) => mode).sort(), [
        "replay",
        "restored",
      ]);
    } finally {
      await database.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "serializes divergent concurrent restores and preserves one committed projection",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { createDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    const database = await createDisposableDatabase("momentum_m20_different");
    try {
      const originalBundle = join(root, "original");
      const divergentBundle = join(root, "divergent");
      await exportSyntheticFixture(originalBundle);
      await exportSyntheticFixture(divergentBundle);
      const divergentRows = (
        await readFile(join(divergentBundle, "records.jsonl"), "utf8")
      )
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const project = divergentRows.find((row) => row.type === "project");
      project.record.name = "Divergent recovery project";
      project.recordSha256 = digest(
        canonicalJson({
          type: project.type,
          id: project.id,
          record: project.record,
        }),
      );
      await rewriteRecords(divergentBundle, divergentRows);
      const settled = await Promise.allSettled([
        restoreToDisposable({
          sandbox: database.restoreSandbox,
          bundleDirectory: originalBundle,
          disposable: true,
        }),
        restoreToDisposable({
          sandbox: await database.openRestoreSandbox(),
          bundleDirectory: divergentBundle,
          disposable: true,
        }),
      ]);
      assert.equal(
        settled.filter((result) => result.status === "fulfilled").length,
        1,
      );
      const rejection = settled.find((result) => result.status === "rejected");
      assert.ok(rejection);
      assert.match(String(rejection.reason), /nonempty or conflicts/);
      const [persisted] = await database.sql`
        SELECT name FROM projects
      `;
      assert.ok(
        ["Portable recovery project", "Divergent recovery project"].includes(
          persisted.name,
        ),
      );
    } finally {
      await database.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "restores and replays a saved quest from an upgraded project bundle",
  {
    skip: !process.env.TEST_DATABASE_URL,
    timeout: 120_000,
  },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const bundle = join(root, "intent");
      await exportSyntheticFixture(bundle);
      const rows = (await readFile(join(bundle, "records.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const project = rows.find(({ type }) => type === "project");
      const quest = rows.find(
        ({ type, record }) =>
          type === "quest" && record.projectId === project.id,
      );
      project.record.resumeQuestId = quest.id;
      project.recordSha256 = digest(
        canonicalJson({
          type: project.type,
          id: project.id,
          record: project.record,
        }),
      );
      await rewriteRecords(bundle, rows);
      await withDisposableDatabase(
        "momentum_m20_saved_quest",
        async ({ sql, restoreSandbox }) => {
          const input = {
            sandbox: restoreSandbox,
            bundleDirectory: bundle,
            disposable: true,
          };
          assert.equal((await restoreToDisposable(input)).mode, "restored");
          const [saved] =
            await sql`SELECT resume_quest_id FROM projects WHERE id=${project.id}`;
          assert.equal(saved.resume_quest_id, quest.id);
          assert.equal((await restoreToDisposable(input)).mode, "replay");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
