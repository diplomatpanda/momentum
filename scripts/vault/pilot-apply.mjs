import { createHash, randomUUID } from "node:crypto";
import { importProofs } from "./import-runtime.mjs";
import {
  lockVaultBatch,
  readVaultApproval,
  reviewedImportDigest,
  vaultPermissionSnapshot,
} from "./reviewed-authority.mjs";
import { materializePilotEntry, linkPilotSources } from "./pilot-records.mjs";

const LEASE_MS = 120_000;

export function bindPilotPlan(scope, plan) {
  return {
    ...scope,
    plan_checksum: reviewedImportDigest({
      kind: "momentum.vault-write-plan.v1",
      source_plan_checksum: scope.plan_checksum,
      entries: plan.entries,
    }),
  };
}

function entryShape(entry, index) {
  if (
    entry.sequence !== index + 1 ||
    !["project", "quest", "note", "attachment", "link"].includes(
      entry.entryKind,
    ) ||
    !["create", "link", "unresolved"].includes(entry.decision)
  )
    throw new Error("reviewed import plan contains an unsupported entry");
  return {
    id: entry.id,
    sequence: entry.sequence,
    source_key: entry.sourceKey,
    entry_kind: entry.entryKind,
    source_path: entry.sourcePath,
    source_checksum: entry.sourceChecksum,
    occurrence_locator: entry.occurrenceLocator ?? null,
    destination_kind: entry.destinationKind ?? null,
    destination_id: entry.destinationId ?? null,
    planned_fingerprint: reviewedImportDigest(entry),
    decision: entry.decision,
    provenance: {
      kind: "reviewed-vault-pilot",
      sourceKey: entry.sourceKey,
      sourceChecksum: entry.sourceChecksum,
      ...(entry.destinationKind === "note" && entry.mapping?.reuse
        ? { borrowed: true }
        : {}),
      ...(["project", "quest"].includes(entry.destinationKind) &&
      entry.mapping.libraryLinks
        ? {
            libraryItemIds: entry.mapping.libraryLinks.map(
              ({ sourceItemId }) => sourceItemId,
            ),
          }
        : {}),
    },
    candidate_destinations: entry.candidateDestinations ?? [],
    reason_code:
      entry.decision === "unresolved" ? "unresolved-source-target" : null,
    retry_class: entry.decision === "unresolved" ? "new-review" : null,
    blob_checksum_sha256:
      entry.entryKind === "attachment" && entry.decision === "create"
        ? entry.mapping.blobChecksum
        : null,
  };
}

function countEntries(entries) {
  const count = { projects: 0, quests: 0, notes: 0, attachments: 0, links: 0 };
  for (const entry of entries) count[entry.entry_kind + "s"]++;
  return count;
}

async function reserve(tx, scope, entries) {
  await lockVaultBatch(tx, scope.batch_id);
  const review = await readVaultApproval(tx, scope);
  const [batch] =
    await tx`SELECT * FROM import_batches WHERE id = ${scope.batch_id} FOR UPDATE`;
  if (batch) return batch;
  const count = countEntries(entries);
  const revision = review.acquisition_fingerprint
    ? "reviewed-vault-pilot-v1"
    : "reviewed-vault-fixture-v1";
  const [pending] = await tx`
    INSERT INTO import_batches (
      id, schema_version, source_kind, fixture_revision, source_fingerprint,
      manifest_checksum, mapping_fingerprint, permission_snapshot,
      permission_snapshot_checksum, expected_counts
    ) VALUES (
      ${scope.batch_id}, 1, 'vault-snapshot', ${revision},
      ${scope.snapshot_fingerprint}, ${scope.manifest_checksum}, ${scope.selection_fingerprint},
      ${tx.json(vaultPermissionSnapshot(review))},
      ${review.permission_snapshot_checksum}, ${tx.json(count)}
    ) RETURNING *
  `;
  for (const entry of entries) {
    const row = {
      ...entry,
      batch_id: scope.batch_id,
      provenance: tx.json(entry.provenance),
      candidate_destinations: tx.json(entry.candidate_destinations),
    };
    await tx`INSERT INTO import_ledger_entries ${tx(row)}`;
  }
  return pending;
}

async function readLedger(tx, scope, entries) {
  const rows = await tx`
    SELECT * FROM import_ledger_entries WHERE batch_id = ${scope.batch_id}
    ORDER BY sequence FOR UPDATE
  `;
  if (
    rows.length !== entries.length ||
    rows.some((row, i) =>
      Object.keys(entries[i]).some(
        (key) =>
          reviewedImportDigest(row[key]) !==
          reviewedImportDigest(entries[i][key]),
      ),
    )
  )
    throw new Error("reviewed import ledger disagrees with the approved plan");
  return rows;
}

function snapshotHash(proofs, value) {
  return createHash("sha256").update(proofs.stableJson(value)).digest("hex");
}

export async function applyReviewedPilot(sql, sourceScope, plan, snapshot) {
  if (
    !Array.isArray(plan.entries) ||
    !plan.entries.length ||
    plan.entries.length > 64
  )
    throw new Error("reviewed import plan exceeds the pilot bound");
  const proofs = importProofs();
  const scope = bindPilotPlan(sourceScope, plan);
  const planned = plan.entries.map(entryShape);
  await sql.begin((tx) => reserve(tx, scope, planned));
  return sql.begin(async (tx) => {
    await tx`SET LOCAL TIME ZONE 'UTC'`;
    await tx`SET LOCAL lock_timeout = '10s'`;
    await tx`SET LOCAL statement_timeout = '90s'`;
    await lockVaultBatch(tx, scope.batch_id);
    await readVaultApproval(tx, scope);
    const [current] =
      await tx`SELECT * FROM import_batches WHERE id = ${scope.batch_id} FOR UPDATE`;
    if (current?.state === "applied") {
      await proofs.assertSyntheticAppliedBatchProofInTransaction(tx, {
        batchId: current.id,
        expectedApplyReceiptChecksum: current.apply_receipt_checksum,
      });
      return {
        mode: "replay",
        batchId: current.id,
        applyReceiptChecksum: current.apply_receipt_checksum,
      };
    }
    if (current?.state !== "pending" || current.lease_owner)
      throw new Error("reviewed import is not available for application");
    await readLedger(tx, scope, planned);
    const borrowedNoteIds = new Set(
      plan.entries
        .filter(
          (entry) => entry.destinationKind === "note" && entry.mapping?.reuse,
        )
        .map((entry) => entry.destinationId),
    );
    if (
      plan.entries.some(
        (entry) =>
          entry.entryKind === "link" &&
          borrowedNoteIds.has(entry.mapping?.sourceItemId),
      )
    )
      throw new Error("reviewed borrowed note cannot own a new relation");
    const leaseOwner = randomUUID();
    const [lease] = await tx`
      UPDATE import_batches
      SET state = 'applying', lease_owner = ${leaseOwner}, lease_fence = lease_fence + 1,
          lease_expires_at = clock_timestamp() + (${LEASE_MS}::integer * interval '1 millisecond')
      WHERE id = ${scope.batch_id} RETURNING lease_fence
    `;
    const leaseFence = Number(lease.lease_fence);
    const attestationEntries = [];
    for (const entry of plan.entries) {
      const materialized = await materializePilotEntry(tx, entry, {
        scope,
        snapshot,
        leaseFence,
        leaseOwner,
        leaseMs: LEASE_MS,
        proofs,
      }).catch((error) => {
        throw new Error(
          `reviewed import could not apply a ${entry.entryKind} entry`,
          { cause: error },
        );
      });
      const beforeSnapshot =
        materialized.beforeSnapshot ??
        proofs.buildSyntheticAbsentApplySnapshot({
          reason: "create-only-reviewed-pilot",
        });
      const {
        result,
        snapshot: afterSnapshot,
        version,
        canonicalRelationId,
      } = materialized;
      const status =
        result === "unresolved"
          ? "unresolved"
          : result === "reused"
            ? "unchanged"
            : "committed";
      const beforeFingerprint = snapshotHash(proofs, beforeSnapshot);
      const afterFingerprint = snapshotHash(proofs, afterSnapshot);
      const reasonCode =
        status === "unresolved"
          ? "unresolved-source-target"
          : result === "reused"
            ? "reviewed-existing-note"
            : null;
      const proof = {
        batchId: scope.batch_id,
        sequence: entry.sequence,
        entryId: entry.id,
        requestId: entry.requestId,
        result,
        beforeFingerprint,
        afterFingerprint,
        reasonCode,
      };
      const receiptChecksum = proofs.receiptChecksum({
        batchId: proof.batchId,
        sequence: proof.sequence,
        entryId: proof.entryId,
        result: proof.result,
        beforeFingerprint,
        afterFingerprint,
        reasonCode,
        operation: "apply",
      });
      await proofs.recordReviewedApplyReceiptInTransaction(tx, {
        ...proof,
        id: randomUUID(),
        leaseOwner,
        leaseFence,
        receiptChecksum,
        evidence: proofs.buildSyntheticApplyReceiptEvidence(proof),
        operation: "apply",
      });
      await tx`
        UPDATE import_ledger_entries
        SET status = ${status}, observed_version = ${version},
            canonical_relation_id = ${canonicalRelationId ?? null},
            before_snapshot = ${tx.json(beforeSnapshot)}, after_snapshot = ${tx.json(afterSnapshot)},
            operation_receipt_checksum = ${receiptChecksum}, updated_at = now()
        WHERE batch_id = ${scope.batch_id} AND id = ${entry.id}
      `;
      attestationEntries.push({
        ...proof,
        status,
        beforeSnapshot,
        afterSnapshot,
        receiptChecksum,
      });
    }
    await linkPilotSources(tx, plan.entries);
    const [withCounts] = await tx`
      UPDATE import_batches SET actual_counts = ${tx.json(countEntries(planned))}
      WHERE id = ${scope.batch_id} RETURNING *
    `;
    const completed = await tx`
      SELECT * FROM import_ledger_entries WHERE batch_id = ${scope.batch_id}
      ORDER BY sequence FOR UPDATE
    `;
    const applyReceiptChecksum = proofs.syntheticApplyAttestationChecksum({
      batchId: scope.batch_id,
      permissionSnapshotChecksum: withCounts.permission_snapshot_checksum,
      ledgerAuthorityChecksum: proofs.syntheticLedgerAuthorityChecksum({
        batch: withCounts,
        entries: completed,
      }),
      entries: attestationEntries,
    });
    const [applied] = await tx`
      UPDATE import_batches
      SET state = 'applied', lease_owner = NULL, lease_expires_at = NULL,
          apply_receipt_checksum = ${applyReceiptChecksum}, applied_at = now(), updated_at = now()
      WHERE id = ${scope.batch_id} AND lease_fence = ${leaseFence}
        AND lease_expires_at > clock_timestamp()
      RETURNING id
    `;
    if (!applied) throw new Error("reviewed import lease expired");
    await proofs.assertSyntheticAppliedBatchProofInTransaction(tx, {
      batchId: applied.id,
      expectedApplyReceiptChecksum: applyReceiptChecksum,
    });
    return { mode: "applied", batchId: applied.id, applyReceiptChecksum };
  });
}
