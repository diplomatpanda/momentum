import { createHash } from "node:crypto";
import type postgres from "postgres";
import type { TransactionSql } from "./note-relations";
import { retireNoteRelationInTransaction } from "./note-relations";
import {
  assertSyntheticRollbackLeaseInTransaction,
  SyntheticImportLeaseError,
} from "./m26-import";
import { stableJson } from "../m26-synthetic-import";

type RawEntry = {
  id: string;
  batch_id: string;
  sequence: number;
  entry_kind: string;
  decision: string;
  destination_id: string | null;
  canonical_relation_id: string | null;
  operation_receipt_checksum: string | null;
  before_snapshot: Record<string, unknown> | null;
  after_snapshot: Record<string, unknown> | null;
  status: string;
};

type RawReceipt = {
  id: string;
  batch_id: string;
  sequence: number;
  entry_id: string;
  operation: string;
  request_id: string;
  before_fingerprint: string | null;
  after_fingerprint: string | null;
  result: string;
  reason_code: string | null;
  receipt_checksum: string;
  created_at: Date | string;
};

type RawRollbackProof = {
  batch_id: string;
  sequence: number;
  entry_id: string;
  request_id: string;
  lease_fence: number | string | bigint;
  canonical_rollback_hash: string;
  evidence: Record<string, unknown>;
  created_at: Date | string;
};

type RawRelation = {
  id: string;
  owner_key: string;
  request_id: string;
  caller_id: string;
  import_id: string | null;
  source_item_id: string;
  source_version: number;
  source_checksum: string;
  occurrence_locator: string;
  raw_target: string;
  raw_fragment: string | null;
  raw_label: string | null;
  relation_type: string;
  target_item_id: string | null;
  target_status: string;
  anchor_status: string;
  target_candidate_ids: string[];
  relation_status: string;
  version: number;
};

type RawNote = {
  id: string;
  owner_key: string;
  kind: string;
  title: string;
  body: string;
  status: string;
  version: number;
};

const SNAPSHOT_ENVELOPE_KEYS = new Set([
  "present",
  "identity",
  "owner",
  "destination",
  "creationProof",
  "mutableFingerprint",
  "absenceReason",
  "outcome",
  "outcomeReason",
]);

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function deterministicUuid(seed: string) {
  const bytes = Buffer.from(sha256(seed).slice(0, 32), "hex");
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function fingerprint(value: unknown) {
  return sha256(stableJson(value));
}

function relationSnapshot(row: RawRelation) {
  return {
    id: row.id,
    version: row.version,
    requestId: row.request_id,
    callerId: row.caller_id,
    importId: row.import_id,
    sourceItemId: row.source_item_id,
    sourceVersion: row.source_version,
    sourceChecksum: row.source_checksum.toLowerCase(),
    occurrenceLocator: row.occurrence_locator,
    rawTarget: row.raw_target,
    rawFragment: row.raw_fragment,
    rawLabel: row.raw_label,
    relationType: row.relation_type,
    targetItemId: row.target_item_id,
    targetStatus: row.target_status,
    anchorStatus: row.anchor_status,
    targetCandidateIds: row.target_candidate_ids ?? [],
    relationStatus: row.relation_status,
  };
}

function noteSnapshot(row: RawNote) {
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    title: row.title,
    bodyChecksum: sha256(row.body),
  };
}

function snapshotDomain(snapshot: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(snapshot).filter(
      ([key]) => !SNAPSHOT_ENVELOPE_KEYS.has(key),
    ),
  );
}

function safeFence(value: RawRollbackProof["lease_fence"]) {
  const parsed =
    typeof value === "bigint"
      ? Number(value)
      : typeof value === "string"
        ? Number(value)
        : value;
  if (!Number.isSafeInteger(parsed) || parsed <= 0)
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  return parsed;
}

export function buildSyntheticRollbackReceiptEvidence(input: {
  batchId: string;
  rollbackRequestId: string;
  sequence: number;
  entryId: string;
  requestId: string;
  result: "retired" | "archived" | "skipped" | "conflict";
  reasonCode: string;
  leaseFence: number;
  destinationId: string;
  expectedVersion: number | null;
  observedVersion: number | null;
  expectedFingerprint: string;
  observedFingerprint: string | null;
}) {
  return {
    kind: "m26-rollback-receipt-v1",
    batchId: input.batchId,
    rollbackRequestId: input.rollbackRequestId,
    sequence: input.sequence,
    entryId: input.entryId,
    requestId: input.requestId,
    result: input.result,
    reasonCode: input.reasonCode,
    leaseFence: input.leaseFence,
    destinationId: input.destinationId,
    expectedVersion: input.expectedVersion,
    observedVersion: input.observedVersion,
    expectedFingerprint: input.expectedFingerprint,
    observedFingerprint: input.observedFingerprint,
  } as const;
}

export function syntheticRollbackReceiptChecksum(
  evidence: Record<string, unknown>,
) {
  return sha256(stableJson(evidence));
}

function assertReplay(
  receipt: RawReceipt,
  proof: RawRollbackProof | null,
  input: { requestId: string; receiptChecksum: string },
) {
  if (
    !proof ||
    receipt.request_id !== input.requestId ||
    receipt.receipt_checksum !== input.receiptChecksum ||
    proof.request_id !== receipt.request_id ||
    proof.canonical_rollback_hash !== receipt.receipt_checksum
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  return {
    receipt,
    proof: {
      ...proof,
      leaseFence: safeFence(proof.lease_fence),
    },
    replayed: true as const,
  };
}

async function readRollbackReceipt(
  tx: TransactionSql,
  input: { batchId: string; entryId: string; sequence: number },
) {
  const rows = await tx.unsafe<RawReceipt[]>(
    "SELECT * FROM import_operation_receipts WHERE batch_id=$1 AND operation='rollback' AND entry_id=$2 AND sequence=$3 FOR UPDATE",
    [input.batchId, input.entryId, input.sequence],
  );
  if (!rows[0]) return null;
  const proofs = await tx.unsafe<RawRollbackProof[]>(
    "SELECT * FROM import_rollback_receipt_proofs WHERE batch_id=$1 AND entry_id=$2 AND sequence=$3 FOR SHARE",
    [input.batchId, input.entryId, input.sequence],
  );
  return { receipt: rows[0], proof: proofs[0] ?? null };
}

async function readNoteReverseReferenceCount(
  tx: TransactionSql,
  noteId: string,
) {
  const queries = [
    "SELECT q.id FROM quests q WHERE q.source_item_id=$1 ORDER BY q.id FOR UPDATE",
    "SELECT p.project_id, p.item_id FROM project_library_items p WHERE p.item_id=$1 ORDER BY p.project_id, p.item_id FOR UPDATE",
    "SELECT q.quest_id, q.item_id FROM quest_library_items q WHERE q.item_id=$1 ORDER BY q.quest_id, q.item_id FOR UPDATE",
    "SELECT r.id FROM agent_runs r WHERE r.content_item_id=$1 ORDER BY r.id FOR UPDATE",
    "SELECT s.id FROM library_suggestions s WHERE s.content_item_id=$1 ORDER BY s.id FOR UPDATE",
    "SELECT p.item_id FROM library_item_previews p WHERE p.item_id=$1 ORDER BY p.item_id FOR UPDATE",
    "SELECT d.item_id FROM library_discover_decisions d WHERE d.item_id=$1 ORDER BY d.item_id FOR UPDATE",
    "SELECT a.id FROM content_item_attachments a WHERE a.content_item_id=$1 ORDER BY a.id FOR UPDATE",
    "SELECT r.id, r.relation_status FROM note_relations r WHERE r.source_item_id=$1 OR r.target_item_id=$1 ORDER BY r.id FOR UPDATE",
  ];
  let count = 0;
  for (const [index, query] of queries.entries()) {
    const rows = await tx.unsafe<{ relation_status?: string }[]>(query, [
      noteId,
    ]);
    count +=
      index === queries.length - 1
        ? rows.filter((row) => row.relation_status === "active").length
        : rows.length;
  }
  return count;
}

/**
 * Retire one unchanged, batch-owned synthetic note relation. This is the
 * first inverse action only; the batch remains reconciling for later entries.
 */
export async function rollbackSyntheticNoteRelationInTransaction(
  tx: TransactionSql,
  input: {
    batchId: string;
    rollbackRequestId: string;
    authorizationChecksum: string;
    leaseOwner: string;
    leaseFence: number;
    entryId: string;
    sequence: number;
  },
) {
  await assertSyntheticRollbackLeaseInTransaction(tx, input);
  const entryRows = await tx.unsafe<RawEntry[]>(
    "SELECT * FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR UPDATE",
    [input.batchId, input.entryId, input.sequence],
  );
  const entry = entryRows[0];
  if (!entry || entry.entry_kind !== "link" || entry.decision !== "link")
    throw new SyntheticImportLeaseError("batch-conflict");

  const perEntryRequestId = deterministicUuid(
    `m26:rollback-request:${input.rollbackRequestId}:${entry.id}`,
  );
  const previous = await readRollbackReceipt(tx, input);
  if (previous) {
    if (!previous.proof)
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    return assertReplay(previous.receipt, previous.proof, {
      requestId: perEntryRequestId,
      receiptChecksum: previous.receipt.receipt_checksum,
    });
  }
  if (!["committed", "unchanged"].includes(entry.status))
    throw new SyntheticImportLeaseError("batch-conflict");
  if (
    !entry.destination_id ||
    entry.canonical_relation_id !== entry.destination_id ||
    !entry.after_snapshot?.present ||
    entry.after_snapshot.identity !== entry.destination_id ||
    entry.after_snapshot.creationProof === null ||
    entry.after_snapshot.importId !== input.batchId
  )
    throw new SyntheticImportLeaseError("batch-conflict");

  const applyReceipts = await tx.unsafe<RawReceipt[]>(
    "SELECT * FROM import_operation_receipts WHERE batch_id=$1 AND operation='apply' AND entry_id=$2 AND sequence=$3 FOR SHARE",
    [input.batchId, entry.id, entry.sequence],
  );
  const applyReceipt = applyReceipts[0];
  if (
    applyReceipts.length !== 1 ||
    !applyReceipt ||
    applyReceipt.result !== "linked" ||
    applyReceipt.request_id !== entry.after_snapshot.creationProof ||
    applyReceipt.receipt_checksum !== entry.operation_receipt_checksum
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");

  const expectedSnapshot = entry.after_snapshot;
  const expectedDomain = snapshotDomain(expectedSnapshot);
  const expectedFingerprint = fingerprint(expectedSnapshot);
  const relationRows = await tx.unsafe<RawRelation[]>(
    "SELECT * FROM note_relations WHERE id=$1 FOR UPDATE",
    [entry.destination_id],
  );
  const relation = relationRows[0];
  let result: "retired" | "conflict" = "conflict";
  let reasonCode = "missing-relation";
  let observedVersion: number | null = null;
  let observedFingerprint: string | null = null;
  if (relation) {
    const observedSnapshot = relationSnapshot(relation);
    observedVersion = relation.version;
    observedFingerprint = fingerprint({ present: true, ...observedSnapshot });
    if (
      relation.owner_key === "local" &&
      relation.import_id === input.batchId &&
      relation.relation_status === "active" &&
      relation.version === expectedSnapshot.version &&
      stableJson(observedSnapshot) === stableJson(expectedDomain)
    ) {
      await retireNoteRelationInTransaction(tx, relation.id, relation.version);
      result = "retired";
      reasonCode = "batch-owned-unchanged";
    } else if (relation.owner_key !== "local") reasonCode = "foreign-owner";
    else if (relation.import_id !== input.batchId)
      reasonCode = "shared-or-foreign-import";
    else reasonCode = "relation-changed";
  }

  const observedAfter = relation
    ? relationSnapshot({
        ...relation,
        ...(result === "retired"
          ? { relation_status: "retired", version: relation.version + 1 }
          : {}),
      })
    : null;
  const evidence = buildSyntheticRollbackReceiptEvidence({
    batchId: input.batchId,
    rollbackRequestId: input.rollbackRequestId,
    sequence: entry.sequence,
    entryId: entry.id,
    requestId: perEntryRequestId,
    result,
    reasonCode,
    leaseFence: input.leaseFence,
    destinationId: entry.destination_id,
    expectedVersion:
      typeof expectedSnapshot.version === "number"
        ? expectedSnapshot.version
        : null,
    observedVersion:
      result === "retired" ? relation!.version + 1 : observedVersion,
    expectedFingerprint,
    observedFingerprint:
      result === "retired"
        ? fingerprint({ present: true, ...observedAfter })
        : observedFingerprint,
  });
  const receiptChecksum = syntheticRollbackReceiptChecksum(evidence);
  const receiptRows = await tx.unsafe<RawReceipt[]>(
    "INSERT INTO import_operation_receipts (id, batch_id, sequence, entry_id, operation, request_id, before_fingerprint, after_fingerprint, result, reason_code, receipt_checksum) VALUES ($1,$2,$3,$4,'rollback',$5,$6,$7,$8,$9,$10) RETURNING *",
    [
      deterministicUuid(`m26:rollback-receipt:${input.batchId}:${entry.id}`),
      input.batchId,
      entry.sequence,
      entry.id,
      perEntryRequestId,
      expectedFingerprint,
      evidence.observedFingerprint,
      result,
      reasonCode,
      receiptChecksum,
    ],
  );
  await tx.unsafe(
    "INSERT INTO import_rollback_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_rollback_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
    [
      input.batchId,
      entry.sequence,
      entry.id,
      perEntryRequestId,
      input.leaseFence,
      receiptChecksum,
      tx.json(evidence as postgres.JSONValue),
    ],
  );
  const status = result === "retired" ? "rolled_back" : "conflict";
  const updatedEntries = await tx.unsafe<RawEntry[]>(
    "UPDATE import_ledger_entries SET status=$1, updated_at=now() WHERE batch_id=$2 AND id=$3 AND sequence=$4 RETURNING *",
    [status, input.batchId, entry.id, entry.sequence],
  );
  if (!updatedEntries[0]) throw new SyntheticImportLeaseError("stale-fence");
  return {
    result,
    status,
    receipt: receiptRows[0],
    evidence,
    replayed: false as const,
  };
}

/** Archive one unchanged, batch-created synthetic Note. */
export async function rollbackSyntheticNoteInTransaction(
  tx: TransactionSql,
  input: {
    batchId: string;
    rollbackRequestId: string;
    authorizationChecksum: string;
    leaseOwner: string;
    leaseFence: number;
    entryId: string;
    sequence: number;
  },
) {
  await assertSyntheticRollbackLeaseInTransaction(tx, input);
  const entryRows = await tx.unsafe<RawEntry[]>(
    "SELECT * FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR UPDATE",
    [input.batchId, input.entryId, input.sequence],
  );
  const entry = entryRows[0];
  if (!entry || entry.entry_kind !== "note" || entry.decision !== "create")
    throw new SyntheticImportLeaseError("batch-conflict");

  const perEntryRequestId = deterministicUuid(
    `m26:rollback-request:${input.rollbackRequestId}:${entry.id}`,
  );
  const previous = await readRollbackReceipt(tx, input);
  if (previous) {
    if (!previous.proof)
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    return assertReplay(previous.receipt, previous.proof, {
      requestId: perEntryRequestId,
      receiptChecksum: previous.receipt.receipt_checksum,
    });
  }
  if (!["committed", "unchanged"].includes(entry.status))
    throw new SyntheticImportLeaseError("batch-conflict");
  if (
    !entry.destination_id ||
    !entry.after_snapshot?.present ||
    entry.after_snapshot.identity !== entry.destination_id ||
    entry.after_snapshot.destination !== entry.destination_id ||
    entry.after_snapshot.owner !== "local" ||
    entry.after_snapshot.creationProof === null
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");

  const applyReceipts = await tx.unsafe<RawReceipt[]>(
    "SELECT * FROM import_operation_receipts WHERE batch_id=$1 AND operation='apply' AND entry_id=$2 AND sequence=$3 FOR SHARE",
    [input.batchId, entry.id, entry.sequence],
  );
  const applyReceipt = applyReceipts[0];
  if (
    applyReceipts.length !== 1 ||
    !applyReceipt ||
    applyReceipt.result !== "created" ||
    applyReceipt.request_id !== entry.after_snapshot.creationProof ||
    applyReceipt.receipt_checksum !== entry.operation_receipt_checksum
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");

  const expectedSnapshot = entry.after_snapshot;
  const expectedDomain = snapshotDomain(expectedSnapshot);
  const expectedFingerprint = fingerprint(expectedSnapshot);
  const noteRows = await tx.unsafe<RawNote[]>(
    "SELECT id, owner_key, kind, title, body, status, version FROM content_items WHERE owner_key='local' AND id=$1 FOR UPDATE",
    [entry.destination_id],
  );
  const note = noteRows[0];
  let result: "rolled_back" | "conflict" | "skipped" = "conflict";
  let reasonCode = "missing-note";
  let observedVersion: number | null = null;
  let observedFingerprint: string | null = null;

  if (note) {
    const currentDomain = noteSnapshot(note);
    observedVersion = note.version;
    observedFingerprint = fingerprint({ present: true, ...currentDomain });
    if (note.status !== "active") reasonCode = "note-not-active";
    else if (note.owner_key !== "local") reasonCode = "foreign-owner";
    else if (stableJson(currentDomain) !== stableJson(expectedDomain))
      reasonCode = "note-changed";
    else {
      const reverseReferenceCount = await readNoteReverseReferenceCount(
        tx,
        note.id,
      );
      if (reverseReferenceCount > 0) {
        result = "skipped";
        reasonCode = "shared-reference";
      } else {
        const archived = await tx.unsafe<RawNote[]>(
          "UPDATE content_items SET status='archived', archived_at=now(), updated_at=now(), version=version+1 WHERE owner_key='local' AND id=$1 AND status='active' AND version=$2 RETURNING id, owner_key, kind, title, body, status, version",
          [note.id, note.version],
        );
        if (!archived[0]) throw new SyntheticImportLeaseError("stale-fence");
        result = "rolled_back";
        reasonCode = "batch-owned-unchanged";
        observedVersion = archived[0].version;
        observedFingerprint = fingerprint({
          present: true,
          ...noteSnapshot(archived[0]),
        });
      }
    }
  }

  const evidence = buildSyntheticRollbackReceiptEvidence({
    batchId: input.batchId,
    rollbackRequestId: input.rollbackRequestId,
    sequence: entry.sequence,
    entryId: entry.id,
    requestId: perEntryRequestId,
    result: result === "rolled_back" ? "archived" : result,
    reasonCode,
    leaseFence: input.leaseFence,
    destinationId: entry.destination_id,
    expectedVersion:
      typeof expectedSnapshot.version === "number"
        ? expectedSnapshot.version
        : null,
    observedVersion,
    expectedFingerprint,
    observedFingerprint,
  });
  const receiptResult = result === "rolled_back" ? "archived" : result;
  const receiptChecksum = syntheticRollbackReceiptChecksum(evidence);
  const receiptRows = await tx.unsafe<RawReceipt[]>(
    "INSERT INTO import_operation_receipts (id, batch_id, sequence, entry_id, operation, request_id, before_fingerprint, after_fingerprint, result, reason_code, receipt_checksum) VALUES ($1,$2,$3,$4,'rollback',$5,$6,$7,$8,$9,$10) RETURNING *",
    [
      deterministicUuid(`m26:rollback-receipt:${input.batchId}:${entry.id}`),
      input.batchId,
      entry.sequence,
      entry.id,
      perEntryRequestId,
      expectedFingerprint,
      observedFingerprint,
      receiptResult,
      reasonCode,
      receiptChecksum,
    ],
  );
  await tx.unsafe(
    "INSERT INTO import_rollback_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_rollback_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
    [
      input.batchId,
      entry.sequence,
      entry.id,
      perEntryRequestId,
      input.leaseFence,
      receiptChecksum,
      tx.json(evidence as postgres.JSONValue),
    ],
  );
  const status =
    result === "rolled_back"
      ? "rolled_back"
      : result === "conflict"
        ? "conflict"
        : entry.status;
  if (status !== entry.status) {
    const updatedEntries = await tx.unsafe<RawEntry[]>(
      "UPDATE import_ledger_entries SET status=$1, updated_at=now() WHERE batch_id=$2 AND id=$3 AND sequence=$4 RETURNING *",
      [status, input.batchId, entry.id, entry.sequence],
    );
    if (!updatedEntries[0]) throw new SyntheticImportLeaseError("stale-fence");
  }
  return {
    result,
    status,
    receipt: receiptRows[0],
    evidence,
    replayed: false as const,
  };
}

