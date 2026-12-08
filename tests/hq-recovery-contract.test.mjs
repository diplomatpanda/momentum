import assert from "node:assert/strict";
import test from "node:test";
import { assertHqGraphRecoveryBoundary } from "../scripts/m20-project-export-read.mjs";
import {
  expectedMigrations,
  recoveryProfileContract,
  supportsBundleMigrations,
} from "../scripts/m20-selection.mjs";
import { splitReviewedImportMigrations } from "../scripts/vault/reviewed-migrations.mjs";

const currentSuffix = [
  "0045_task_prerequisites",
  "0046_quest_groups",
  "0047_weekly_work_items",
  "0048_project_hierarchy",
  "0049_library_note_subtypes",
  "0050_weekly_note_reviews",
  "0051_hq_migration",
  "0052_hq_graph",
  "0053_weekly_movement_review_bridge",
];

test("current HQ migration suffix is accepted while incomplete suffixes fail closed", () => {
  const result = splitReviewedImportMigrations([
    "0039_people_followups_privacy",
    "0040_import_operation_proofs",
    "0041_reviewed_vault_import",
    "0042_movement_review",
    "0043_movement_review_assistant",
    "0044_project_resume_intent",
    ...currentSuffix,
  ]);
  assert.equal(result.taskPlanning, true);
  assert.equal(result.hqMigration, true);
  assert.equal(result.taskArchive, undefined);
  const prior = [
    "0039_people_followups_privacy",
    "0040_import_operation_proofs",
    "0041_reviewed_vault_import",
    "0042_movement_review",
    "0043_movement_review_assistant",
    "0044_project_resume_intent",
    ...currentSuffix,
  ];
  assert.equal(
    splitReviewedImportMigrations([...prior, "0054_task_archive"]).taskArchive,
    true,
  );
  assert.equal(
    splitReviewedImportMigrations([
      ...prior,
      "0054_task_archive",
      "0055_weekly_rollover",
      "0056_companion_default_harness",
    ]).companionHarness,
    true,
  );
  assert.equal(
    splitReviewedImportMigrations([
      ...prior,
      "0054_task_archive",
      "0055_weekly_rollover",
      "0056_companion_default_harness",
    ]).weeklyRollover,
    true,
  );
  assert.equal(
    splitReviewedImportMigrations([
      ...prior,
      "0054_task_archive",
      "0055_weekly_rollover",
      "0056_companion_default_harness",
      "0057_agent_prompts",
    ]).agentPrompts,
    true,
  );
  assert.equal(
    splitReviewedImportMigrations([
      ...prior,
      "0054_task_archive",
      "0055_weekly_rollover",
      "0056_companion_default_harness",
      "0057_agent_prompts",
      "0058_note_relation_resolutions",
    ]).noteRelationResolutions,
    true,
  );
  assert.equal(
    splitReviewedImportMigrations([
      ...prior,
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
    ]).movementScopeCompatibility,
    true,
  );
  assert.throws(
    () =>
      splitReviewedImportMigrations([
        ...prior,
        "0054_task_archive",
        "0055_weekly_rollover",
        "0056_companion_default_harness",
        "0058_note_relation_resolutions",
      ]),
    /migration ledger is incomplete/,
  );
  assert.throws(
    () =>
      splitReviewedImportMigrations([
        ...prior.slice(0, -1),
        "0054_task_archive",
      ]),
    /incomplete or unavailable/,
  );
  assert.throws(
    () => splitReviewedImportMigrations([...prior, "0055_weekly_rollover"]),
    /incomplete or unavailable/,
  );
  assert.throws(
    () =>
      splitReviewedImportMigrations([
        ...prior,
        "0054_task_archive",
        "0056_companion_default_harness",
      ]),
    /incomplete or unavailable/,
  );
  assert.throws(
    () => splitReviewedImportMigrations([...prior, "0054_unknown"]),
    /incomplete or unavailable/,
  );
  assert.throws(
    () =>
      splitReviewedImportMigrations([
        "0039_people_followups_privacy",
        "0040_import_operation_proofs",
        "0041_reviewed_vault_import",
        "0042_movement_review",
        "0043_movement_review_assistant",
        "0044_project_resume_intent",
        ...currentSuffix.slice(0, -1),
      ]),
    /incomplete or unavailable/,
  );
});

test("Sunday week boundary remains in the current reviewed ledger", () => {
  const result = splitReviewedImportMigrations([
    "0039_people_followups_privacy",
    "0040_import_operation_proofs",
    "0041_reviewed_vault_import",
    "0042_movement_review",
    "0043_movement_review_assistant",
    "0044_project_resume_intent",
    ...currentSuffix,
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
  ]);
  assert.equal(result.libraryMetadataRetirement, true);
  assert.equal(result.workspaceAssistant, true);
  assert.equal(result.sundayWeekBoundary, true);
});

test("selected recovery accepts the migration ledger before additive boundaries", async () => {
  const migrations = await expectedMigrations();
  assert.equal(migrations.at(-1), "0080_recurring_tasks");
  assert.equal(await supportsBundleMigrations(migrations), true);
  assert.equal(await supportsBundleMigrations(migrations.slice(0, -1)), true);
});

test("Library retirement fingerprints the reduced recovery profiles", async () => {
  const profile = await recoveryProfileContract();
  assert.equal(profile.version, 1);
  assert.equal(
    profile.hash,
    "6119e457680d84bdb0589f44208c5f7e5605f6f33d19172c4601df83f09cecd7",
  );
  for (const key of [
    "user_comment",
    "original_user_comment",
    "review_stage",
    "review_priority",
  ])
    assert.equal(profile.registry.get("content_items").fields[key], undefined);
  assert.equal(profile.registry.has("review_collection_refresh_proofs"), false);
  const legacy = await recoveryProfileContract({
    legacyCompanionHarness: true,
  });
  assert.equal(
    legacy.hash,
    "d0a2ea82d0daea16fbe0943a6d489007ab30e7e860e9e5ee1f3969874dc4dc55",
  );
  assert.equal(
    legacy.registry.get("agents").fields.default_harness_id,
    undefined,
  );
  assert.equal(
    profile.registry.get("agents").fields.default_harness_id,
    "text",
  );
});

test("selected project export refuses an applied HQ graph ledger", async () => {
  const tx = async (strings) => {
    const query = strings.join(" ");
    if (query.includes("information_schema.tables"))
      return [
        { table_name: "hq_graph_migration_batches" },
        { table_name: "hq_graph_migration_entries" },
      ];
    return [{ present: true }];
  };
  await assert.rejects(
    () => assertHqGraphRecoveryBoundary(tx),
    (error) =>
      error.code === "unsupported_hq_graph_recovery" &&
      /whole PostgreSQL dump\/restore/.test(error.message),
  );
});
