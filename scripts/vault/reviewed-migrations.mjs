import { canonicalJson } from "../m20-canonical-json.mjs";

export const REVIEWED_IMPORT_MIGRATIONS = Object.freeze([
  "0040_import_operation_proofs",
  "0041_reviewed_vault_import",
]);
export const MOVEMENT_REVIEW_MIGRATIONS = Object.freeze([
  "0042_movement_review",
  "0043_movement_review_assistant",
]);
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
  const hasProjectResumeIntent =
    migrations.at(-1) === "0044_project_resume_intent";
  const suffix = migrations.slice(
    first,
    hasProjectResumeIntent ? -1 : undefined,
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
  };
}
