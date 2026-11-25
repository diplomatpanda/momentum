import { importAssets, importProofs } from "./import-runtime.mjs";
import {
  lockVaultBatch,
  readVaultApproval,
  recordVaultAcceptance,
  reviewedImportDigest,
  vaultReconciliationChecksum,
} from "./reviewed-authority.mjs";
import {
  noteHasForwardDependencies,
  readPilotDestination,
} from "./pilot-records.mjs";

export async function readPilotState(
  tx,
  batchId,
  { currentApproval = true } = {},
) {
  await tx`SET LOCAL TIME ZONE 'UTC'`;
  await tx`SET LOCAL lock_timeout = '10s'`;
  await lockVaultBatch(tx, batchId);
  const [batch] = await tx`
    SELECT * FROM import_batches
    WHERE id = ${batchId} AND owner_key = 'local' AND source_kind = 'vault-snapshot'
    FOR UPDATE
  `;
  const [scope] = await tx`
    SELECT * FROM import_scope_reviews WHERE batch_id = ${batchId} AND owner_key = 'local'
    FOR UPDATE
  `;
  if (!batch || !scope) throw new Error("reviewed import batch is unavailable");
  const review = currentApproval ? await readVaultApproval(tx, scope) : scope;
  if (batch.state === "rolled_back") return { batch, review, entries: [] };
  const proofs = importProofs();
  await proofs.assertSyntheticAppliedBatchProofInTransaction(tx, {
    batchId,
    expectedApplyReceiptChecksum: batch.apply_receipt_checksum,
  });
  const entries = await tx`
    SELECT * FROM import_ledger_entries WHERE batch_id = ${batchId} ORDER BY sequence FOR UPDATE
  `;
  return { batch, review, entries };
}

export async function inspectPilotDestinations(tx, entries) {
  const changed = [];
  for (const entry of entries) {
    if (!entry.destination_id) continue;
    const row = await readPilotDestination(
      tx,
      entry.destination_kind,
      entry.destination_id,
    );
    if (
      !row ||
      reviewedImportDigest(row) !== entry.after_snapshot.mutableFingerprint ||
      (entry.provenance.borrowed === true &&
        (await noteHasForwardDependencies(tx, entry.destination_id)))
    ) {
      changed.push(entry.id);
      continue;
    }
    for (const item of entry.provenance.libraryItemIds ?? []) {
      const [link] =
        entry.destination_kind === "project"
          ? await tx`SELECT 1 FROM project_library_items WHERE project_id = ${row.id}
            AND item_id = ${item}
            AND created_at = (SELECT created_at FROM projects WHERE id = ${row.id}) FOR UPDATE`
          : await tx`SELECT 1 FROM quest_library_items WHERE quest_id = ${row.id}
            AND item_id = ${item}
            AND created_at = (SELECT created_at FROM quests WHERE id = ${row.id}) FOR UPDATE`;
      if (!link) {
        changed.push(entry.id);
        break;
      }
    }
    if (entry.destination_kind === "content-item-attachment") {
      const [blob] = await tx`
        SELECT state, byte_size FROM content_asset_blobs
        WHERE owner_key = 'local' AND checksum_sha256 = ${row.checksum_sha256} FOR SHARE
      `;
      if (
        blob?.state !== "published" ||
        Number(blob.byte_size) !== row.byte_size
      )
        changed.push(entry.id);
      else
        await importAssets().verifyPublishedAsset(
          row.checksum_sha256,
          row.byte_size,
          row.detected_media_type,
        );
    }
  }
  return changed;
}

export async function reconcileReviewedPilot(
  sql,
  batchId,
  confirmation,
  { inspect = false } = {},
) {
  return sql.begin(async (tx) => {
    const { batch, review, entries } = await readPilotState(tx, batchId, {
      currentApproval: !inspect,
    });
    if (inspect && batch.state === "rolled_back")
      return { mode: "inspected", batchId, state: batch.state, entries: [] };
    const checksum = vaultReconciliationChecksum(review, batch, entries);
    const changed = await inspectPilotDestinations(tx, entries);
    if (inspect) {
      const [approval] = await tx`SELECT NOT EXISTS (
        SELECT 1 FROM import_scope_revocations WHERE scope_review_id = ${review.id}
      ) AS current`;
      return {
        mode: "inspected",
        batchId,
        state: batch.state,
        approvalCurrent: approval.current,
        reconciliationChecksum: checksum,
        entries: entries.map((entry) => ({
          id: entry.id,
          sequence: entry.sequence,
          kind: entry.entry_kind,
          status: entry.status,
          destinationId: entry.destination_id,
          observedVersion: entry.observed_version,
          fingerprint: changed.includes(entry.id)
            ? null
            : (entry.after_snapshot?.mutableFingerprint ?? null),
          reason: changed.includes(entry.id)
            ? "destination-changed"
            : entry.reason_code,
        })),
      };
    }
    if (changed.length) {
      if (confirmation)
        throw new Error(
          "reviewed import destinations changed before acceptance",
        );
      return { mode: "needs-review", batchId, changed: changed.length };
    }
    if (confirmation) {
      const acceptance = await recordVaultAcceptance(
        tx,
        review,
        checksum,
        confirmation,
      );
      return {
        mode: "accepted",
        batchId,
        acceptanceChecksum: acceptance.acceptance_checksum,
      };
    }
    await tx`UPDATE import_batches SET reconciled_at = now()
      WHERE id = ${batchId} AND reconciled_at IS NULL`;
    return {
      mode: "reconciled",
      batchId,
      counts: batch.actual_counts,
      unresolved: entries.filter((entry) => entry.status === "unresolved")
        .length,
      reconciliationChecksum: checksum,
    };
  });
}
