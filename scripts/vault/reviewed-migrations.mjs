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
  const taskSuffix = hasProjectResumeIntent
    ? migrations.slice(projectResumeIndex + 1)
    : [];
  const hasWorkflowPromptCatalog =
    taskSuffix.at(-1) === WORKFLOW_PROMPT_CATALOG_MIGRATION;
  const suffixBeforeCatalog = hasWorkflowPromptCatalog
    ? taskSuffix.slice(0, -1)
    : taskSuffix;
  const hasRelationResolutions =
    suffixBeforeCatalog.at(-1) === NOTE_RELATION_RESOLUTIONS_MIGRATION;
  const suffixBeforeResolutions = hasRelationResolutions
    ? suffixBeforeCatalog.slice(0, -1)
    : suffixBeforeCatalog;
  const hasAgentPrompts =
    suffixBeforeResolutions.at(-1) === AGENT_PROMPTS_MIGRATION;
  const suffixBeforePrompts = hasAgentPrompts
    ? suffixBeforeResolutions.slice(0, -1)
    : suffixBeforeResolutions;
  const hasCompanionHarness =
    suffixBeforePrompts.at(-1) === COMPANION_HARNESS_MIGRATION;
  const suffixBeforeCompanion = hasCompanionHarness
    ? suffixBeforePrompts.slice(0, -1)
    : suffixBeforePrompts;
  const hasWeeklyRollover =
    suffixBeforeCompanion.at(-1) === WEEKLY_ROLLOVER_MIGRATION;
  const hasTaskArchive =
    suffixBeforeCompanion.at(hasWeeklyRollover ? -2 : -1) ===
    TASK_ARCHIVE_MIGRATION;
  const trailingMigrationCount =
    (hasTaskArchive ? 1 : 0) +
    (hasWeeklyRollover ? 1 : 0) +
    (hasCompanionHarness ? 1 : 0) +
    (hasAgentPrompts ? 1 : 0) +
    (hasRelationResolutions ? 1 : 0) +
    (hasWorkflowPromptCatalog ? 1 : 0);
  const hqSuffix = taskSuffix.slice(
    TASK_MIGRATIONS.length,
    trailingMigrationCount ? -trailingMigrationCount : undefined,
  );
  const hasHqMigration = hqSuffix.length > 0;
  if (
    hasProjectResumeIntent &&
    taskSuffix.length > 0 &&
    ((hasCompanionHarness && !hasWeeklyRollover) ||
      (hasAgentPrompts && !hasCompanionHarness) ||
      (hasRelationResolutions && !hasAgentPrompts) ||
      (hasWeeklyRollover && !hasTaskArchive) ||
      (hasTaskArchive && !hasHqMigration) ||
      taskSuffix.length < TASK_MIGRATIONS.length ||
      canonicalJson(taskSuffix.slice(0, TASK_MIGRATIONS.length)) !==
        canonicalJson(TASK_MIGRATIONS) ||
      (hasHqMigration &&
        canonicalJson(hqSuffix) !== canonicalJson(HQ_MIGRATIONS)))
  )
    throw new Error(
      "reviewed import migration ledger is incomplete or unavailable",
    );
  const suffix = migrations.slice(
    first,
    hasProjectResumeIntent ? projectResumeIndex : undefined,
  );
  const reviewedWithMovement = [
    ...REVIEWED_IMPORT_MIGRATIONS,
    ...MOVEMENT_REVIEW_MIGRATIONS,
  ];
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
    ...(taskSuffix.length && { taskPlanning: true }),
    ...(hasHqMigration && { hqMigration: true }),
    ...(hasTaskArchive && { taskArchive: true }),
    ...(hasWeeklyRollover && { weeklyRollover: true }),
    ...(hasCompanionHarness && { companionHarness: true }),
    ...(hasAgentPrompts && { agentPrompts: true }),
    ...(hasRelationResolutions && { noteRelationResolutions: true }),
    ...(hasWorkflowPromptCatalog && { workflowPromptCatalog: true }),
  };
}
