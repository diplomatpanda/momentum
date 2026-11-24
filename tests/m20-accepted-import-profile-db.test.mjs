import assert from "node:assert/strict";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { validateAcceptedImportRecords } from "../scripts/m20-accepted-import-profile.mjs";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";
import { recoveryProfileContract } from "../scripts/m20-selection.mjs";
import {
  readRecoveryGraph,
  recoveryCounts,
  digestRecovery,
} from "../scripts/m20-selection-contract.mjs";
import { restoreSelectedBundle } from "../scripts/m20-selection.mjs";
import {
  recordVaultAcceptance,
  recordVaultApproval,
  vaultReconciliationChecksum,
} from "../scripts/vault/reviewed-authority.mjs";
import { withDisposableDatabase } from "./disposable-database.mjs";

const hash = (digit) => digit.repeat(64);
const owner = "local";

function acceptedSelection(batchId) {
  return { version: 1, acceptedBatchIds: [batchId] };
}

async function seedReviewedBatch(sql) {
  const {
    syntheticApplyAttestationChecksum,
    syntheticLedgerAuthorityChecksum,
  } = (await import("../scripts/vault/import-runtime.mjs")).importProofs();
  const batchId = randomUUID();
  const entryId = randomUUID();
  const receiptId = randomUUID();
  const requestId = randomUUID();
  const reviewScope = {
    batch_id: batchId,
    snapshot_fingerprint: hash("1"),
    manifest_checksum: hash("2"),
    selection_fingerprint: hash("3"),
    plan_checksum: hash("4"),
  };
  const review = await sql.begin((tx) =>
    recordVaultApproval(
      tx,
      reviewScope,
      `APPROVE ${reviewScope.plan_checksum}`,
    ),
  );
  const sourceChecksum = hash("5");
  const receiptChecksum = hash("6");
  const beforeSnapshot = {
    present: false,
    identity: null,
    owner: null,
    destination: null,
    creationProof: null,
    version: null,
    mutableFingerprint: null,
    absenceReason: "not-found",
  };
  const afterSnapshot = {
    present: true,
    identity: "vault:fixture.md",
    owner,
    destination: "note:fixture",
    creationProof: hash("a"),
    version: 1,
    mutableFingerprint: hash("b"),
  };
  const beforeFingerprint = digestRecovery(canonicalJson(beforeSnapshot));
  const afterFingerprint = digestRecovery(canonicalJson(afterSnapshot));
  const entry = {
    id: entryId,
    batch_id: batchId,
    sequence: 1,
    source_key: "vault:fixture.md",
    entry_kind: "note",
    source_path: "vault/fixture.md",
    source_checksum: sourceChecksum,
    occurrence_locator: null,
    destination_kind: null,
    destination_id: null,
    canonical_relation_id: null,
    planned_fingerprint: hash("8"),
    observed_version: null,
    decision: "create",
    status: "committed",
    candidate_destinations: [],
    provenance: { fixture: true },
    before_snapshot: beforeSnapshot,
    after_snapshot: afterSnapshot,
    reason_code: null,
    reason_evidence: {},
    retry_class: null,
    operation_receipt_checksum: receiptChecksum,
    blob_checksum_sha256: null,
  };
  const now = "2026-11-24T00:00:00.000Z";
  await sql`
    INSERT INTO import_batches
      (id, owner_key, schema_version, source_kind, fixture_revision,
       source_fingerprint, manifest_checksum, mapping_fingerprint,
       permission_snapshot, permission_snapshot_checksum, state, expected_counts,
       actual_counts,
       lease_owner, lease_fence, lease_expires_at, apply_receipt_checksum,
       created_at, applied_at, reconciled_at, updated_at)
    VALUES
      (${batchId}, ${owner}, 1, 'vault-snapshot', 'reviewed-fixture-v1',
       ${review.snapshot_fingerprint}, ${review.manifest_checksum},
       ${review.selection_fingerprint}, ${sql.json({
         operation: "reviewed-vault-pilot",
         scopeReviewId: review.id,
       })}, ${review.approval_checksum},
       'applying', ${sql.json({ note: 1 })}, ${sql.json({ note: 1 })}, 'm20-test', 1,
       now() + interval '1 hour', NULL, ${now}, NULL, NULL, ${now})
  `;
  await sql`
    INSERT INTO import_ledger_entries
      (id, batch_id, sequence, source_key, entry_kind, source_path,
       source_checksum, occurrence_locator, destination_kind, destination_id,
       canonical_relation_id, planned_fingerprint, observed_version, decision,
       status, candidate_destinations, provenance, before_snapshot, after_snapshot,
       reason_code, reason_evidence, retry_class, operation_receipt_checksum,
       blob_checksum_sha256, created_at, updated_at)
    VALUES
      (${entry.id}, ${entry.batch_id}, ${entry.sequence}, ${entry.source_key},
       ${entry.entry_kind}, ${entry.source_path}, ${entry.source_checksum},
       ${entry.occurrence_locator}, ${entry.destination_kind}, ${entry.destination_id},
       ${entry.canonical_relation_id}, ${entry.planned_fingerprint},
        ${entry.observed_version}, ${entry.decision}, ${entry.status},
       ${sql.json(entry.candidate_destinations)}, ${sql.json(entry.provenance)},
       ${entry.before_snapshot}, ${entry.after_snapshot}, ${entry.reason_code},
       ${sql.json(entry.reason_evidence)}, ${entry.retry_class},
       ${entry.operation_receipt_checksum}, ${entry.blob_checksum_sha256},
       ${now}, ${now})
  `;
  await sql`
    INSERT INTO import_operation_receipts
      (id, batch_id, sequence, entry_id, operation, request_id,
       before_fingerprint, after_fingerprint, result, reason_code,
       receipt_checksum, created_at)
    VALUES
      (${receiptId}, ${batchId}, 1, ${entryId}, 'apply', ${requestId},
        ${beforeFingerprint}, ${afterFingerprint}, 'created', NULL,
        ${receiptChecksum}, ${now})
  `;
  await sql`
    INSERT INTO import_apply_receipt_proofs
      (batch_id, sequence, entry_id, request_id, lease_fence,
       canonical_apply_hash, evidence, created_at)
    VALUES
      (${batchId}, 1, ${entryId}, ${requestId}, 1, ${receiptChecksum},
       ${sql.json({
         kind: "m26-apply-receipt-v1",
         batchId,
         sequence: 1,
         entryId,
         requestId,
         result: "created",
         beforeFingerprint,
         afterFingerprint,
         reasonCode: null,
       })}, ${now})
  `;
  const [applyingBatch] = await sql`
    SELECT * FROM import_batches WHERE id = ${batchId}
  `;
  const [storedEntry] = await sql`
    SELECT * FROM import_ledger_entries WHERE id = ${entryId}
  `;
  const ledgerAuthorityChecksum = syntheticLedgerAuthorityChecksum({
    batch: applyingBatch,
    entries: [storedEntry],
  });
  const attestationChecksum = syntheticApplyAttestationChecksum({
    batchId,
    permissionSnapshotChecksum: applyingBatch.permission_snapshot_checksum,
    ledgerAuthorityChecksum,
    entries: [
      {
        sequence: 1,
        entryId,
        requestId,
        result: "created",
        status: "committed",
        beforeFingerprint,
        afterFingerprint,
        beforeSnapshot,
        afterSnapshot,
        receiptChecksum,
      },
    ],
  });
  await sql`
    UPDATE import_batches
       SET state = 'applied', lease_owner = NULL, lease_expires_at = NULL,
           apply_receipt_checksum = ${attestationChecksum},
           applied_at = ${now}, reconciled_at = ${now}, updated_at = ${now}
     WHERE id = ${batchId}
  `;
  const [batch] = await sql`SELECT * FROM import_batches WHERE id = ${batchId}`;
  const reconciliationChecksum = vaultReconciliationChecksum(review, batch, [
    entry,
  ]);
  const acceptance = await sql.begin((tx) =>
    recordVaultAcceptance(
      tx,
      review,
      reconciliationChecksum,
      `ACCEPT ${reconciliationChecksum}`,
    ),
  );
  return { batchId, entry, review, batch, acceptance };
}

test(
  "accepted reviewed-vault profile round-trips a proof-backed batch before asset publication",
  {
    skip: process.platform !== "linux" || !process.env.TEST_DATABASE_URL,
    timeout: 120_000,
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "momentum-m20-accepted-db-"));
    const bundle = join(root, "bundle");
    await mkdir(join(bundle, "attachments"), { recursive: true, mode: 0o700 });
    try {
      await withDisposableDatabase(
        "momentum_m20_accept_source",
        async (source) => {
          const seeded = await seedReviewedBatch(source.sql);
          const profile = await recoveryProfileContract({
            acceptedImport: true,
          });
          const selection = acceptedSelection(seeded.batchId);
          const records = await source.sql.begin((tx) =>
            readRecoveryGraph(tx, profile.registry, selection),
          );
          validateAcceptedImportRecords(records, selection);
          assert.equal(
            records.some((row) => row.type === "import_scope_acceptances"),
            true,
          );
          const proof = records.find(
            (row) => row.type === "import_apply_receipt_proofs",
          ).data;
          const receipt = records.find(
            (row) => row.type === "import_operation_receipts",
          ).data;
          assert.equal(proof.canonical_apply_hash, receipt.receipt_checksum);

          const recordsBytes = Buffer.from(
            records.map((record) => canonicalJson(record)).join("\n") + "\n",
            "utf8",
          );
          await writeFile(join(bundle, "records.jsonl"), recordsBytes, {
            mode: 0o600,
          });
          await writeFile(
            join(bundle, "manifest.json"),
            `${JSON.stringify(
              {
                format: "momentum-selected-recovery",
                schemaVersion: 1,
                profileId: profile.id,
                profileVersion: profile.version,
                profileHash: profile.hash,
                generatedAt: "2026-11-24T00:00:00.000Z",
                sourceMigrations:
                  await source.sql`SELECT id FROM schema_migrations ORDER BY id`.then(
                    (rows) => rows.map((row) => row.id),
                  ),
                selection,
                recordCounts: recoveryCounts(records),
                recordsSha256: digestRecovery(recordsBytes),
                attachments: [],
              },
              null,
              2,
            )}\n`,
            { mode: 0o600 },
          );

          await withDisposableDatabase(
            "momentum_m20_accept_dest",
            async (destination) => {
              const restored = await restoreSelectedBundle({
                sandbox: destination.restoreSandbox,
                bundleDirectory: bundle,
                assetRoot: destination.assetRoot,
              });
              assert.equal(restored.mode, "restored");
              const [counts] = await destination.sql`
              SELECT
                (SELECT count(*) FROM import_batches) AS batches,
                (SELECT count(*) FROM import_apply_receipt_proofs) AS proofs,
                (SELECT count(*) FROM import_scope_acceptances) AS acceptances
            `;
              assert.deepEqual(
                Object.fromEntries(
                  Object.entries(counts).map(([key, value]) => [
                    key,
                    Number(value),
                  ]),
                ),
                { batches: 1, proofs: 1, acceptances: 1 },
              );
              const [readback] = await destination.sql`
              SELECT b.state, b.reconciled_at, p.canonical_apply_hash,
                     r.receipt_checksum, a.acceptance_checksum
                FROM import_batches b
                JOIN import_apply_receipt_proofs p ON p.batch_id = b.id
                JOIN import_operation_receipts r ON r.request_id = p.request_id
                JOIN import_scope_acceptances a ON a.batch_id = b.id
               WHERE b.id = ${seeded.batchId}
            `;
              assert.equal(readback.state, "applied");
              assert.ok(readback.reconciled_at);
              assert.equal(
                readback.canonical_apply_hash,
                readback.receipt_checksum,
              );
              assert.equal(
                readback.acceptance_checksum,
                seeded.acceptance.acceptance_checksum,
              );
              assert.deepEqual(
                await (
                  await import("node:fs/promises")
                ).readdir(destination.assetRoot),
                [],
              );
            },
          );
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
