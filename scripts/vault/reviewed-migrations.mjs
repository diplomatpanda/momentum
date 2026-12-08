import { canonicalJson } from "../m20-canonical-json.mjs";

export const REVIEWED_IMPORT_MIGRATIONS = Object.freeze([
  "0040_import_operation_proofs",
  "0041_reviewed_vault_import",
]);
export const MOVEMENT_REVIEW_MIGRATIONS = Object.freeze([
  "0042_movement_review",
  "0043_movement_review_assistant",
]);
const PROJECT_RESUME_MIGRATION = "0044_project_resume_intent";
const TASK_MIGRATIONS = Object.freeze([
  "0045_task_prerequisites",
  "0046_quest_groups",
  "0047_weekly_work_items",
]);
export const HQ_MIGRATIONS = Object.freeze([
  "0048_project_hierarchy",
  "0049_library_note_subtypes",
  "0050_weekly_note_reviews",
  "0051_hq_migration",
  "0052_hq_graph",
  "0053_weekly_movement_review_bridge",
]);
export const TASK_ARCHIVE_MIGRATION = "0054_task_archive";
export const WEEKLY_ROLLOVER_MIGRATION = "0055_weekly_rollover";
export const COMPANION_HARNESS_MIGRATION = "0056_companion_default_harness";
export const AGENT_PROMPTS_MIGRATION = "0057_agent_prompts";
export const NOTE_RELATION_RESOLUTIONS_MIGRATION =
  "0058_note_relation_resolutions";
export const WORKFLOW_PROMPT_CATALOG_MIGRATION = "0059_workflow_prompt_catalog";
export const LIBRARY_METADATA_RETIREMENT_MIGRATION =
  "0076_retire_library_metadata";
export const WORKSPACE_ASSISTANT_MIGRATION = "0077_workspace_assistant";
export const SUNDAY_WEEK_BOUNDARY_MIGRATION = "0078_sunday_week_boundary";
export const HABIT_TRACKING_MIGRATION = "0079_habits";
export const RECURRING_TASK_MIGRATION = "0080_recurring_tasks";
export const MOVEMENT_REVIEW_TABLES = Object.freeze([
  "movement_review_action_receipts",
  "movement_review_assistant_turns",
  "movement_review_conversions",
  "movement_review_items",
  "movement_review_sources",
  "movement_review_tombstones",
]);
export const REVIEWED_IMPORT_TABLES = Object.freeze([
  "import_apply_receipt_proofs",
  "import_rollback_authorizations",
  "import_rollback_receipt_proofs",
  "import_scope_reviews",
  "import_scope_revocations",
  "import_scope_acceptances",
]);

export function splitReviewedImportMigrations(migrations) {
  const first = migrations.findIndex((id) => /^004[0-3]_/u.test(id));
  if (first === -1) return { base: migrations, reviewed: false };
  const projectResumeIndex = migrations.indexOf(PROJECT_RESUME_MIGRATION);
  const hasProjectResumeIntent = projectResumeIndex !== -1;
  // Historical disposable schemas can remove the promoted 0044 marker while
  // retaining later additive migrations. Identify the reviewed prefix before
  // validating that later tail instead of treating the entire suffix as the
  // reviewed import ledger.
  const reviewedWithMovement = [
    ...REVIEWED_IMPORT_MIGRATIONS,
    ...MOVEMENT_REVIEW_MIGRATIONS,
  ];
  const reviewedOnlyPrefix = migrations.slice(
    first,
    first + REVIEWED_IMPORT_MIGRATIONS.length,
  );
  const movementPrefix = migrations.slice(
    first,
    first + reviewedWithMovement.length,
  );
  const reviewedPrefixLength =
    canonicalJson(movementPrefix) === canonicalJson(reviewedWithMovement)
      ? reviewedWithMovement.length
      : canonicalJson(reviewedOnlyPrefix) ===
          canonicalJson(REVIEWED_IMPORT_MIGRATIONS)
        ? REVIEWED_IMPORT_MIGRATIONS.length
        : 0;
  const reviewedTailStart = first + reviewedPrefixLength;
  const taskSuffix = hasProjectResumeIntent
    ? migrations.slice(projectResumeIndex + 1)
    : migrations.slice(reviewedTailStart);
  const milestones = [
    [TASK_MIGRATIONS, "taskPlanning"],
    [HQ_MIGRATIONS, "hqMigration"],
    [[TASK_ARCHIVE_MIGRATION], "taskArchive"],
    [[WEEKLY_ROLLOVER_MIGRATION], "weeklyRollover"],
    [[COMPANION_HARNESS_MIGRATION], "companionHarness"],
    [[AGENT_PROMPTS_MIGRATION], "agentPrompts"],
    [[NOTE_RELATION_RESOLUTIONS_MIGRATION], "noteRelationResolutions"],
    [[WORKFLOW_PROMPT_CATALOG_MIGRATION], "workflowPromptCatalog"],
    [["0060_native_source_provenance"], "nativeSources"],
    [["0061_scratch_conversion_undo"], "scratchUndo"],
    [["0062_product_workflows"], "productWorkflows"],
    [["0063_workflow_prompt_extensions"], "workflowPromptExtensions"],
    [["0064_m17_live_scope_compatibility"], "movementScopeCompatibility"],
    [["0065_offline_sync"], "offlineSync"],
    [["0066_image_storage_representations"], "imageStorageRepresentations"],
    [["0067_attachment_upload_sessions"], "attachmentUploadSessions"],
    [["0068_offline_operation_receipts"], "offlineOperationReceipts"],
    // M28's wire-identity extension is additive to the upload session.
    [["0069_attachment_upload_wire_identity"], "attachmentUploadWireIdentity"],
    [
      ["0070_m17_scope_restore_qualification"],
      "movementScopeRestoreQualification",
    ],
    [["0071_offline_restore_generation"], "offlineRestoreGeneration"],
    [["0072_scratch_task_receipt_provenance"], "scratchTaskReceiptProvenance"],
    [["0073_crew_profiles_assets"], "crewProfilesAssets"],
    [["0074_generalist_run_identity"], "generalistRunIdentity"],
    [["0075_generalist_prompt"], "generalistPrompt"],
    [[LIBRARY_METADATA_RETIREMENT_MIGRATION], "libraryMetadataRetirement"],
    [[WORKSPACE_ASSISTANT_MIGRATION], "workspaceAssistant"],
    [[SUNDAY_WEEK_BOUNDARY_MIGRATION], "sundayWeekBoundary"],
    [[HABIT_TRACKING_MIGRATION], "habitTracking"],
    [[RECURRING_TASK_MIGRATION], "recurringTaskTracking"],
  ];
  const applied = {};
  let offset = 0;
  for (const [ids, name] of milestones) {
    if (offset === taskSuffix.length) break;
    if (
      canonicalJson(taskSuffix.slice(offset, offset + ids.length)) !==
      canonicalJson(ids)
    )
      throw new Error(
        "reviewed import migration ledger is incomplete or unavailable",
      );
    applied[name] = true;
    offset += ids.length;
  }
  if (offset !== taskSuffix.length)
    throw new Error(
      "reviewed import migration ledger is incomplete or unavailable",
    );
  const suffix = migrations.slice(
    first,
    hasProjectResumeIntent ? projectResumeIndex : reviewedTailStart,
  );
  const reviewedOnly =
    canonicalJson(suffix) === canonicalJson(REVIEWED_IMPORT_MIGRATIONS);
  const movementReviewed =
    canonicalJson(suffix) === canonicalJson(reviewedWithMovement);
  if (
    migrations[first - 1] !== "0039_people_followups_privacy" ||
    (!reviewedOnly && !movementReviewed) ||
    (hasProjectResumeIntent && !movementReviewed)
  )
    throw new Error(
      "reviewed import migration ledger is incomplete or unavailable",
    );
  return {
    base: migrations.slice(0, first),
    reviewed: true,
    movementReview: movementReviewed,
    ...applied,
  };
}
