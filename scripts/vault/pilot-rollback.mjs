import { randomUUID } from "node:crypto";
import { importProofs, importProjectEvents } from "./import-runtime.mjs";
import {
  inspectPilotDestinations,
  readPilotState,
} from "./pilot-reconcile.mjs";
import { readPilotDestination, setPilotLibraryLink } from "./pilot-records.mjs";
import { reviewedImportDigest } from "./reviewed-authority.mjs";

function isBorrowed(entry) {
  return entry.provenance?.borrowed === true;
}

async function hasLaterReferences(tx, entries) {
  if (!entries.length) return false;
  const ids = (kind) =>
    entries
      .filter((entry) => entry.destination_kind === kind)
      .map((entry) => entry.destination_id);
  const projects = ids("project");
  const quests = ids("quest");
  const notes = ids("note");
  const relations = ids("note-relation");
  const attachments = ids("content-item-attachment");
  const [result] = await tx`
    SELECT EXISTS (
      SELECT 1 FROM quests WHERE (project_id = ANY(${projects}::uuid[])
        OR parent_quest_id = ANY(${quests}::uuid[])
        OR source_item_id = ANY(${notes}::uuid[])) AND NOT id = ANY(${quests}::uuid[])
      UNION ALL SELECT 1 FROM agent_runs
        WHERE quest_id = ANY(${quests}::uuid[]) OR content_item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM assistant_requests
        WHERE EXISTS (
          SELECT 1 FROM unnest(${[...projects, ...quests, ...notes]}::text[]) AS target(id)
          WHERE strpos(scope::text, target.id) > 0
        )
      UNION ALL SELECT 1 FROM project_milestones WHERE project_id = ANY(${projects}::uuid[])
      UNION ALL SELECT 1 FROM quest_prerequisites
        WHERE quest_id = ANY(${quests}::uuid[]) OR prerequisite_quest_id = ANY(${quests}::uuid[])
      UNION ALL SELECT 1 FROM weekly_quest_memberships WHERE quest_id = ANY(${quests}::uuid[])
      UNION ALL SELECT 1 FROM review_collection_members WHERE item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM content_item_attachments WHERE content_item_id = ANY(${notes}::uuid[])
        AND NOT id = ANY(${attachments}::uuid[])
      UNION ALL SELECT 1 FROM content_item_gallery_occurrences WHERE content_item_id = ANY(${notes}::uuid[])
        AND (attachment_id IS NULL OR NOT attachment_id = ANY(${attachments}::uuid[]))
      UNION ALL SELECT 1 FROM library_suggestions WHERE content_item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM library_item_previews WHERE item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM library_discover_decisions WHERE item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM discover_relevance_decisions WHERE source_item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM person_relationships WHERE library_item_id = ANY(${notes}::uuid[])
        OR project_id = ANY(${projects}::uuid[]) OR quest_id = ANY(${quests}::uuid[])
      UNION ALL SELECT 1 FROM person_field_sources WHERE source_item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM person_aliases WHERE source_item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM person_interactions WHERE source_item_id = ANY(${notes}::uuid[])
      UNION ALL SELECT 1 FROM note_relations WHERE NOT id = ANY(${relations}::uuid[])
        AND (source_item_id = ANY(${notes}::uuid[]) OR target_item_id = ANY(${notes}::uuid[])
          OR target_candidate_ids && ${notes}::uuid[])
      UNION ALL SELECT 1 FROM recurrences WHERE target_project_id = ANY(${projects}::uuid[])
      UNION ALL SELECT 1 FROM import_ledger_entries WHERE batch_id <> ${entries[0].batch_id}
        AND destination_id = ANY(${[...projects, ...quests, ...notes]}::uuid[])
      UNION ALL SELECT 1 FROM project_library_items l
        WHERE (l.project_id = ANY(${projects}::uuid[]) OR l.item_id = ANY(${notes}::uuid[]))
          AND NOT EXISTS (
            SELECT 1 FROM import_ledger_entries e JOIN projects p ON p.id = l.project_id
            WHERE e.batch_id = ${entries[0].batch_id} AND e.destination_id = l.project_id
              AND e.provenance->'libraryItemIds' ? l.item_id::text AND l.created_at = p.created_at
          )
      UNION ALL SELECT 1 FROM quest_library_items l
        WHERE (l.quest_id = ANY(${quests}::uuid[]) OR l.item_id = ANY(${notes}::uuid[]))
          AND NOT EXISTS (
            SELECT 1 FROM import_ledger_entries e JOIN quests q ON q.id = l.quest_id
            WHERE e.batch_id = ${entries[0].batch_id} AND e.destination_id = l.quest_id
              AND e.provenance->'libraryItemIds' ? l.item_id::text AND l.created_at = q.created_at
          )
    ) AS present
  `;
  return result.present;
}

async function invert(tx, entry) {
  const { recordProjectEvent } = importProjectEvents();
  const id = entry.destination_id;
  if (isBorrowed(entry)) return "skipped";
  for (const item of entry.provenance.libraryItemIds ?? [])
    await setPilotLibraryLink(tx, entry.destination_kind, id, item, false);
  switch (entry.destination_kind) {
    case "project": {
      const [before] =
        await tx`SELECT state FROM projects WHERE id = ${id} AND owner_key = 'local' FOR UPDATE`;
      const [archived] = await tx`UPDATE projects SET state = 'archived',
        archived_from_state = state, updated_at = now(), version = version + 1
        WHERE id = ${id} AND owner_key = 'local' AND version = ${entry.observed_version}
        RETURNING id`;
      if (!archived) throw new Error("import project changed during rollback");
      await recordProjectEvent(tx, id, "project_state_changed", {
        from: before.state,
        to: "archived",
      });
      return "archived";
    }
    case "note":
      await tx`UPDATE content_items SET status = 'archived', archived_at = now(),
          version = version + 1, updated_at = now() WHERE id = ${id} AND owner_key = 'local'`;
      return "archived";
    case "note-relation":
      await tx`UPDATE note_relations SET relation_status = 'retired', retired_at = now(),
          version = version + 1, updated_at = now() WHERE id = ${id} AND owner_key = 'local'`;
      return "retired";
    default:
      // Children remain under their archived project. Managed bytes and
      // gallery references remain accessible from the archived original.
      return "skipped";
  }
}

export async function rollbackReviewedPilot(sql, batchId, confirmation) {
  return sql.begin("isolation level serializable", async (tx) => {
    const { batch, entries } = await readPilotState(tx, batchId, {
      currentApproval: false,
    });
    if (confirmation !== `ROLLBACK ${batch.apply_receipt_checksum}`)
      throw new Error(
        "reviewed import requires the exact rollback confirmation",
      );
    if (batch.state === "rolled_back")
      return {
        mode: "replay",
        batchId,
        rollbackReceiptChecksum: batch.rollback_receipt_checksum,
      };
    // Borrowed rows are dependencies owned by an earlier accepted batch. They
    // are included in receipts, but never treated as this batch's destinations
    // for conflict checks or rollback mutations.
    const ownedEntries = entries.filter((entry) => !isBorrowed(entry));
    const changed = await inspectPilotDestinations(tx, ownedEntries);
    const laterReferences = await hasLaterReferences(tx, ownedEntries);
    if (changed.length || laterReferences)
      return {
        mode: "needs-review",
        batchId,
        changed: changed.length,
        laterReferences,
      };
    const proofs = importProofs();
    const { ledgerAuthorityChecksum, applyLeaseFence } =
      await proofs.assertSyntheticAppliedBatchProofInTransaction(tx, {
        batchId,
        expectedApplyReceiptChecksum: batch.apply_receipt_checksum,
      });
    const requestId = randomUUID();
    const authorization = {
      batch_id: batchId,
      rollback_request_id: requestId,
      apply_receipt_checksum: batch.apply_receipt_checksum,
      permission_version: "reviewed-vault-pilot-v1",
      permission_snapshot_checksum: batch.permission_snapshot_checksum,
      apply_lease_fence: applyLeaseFence,
      ledger_authority_checksum: ledgerAuthorityChecksum,
      confirmation_checksum: reviewedImportDigest([
        batchId,
        requestId,
        confirmation,
      ]),
      confirmed_at: new Date().toISOString(),
    };
    await tx`INSERT INTO import_rollback_authorizations ${tx(authorization)}`;
    const [lease] = await tx`
      UPDATE import_batches SET state = 'reconciling', lease_owner = ${requestId},
        lease_fence = lease_fence + 1, lease_expires_at = clock_timestamp() + interval '2 minutes'
      WHERE id = ${batchId} RETURNING lease_fence
    `;
    const fence = Number(lease.lease_fence);
    const receipts = [];
    // Remove batch-owned workspace links before archiving their destinations.
    const ordered = [...entries].sort((a, b) => {
      const order = {
        quest: 1,
        project: 2,
        "note-relation": 3,
        "content-item-attachment": 4,
        note: 5,
      };
      return (
        (order[a.destination_kind] ?? 0) - (order[b.destination_kind] ?? 0)
      );
    });
    for (const entry of ordered) {
      const result = await invert(tx, entry);
      const row = entry.destination_id
        ? await readPilotDestination(
            tx,
            entry.destination_kind,
            entry.destination_id,
          )
        : null;
      const evidence = {
        kind: "m26-rollback-receipt-v1",
        batchId,
        rollbackRequestId: requestId,
        sequence: entry.sequence,
        entryId: entry.id,
        requestId: randomUUID(),
        result,
        reasonCode: result === "skipped" ? "preserve-original" : "batch-owned",
        leaseFence: fence,
        destinationId: entry.destination_id,
        expectedVersion: entry.observed_version,
        observedVersion: row?.version ?? null,
        expectedFingerprint: entry.after_snapshot.mutableFingerprint,
        observedFingerprint: row ? reviewedImportDigest(row) : null,
      };
      const checksum = reviewedImportDigest(evidence);
      await tx`
        INSERT INTO import_operation_receipts (id, batch_id, sequence, entry_id,
          operation, request_id, before_fingerprint, after_fingerprint, result, reason_code, receipt_checksum)
        VALUES (${randomUUID()}, ${batchId}, ${entry.sequence}, ${entry.id}, 'rollback',
          ${evidence.requestId}, ${evidence.expectedFingerprint}, ${evidence.observedFingerprint},
          ${result}, ${evidence.reasonCode}, ${checksum})
      `;
      await tx`
        INSERT INTO import_rollback_receipt_proofs
          (batch_id, sequence, entry_id, request_id, lease_fence, canonical_rollback_hash, evidence)
        VALUES (${batchId}, ${entry.sequence}, ${entry.id}, ${evidence.requestId},
          ${fence}, ${checksum}, ${tx.json(evidence)})
      `;
      receipts.push(checksum);
    }
    const checksum = reviewedImportDigest({ authorization, receipts, fence });
    const [finished] = await tx`
      UPDATE import_batches SET state = 'rolled_back', rolled_back_at = now(), updated_at = now(),
        lease_owner = NULL, lease_expires_at = NULL, rollback_receipt_checksum = ${checksum}
      WHERE id = ${batchId} AND lease_fence = ${fence} AND lease_expires_at > clock_timestamp()
      RETURNING id
    `;
    if (!finished) throw new Error("reviewed rollback lease expired");
    return { mode: "rolled-back", batchId, rollbackReceiptChecksum: checksum };
  });
}
