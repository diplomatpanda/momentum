import assert from "node:assert/strict";
import { test } from "node:test";
import { recoveryProfileContract } from "../scripts/m20-selection.mjs";
import {
  acceptedImportRegistry,
  validateAcceptedImportRecords,
} from "../scripts/m20-accepted-import-profile.mjs";
import {
  reviewedImportDigest,
  vaultAcceptanceChecksum,
  vaultApprovalChecksum,
  vaultPermissionSnapshot,
  vaultReconciliationChecksum,
} from "../scripts/vault/reviewed-authority.mjs";

const uuid = (last) => `00000000-0000-4000-8000-0000000000${last}`;
const hash = (char) => char.repeat(64);

function acceptedRecords() {
  const batchId = uuid("01");
  const review = {
    id: uuid("02"),
    batch_id: batchId,
    owner_key: "local",
    snapshot_fingerprint: hash("a"),
    manifest_checksum: hash("b"),
    selection_fingerprint: hash("c"),
    plan_checksum: hash("d"),
    approval_checksum: null,
    created_at: "2026-11-24T00:00:00.000Z",
  };
  review.approval_checksum = vaultApprovalChecksum(review);
  review.permission_snapshot_checksum = reviewedImportDigest(
    vaultPermissionSnapshot(review),
  );
  const batch = {
    id: batchId,
    owner_key: "local",
    source_kind: "vault-snapshot",
    fixture_revision: "reviewed-vault-fixture-v1",
    permission_snapshot: vaultPermissionSnapshot(review),
    state: "applied",
    expected_counts: { note: 1 },
    actual_counts: { note: 1 },
    lease_owner: null,
    rollback_receipt_checksum: null,
    source_fingerprint: review.snapshot_fingerprint,
    manifest_checksum: review.manifest_checksum,
    mapping_fingerprint: review.selection_fingerprint,
    permission_snapshot_checksum: review.permission_snapshot_checksum,
    apply_receipt_checksum: hash("e"),
    reconciled_at: "2026-11-24T00:01:00.000Z",
  };
  const entry = {
    id: uuid("03"),
    batch_id: batchId,
    sequence: 1,
    status: "committed",
    destination_kind: "note",
    destination_id: uuid("04"),
    observed_version: 1,
    operation_receipt_checksum: hash("f"),
    blob_checksum_sha256: null,
  };
  const acceptance = {
    batch_id: batchId,
    scope_review_id: review.id,
    owner_key: "local",
    reconciliation_checksum: vaultReconciliationChecksum(review, batch, [
      entry,
    ]),
    acceptance_checksum: null,
    created_at: "2026-11-24T00:02:00.000Z",
  };
  acceptance.acceptance_checksum = vaultAcceptanceChecksum(
    acceptance,
    review.approval_checksum,
  );
  return {
    selection: { version: 1, acceptedBatchIds: [batchId] },
    records: [
      { type: "import_batches", data: batch },
      { type: "import_scope_reviews", data: review },
      { type: "import_ledger_entries", data: entry },
      { type: "import_scope_acceptances", data: acceptance },
    ],
  };
}

test("accepted import overlay preserves the v1 and collection profile hashes", async () => {
  assert.equal(
    (await recoveryProfileContract()).hash,
    "90fc986a2a3fc6f03e4424e41b2b351b12e7d122e6fe8353969df62b3fed3cac",
  );
  assert.equal(
    (await recoveryProfileContract({ collection: true })).hash,
    "c9e6d9820634b197961b590f76db5b1b7cfe58e6c521b102e56cfdbfc8c3996a",
  );
  const accepted = await recoveryProfileContract({ acceptedImport: true });
  assert.ok(accepted.registry.has("content_item_gallery_occurrences"));
  assert.ok(
    !(await recoveryProfileContract()).registry.has(
      "content_item_gallery_occurrences",
    ),
  );
  assert.ok(accepted.registry.has("import_scope_reviews"));
  assert.ok(accepted.registry.has("import_scope_acceptances"));
  assert.ok(accepted.registry.has("import_scope_revocations"));
});

test("accepted import proof requires the exact reconciled, unrevoked acceptance", () => {
  const fixture = acceptedRecords();
  assert.doesNotThrow(() =>
    validateAcceptedImportRecords(fixture.records, fixture.selection),
  );

  const missingAcceptance = fixture.records.filter(
    (row) => row.type !== "import_scope_acceptances",
  );
  assert.throws(
    () => validateAcceptedImportRecords(missingAcceptance, fixture.selection),
    /selection and records disagree/,
  );

  const revoked = [
    ...fixture.records,
    {
      type: "import_scope_revocations",
      data: {
        scope_review_id: fixture.records.find(
          (row) => row.type === "import_scope_reviews",
        ).data.id,
        created_at: "2026-11-24T00:03:00.000Z",
      },
    },
  ];
  assert.throws(
    () => validateAcceptedImportRecords(revoked, fixture.selection),
    /revoked/,
  );

  const changed = fixture.records.map((row) =>
    row.type === "import_scope_acceptances"
      ? { ...row, data: { ...row.data, reconciliation_checksum: hash("0") } }
      : row,
  );
  assert.throws(
    () => validateAcceptedImportRecords(changed, fixture.selection),
    /reconciliation acceptance/,
  );
});

test("accepted registry keeps scope evidence path-free and owner scoped", async () => {
  const base = (await recoveryProfileContract()).registry;
  const registry = acceptedImportRegistry(base);
  for (const table of [
    "import_scope_reviews",
    "import_scope_acceptances",
    "import_scope_revocations",
  ]) {
    const fields = Object.keys(registry.get(table).fields);
    assert.equal(
      fields.some((field) => /path/i.test(field)),
      false,
    );
  }
  assert.equal(registry.get("import_scope_reviews").fields.owner_key, "owner");
});
