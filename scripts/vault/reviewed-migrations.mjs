import { canonicalJson } from "../m20-canonical-json.mjs";

export const REVIEWED_IMPORT_MIGRATIONS = Object.freeze([
  "0040_import_operation_proofs",
  "0041_reviewed_vault_import",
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
  const first = migrations.findIndex((id) => /^004[01]_/u.test(id));
  if (first === -1) return { base: migrations, reviewed: false };
  if (
    migrations[first - 1] !== "0039_people_followups_privacy" ||
    canonicalJson(migrations.slice(first)) !==
      canonicalJson(REVIEWED_IMPORT_MIGRATIONS)
  )
    throw new Error(
      "reviewed import migration ledger is incomplete or unavailable",
    );
  return { base: migrations.slice(0, first), reviewed: true };
}
