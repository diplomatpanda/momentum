import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "../m20-canonical-json.mjs";

const HASH = /^[0-9a-f]{64}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function reviewedImportDigest(value) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function approvalScope({
  batch_id,
  snapshot_fingerprint,
  manifest_checksum,
  selection_fingerprint,
  plan_checksum,
  acquisition_fingerprint = null,
}) {
  if (
    !UUID.test(batch_id) ||
    ![
      snapshot_fingerprint,
      manifest_checksum,
      selection_fingerprint,
      plan_checksum,
    ].every((value) => typeof value === "string" && HASH.test(value)) ||
    (acquisition_fingerprint !== null && !HASH.test(acquisition_fingerprint))
  )
    throw new Error("invalid reviewed import scope");
  return {
    batch_id,
    snapshot_fingerprint,
    manifest_checksum,
    selection_fingerprint,
    plan_checksum,
    acquisition_fingerprint,
  };
}

export function vaultPermissionSnapshot(review) {
  return {
    version: 1,
    operation: "reviewed-vault-pilot",
    ownerKey: "local",
    scopeReviewId: review.id,
    batchId: review.batch_id,
    snapshotFingerprint: review.snapshot_fingerprint,
    manifestChecksum: review.manifest_checksum,
    selectionFingerprint: review.selection_fingerprint,
    planChecksum: review.plan_checksum,
    acquisitionFingerprint: review.acquisition_fingerprint ?? null,
    maxEntries: 64,
    maxAttachments: 1,
    destinationKinds: [
      "project",
      "quest",
      "note",
      "note-relation",
      "content-item-attachment",
    ],
  };
}

export function vaultApprovalChecksum(review) {
  if (!UUID.test(review.id) || review.owner_key !== "local")
    throw new Error("invalid reviewed import approval");
  return reviewedImportDigest({
    format: "momentum.vault-approval.v1",
    id: review.id,
    owner_key: review.owner_key,
    permission_checksum: reviewedImportDigest(vaultPermissionSnapshot(review)),
    ...approvalScope(review),
  });
}

export function vaultAcceptanceChecksum(acceptance, approvalChecksum) {
  if (
    acceptance.owner_key !== "local" ||
    !UUID.test(acceptance.batch_id) ||
    !UUID.test(acceptance.scope_review_id) ||
    !HASH.test(acceptance.reconciliation_checksum) ||
    !HASH.test(approvalChecksum)
  )
    throw new Error("invalid reviewed import acceptance");
  return reviewedImportDigest({
    format: "momentum.vault-acceptance.v1",
    owner_key: acceptance.owner_key,
    batch_id: acceptance.batch_id,
    scope_review_id: acceptance.scope_review_id,
    reconciliation_checksum: acceptance.reconciliation_checksum,
    approval_checksum: approvalChecksum,
  });
}

export function vaultReconciliationChecksum(review, batch, entries) {
  const expectedCounts = batch.expected_counts;
  if (
    review.batch_id !== batch.id ||
    batch.owner_key !== "local" ||
    batch.source_kind !== "vault-snapshot" ||
    batch.state !== "applied" ||
    batch.lease_owner != null ||
    batch.rollback_receipt_checksum != null ||
    batch.source_fingerprint !== review.snapshot_fingerprint ||
    batch.manifest_checksum !== review.manifest_checksum ||
    batch.mapping_fingerprint !== review.selection_fingerprint ||
    batch.permission_snapshot_checksum !==
      review.permission_snapshot_checksum ||
    batch.permission_snapshot_checksum !==
      reviewedImportDigest(vaultPermissionSnapshot(review)) ||
    canonicalJson(batch.permission_snapshot) !==
      canonicalJson(vaultPermissionSnapshot(review)) ||
    vaultApprovalChecksum(review) !== review.approval_checksum ||
    !HASH.test(batch.apply_receipt_checksum) ||
    entries.length < 1 ||
    entries.length > 64 ||
    !expectedCounts ||
    Object.values(expectedCounts).some(
      (count) => !Number.isSafeInteger(count) || count < 0,
    ) ||
    Object.values(expectedCounts).reduce((total, count) => total + count, 0) !==
      entries.length ||
    canonicalJson(expectedCounts) !== canonicalJson(batch.actual_counts)
  )
    throw new Error("reviewed import lacks complete applied evidence");
  const ordered = [...entries].sort((a, b) => a.sequence - b.sequence);
  const results = ordered.map((entry, index) => {
    if (
      entry.batch_id !== batch.id ||
      entry.sequence !== index + 1 ||
      !["committed", "unchanged", "unresolved"].includes(entry.status) ||
      !HASH.test(entry.operation_receipt_checksum)
    )
      throw new Error("reviewed import entry lacks applied evidence");
    return {
      id: entry.id,
      sequence: entry.sequence,
      status: entry.status,
      destination_kind: entry.destination_kind,
      destination_id: entry.destination_id,
      observed_version: entry.observed_version,
      receipt_checksum: entry.operation_receipt_checksum,
      blob_checksum: entry.blob_checksum_sha256,
    };
  });
  return reviewedImportDigest({
    format: "momentum.vault-reconciliation.v1",
    batch_id: batch.id,
    approval_checksum: review.approval_checksum,
    apply_receipt_checksum: batch.apply_receipt_checksum,
    results,
  });
}

export async function lockVaultBatch(tx, batchId) {
  if (!UUID.test(batchId)) throw new Error("invalid reviewed import batch");
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"momentum:m26:vault:" + batchId}, 0))`;
}

export async function readVaultApproval(tx, scope) {
  const expected = approvalScope(scope);
  const [review] = await tx`
    SELECT * FROM import_scope_reviews
    WHERE batch_id = ${expected.batch_id} AND owner_key = 'local' FOR UPDATE
  `;
  if (
    !review ||
    canonicalJson(approvalScope(review)) !== canonicalJson(expected) ||
    review.approval_checksum !== vaultApprovalChecksum(review) ||
    review.permission_snapshot_checksum !==
      reviewedImportDigest(vaultPermissionSnapshot(review))
  )
    throw new Error("reviewed import approval is missing or stale");
  const [revoked] = await tx`
    SELECT 1 FROM import_scope_revocations WHERE scope_review_id = ${review.id}
  `;
  if (revoked) throw new Error("reviewed import approval has been revoked");
  return review;
}

export async function recordVaultApproval(tx, scope, confirmation) {
  const expected = approvalScope(scope);
  if (confirmation !== `APPROVE ${expected.plan_checksum}`)
    throw new Error("reviewed import requires the exact approval confirmation");
  await lockVaultBatch(tx, expected.batch_id);
  const review = { id: randomUUID(), owner_key: "local", ...expected };
  const approval = {
    ...review,
    permission_snapshot_checksum: reviewedImportDigest(
      vaultPermissionSnapshot(review),
    ),
    approval_checksum: vaultApprovalChecksum(review),
  };
  await tx`
    INSERT INTO import_scope_reviews ${tx(approval)}
    ON CONFLICT (batch_id) DO NOTHING
  `;
  return readVaultApproval(tx, expected);
}

export async function recordVaultAcceptance(
  tx,
  scope,
  resultChecksum,
  confirmation,
) {
  if (!HASH.test(resultChecksum) || confirmation !== `ACCEPT ${resultChecksum}`)
    throw new Error(
      "reviewed import requires the exact acceptance confirmation",
    );
  await lockVaultBatch(tx, scope.batch_id);
  const review = await readVaultApproval(tx, scope);
  const [batch] = await tx`
    SELECT * FROM import_batches WHERE id = ${scope.batch_id} FOR UPDATE
  `;
  if (!batch?.reconciled_at)
    throw new Error("import acceptance requires a reconciled batch");
  const entries = await tx`
    SELECT * FROM import_ledger_entries WHERE batch_id = ${batch.id}
    ORDER BY sequence FOR UPDATE
  `;
  if (vaultReconciliationChecksum(review, batch, entries) !== resultChecksum)
    throw new Error("reviewed import result has changed");
  const acceptance = {
    batch_id: review.batch_id,
    scope_review_id: review.id,
    owner_key: "local",
    reconciliation_checksum: resultChecksum,
  };
  const checksum = vaultAcceptanceChecksum(
    acceptance,
    review.approval_checksum,
  );
  await tx`
    INSERT INTO import_scope_acceptances ${tx({ ...acceptance, acceptance_checksum: checksum })}
    ON CONFLICT (batch_id) DO NOTHING
  `;
  const [recorded] = await tx`
    SELECT * FROM import_scope_acceptances WHERE batch_id = ${review.batch_id}
  `;
  if (!recorded || recorded.acceptance_checksum !== checksum)
    throw new Error("reviewed import acceptance has changed");
  return recorded;
}
