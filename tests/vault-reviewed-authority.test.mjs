import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  reviewedImportDigest,
  vaultAcceptanceChecksum,
  vaultApprovalChecksum,
  vaultPermissionSnapshot,
  vaultReconciliationChecksum,
} from "../scripts/vault/reviewed-authority.mjs";

const hash = (digit) => digit.repeat(64);

function fixture() {
  const review = {
    id: randomUUID(),
    batch_id: randomUUID(),
    owner_key: "local",
    snapshot_fingerprint: hash("1"),
    manifest_checksum: hash("2"),
    selection_fingerprint: hash("3"),
    plan_checksum: hash("4"),
  };
  review.approval_checksum = vaultApprovalChecksum(review);
  review.permission_snapshot_checksum = reviewedImportDigest(
    vaultPermissionSnapshot(review),
  );
  const batch = {
    id: review.batch_id,
    owner_key: "local",
    source_kind: "vault-snapshot",
    source_fingerprint: review.snapshot_fingerprint,
    manifest_checksum: review.manifest_checksum,
    mapping_fingerprint: review.selection_fingerprint,
    permission_snapshot: vaultPermissionSnapshot(review),
    permission_snapshot_checksum: review.permission_snapshot_checksum,
    apply_receipt_checksum: hash("5"),
    state: "applied",
    rollback_receipt_checksum: null,
    lease_owner: null,
    expected_counts: { notes: 2 },
    actual_counts: { notes: 2 },
  };
  const entries = [1, 2].map((sequence) => ({
    id: randomUUID(),
    batch_id: batch.id,
    sequence,
    status: "committed",
    destination_kind: "note",
    destination_id: randomUUID(),
    observed_version: 1,
    operation_receipt_checksum: hash("6"),
    blob_checksum_sha256: null,
  }));
  return { review, batch, entries };
}

test("approval and acceptance bind distinct exact evidence", () => {
  const { review, batch, entries } = fixture();
  const result = vaultReconciliationChecksum(review, batch, entries);
  assert.equal(
    result,
    vaultReconciliationChecksum(review, batch, entries.toReversed()),
  );
  assert.notEqual(
    result,
    vaultReconciliationChecksum(review, batch, [
      { ...entries[0], observed_version: 2 },
      entries[1],
    ]),
  );
  assert.notEqual(
    review.approval_checksum,
    vaultApprovalChecksum({
      ...review,
      plan_checksum: hash("9"),
    }),
  );
  const acceptance = {
    owner_key: "local",
    batch_id: batch.id,
    scope_review_id: review.id,
    reconciliation_checksum: result,
  };
  assert.notEqual(
    vaultAcceptanceChecksum(acceptance, review.approval_checksum),
    vaultAcceptanceChecksum(
      { ...acceptance, reconciliation_checksum: hash("8") },
      review.approval_checksum,
    ),
  );
});

test("reconciliation rejects stale scope, active writers, gaps, and incomplete entries", () => {
  const { review, batch, entries } = fixture();
  for (const changes of [
    { state: "applying" },
    { source_kind: "synthetic-vault-fixture" },
    { manifest_checksum: hash("0") },
    { permission_snapshot_checksum: hash("0") },
    { lease_owner: "writer" },
    { rollback_receipt_checksum: hash("9") },
  ]) {
    assert.throws(
      () =>
        vaultReconciliationChecksum(review, { ...batch, ...changes }, entries),
      /complete applied evidence/,
    );
  }
  assert.throws(
    () => vaultReconciliationChecksum(review, batch, entries.slice(1)),
    /lacks complete applied evidence/,
  );
  assert.throws(
    () =>
      vaultReconciliationChecksum(review, batch, [
        entries[0],
        { ...entries[1], status: "planned" },
      ]),
    /entry lacks applied evidence/,
  );
});
