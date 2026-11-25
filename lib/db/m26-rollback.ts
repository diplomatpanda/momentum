import { createHash } from "node:crypto";
import type postgres from "postgres";
import type { TransactionSql } from "./note-relations";
import { recordProjectEvent } from "./project-events";
import {
  assertSyntheticApplyReceiptProofInTransaction,
  assertSyntheticRollbackLeaseInTransaction,
  SyntheticImportLeaseError,
} from "./m26-import";
import { openRunPredicate } from "./run-state";
import { stableJson } from "../m26-synthetic-import";

async function retireNoteRelationInTransaction(
  tx: TransactionSql,
  id: string,
  expectedVersion: number,
) {
  const rows = await tx.unsafe<Record<string, unknown>[]>(
    "UPDATE note_relations SET relation_status='retired', retired_at=now(), updated_at=now(), version=version+1 WHERE id=$1 AND owner_key='local' AND relation_status='active' AND version=$2 RETURNING *",
    [id, expectedVersion],
  );
  if (!rows[0]) throw new SyntheticImportLeaseError("batch-conflict");
  return rows[0];
}

type RawEntry = {
  id: string;
  batch_id: string;
  sequence: number;
  entry_kind: string;
  source_key: string;
  decision: string;
  destination_kind: string | null;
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

type RawProject = {
  id: string;
  owner_key: string;
  request_id: string;
  name: string;
  description: string;
  state: string;
  archived_from_state: string | null;
  last_decision: string;
  next_action: string;
  checkpoint_at: Date | string | null;
  version: number;
};

type RawQuest = {
  id: string;
  owner_key: string;
  request_id: string;
  project_id: string | null;
  title: string;
  notes: string;
  estimate_minutes: number | string | null;
  status: string;
  blocked_reason: string | null;
  source_item_id: string | null;
  version: number;
};

type RawProjectLibraryLink = {
  project_id: string;
  item_id: string;
  created_at_text: string;
};

type RawAttachment = {
  id: string;
  content_item_id: string;
  source_key: string;
  checksum_sha256: string;
  byte_size: number | string;
  position: number;
  detected_media_type: string;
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

function projectSnapshot(row: RawProject, sourceKey: string) {
  const snapshot = {
    id: String(row.id),
    entryKind: "project",
    sourceKey,
    requestId: String(row.request_id),
    ownerKey: String(row.owner_key),
    version: Number(row.version),
    observedVersion: Number(row.version),
    name: row.name,
    description: row.description,
    state: row.state,
    archivedFromState: row.archived_from_state ?? null,
    lastDecision: row.last_decision,
    nextAction: row.next_action,
    checkpointAt: row.checkpoint_at
      ? new Date(String(row.checkpoint_at)).toISOString()
      : null,
  };
  return {
    ...snapshot,
    mutableChecksum: fingerprint(
      Object.fromEntries(
        Object.entries(snapshot).filter(
          ([key]) =>
            ![
              "id",
              "entryKind",
              "sourceKey",
              "requestId",
              "ownerKey",
              "mutableChecksum",
              "observedVersion",
              "present",
              "identity",
              "owner",
              "destination",
              "creationProof",
              "mutableFingerprint",
              "absenceReason",
              "outcome",
              "outcomeReason",
            ].includes(key),
        ),
      ),
    ),
  };
}

function questSnapshot(row: RawQuest, sourceKey: string) {
  const snapshot = {
    id: String(row.id),
    entryKind: "quest",
    sourceKey,
    requestId: String(row.request_id),
    ownerKey: String(row.owner_key),
    version: Number(row.version),
    observedVersion: Number(row.version),
    projectId: row.project_id ?? null,
    title: row.title,
    notes: row.notes,
    estimateMinutes:
      row.estimate_minutes === null || row.estimate_minutes === undefined
        ? null
        : Number(row.estimate_minutes),
    status: row.status,
    blockedReason: row.blocked_reason ?? null,
    sourceItemId: row.source_item_id ?? null,
  };
  return {
    ...snapshot,
    mutableChecksum: fingerprint(
      Object.fromEntries(
        Object.entries(snapshot).filter(
          ([key]) =>
            ![
              "id",
              "entryKind",
              "sourceKey",
              "requestId",
              "ownerKey",
              "mutableChecksum",
              "observedVersion",
              "present",
              "identity",
              "owner",
              "destination",
              "creationProof",
              "mutableFingerprint",
              "absenceReason",
              "outcome",
              "outcomeReason",
            ].includes(key),
        ),
      ),
    ),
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
  input: {
    requestId: string;
    receiptChecksum: string;
    batchId: string;
    entryId: string;
    sequence: number;
    rollbackRequestId: string;
  },
) {
  const evidence = proof?.evidence;
  if (
    !proof ||
    !evidence ||
    receipt.request_id !== input.requestId ||
    receipt.receipt_checksum !== input.receiptChecksum ||
    proof.request_id !== receipt.request_id ||
    proof.canonical_rollback_hash !== receipt.receipt_checksum ||
    syntheticRollbackReceiptChecksum(evidence) !== receipt.receipt_checksum ||
    evidence.kind !== "m26-rollback-receipt-v1" ||
    evidence.batchId !== input.batchId ||
    evidence.rollbackRequestId !== input.rollbackRequestId ||
    evidence.sequence !== input.sequence ||
    evidence.entryId !== input.entryId ||
    evidence.requestId !== receipt.request_id ||
    evidence.result !== receipt.result ||
    evidence.reasonCode !== receipt.reason_code ||
    evidence.expectedFingerprint !== receipt.before_fingerprint ||
    evidence.observedFingerprint !== receipt.after_fingerprint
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
    "SELECT s.signal_id FROM discover_relevance_decisions s WHERE s.source_item_id=$1 ORDER BY s.signal_id FOR UPDATE",
    "SELECT a.id FROM person_aliases a WHERE a.source_item_id=$1 ORDER BY a.id FOR UPDATE",
    "SELECT s.id FROM person_field_sources s WHERE s.source_item_id=$1 ORDER BY s.id FOR UPDATE",
    "SELECT i.id FROM person_interactions i WHERE i.source_item_id=$1 ORDER BY i.id FOR UPDATE",
    "SELECT v.id FROM person_interaction_versions v WHERE v.source_item_id=$1 ORDER BY v.id FOR UPDATE",
    "SELECT s.id FROM person_interaction_sources s WHERE s.source_item_id=$1 ORDER BY s.id FOR UPDATE",
    "SELECT r.id FROM person_relationships r WHERE r.library_item_id=$1 ORDER BY r.id FOR UPDATE",
    "SELECT m.id FROM review_collection_members m WHERE m.item_id=$1 ORDER BY m.id FOR UPDATE",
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

async function readProjectReverseReferences(
  tx: TransactionSql,
  projectId: string,
  batchId: string,
) {
  const quests = await tx.unsafe<RawQuest[]>(
    "SELECT id, owner_key, request_id, project_id, title, notes, estimate_minutes, status, blocked_reason, source_item_id, version FROM quests WHERE project_id=$1 ORDER BY id FOR UPDATE",
    [projectId],
  );
  const childDispositions: {
    entry: RawEntry;
    afterSnapshot: Record<string, unknown>;
    expectedFingerprint: string;
    observedFingerprint: string;
  }[] = [];
  const retainedQuests: { id: string; reasonCode: string }[] = [];
  const openQuestRuns: { id: string; questId: string }[] = [];
  for (const quest of quests) {
    const runs = await tx<{ id: string }[]>`
      SELECT r.id
        FROM agent_runs r
       WHERE r.quest_id=${quest.id}
         AND ${openRunPredicate(tx, "r")}
       ORDER BY r.id
       FOR UPDATE`;
    openQuestRuns.push(
      ...runs.map((run) => ({ id: run.id, questId: quest.id })),
    );

    const entries = await tx.unsafe<RawEntry[]>(
      "SELECT * FROM import_ledger_entries WHERE batch_id=$1 AND entry_kind='quest' AND destination_id=$2 ORDER BY sequence FOR SHARE",
      [batchId, quest.id],
    );
    const entry = entries.length === 1 ? entries[0] : undefined;
    const afterSnapshot = entry?.after_snapshot;
    const currentSnapshot = entry
      ? questSnapshot(quest, entry.source_key)
      : null;
    const expectedFingerprint = afterSnapshot
      ? fingerprint(afterSnapshot)
      : null;
    const observedFingerprint = currentSnapshot
      ? fingerprint({ present: true, ...currentSnapshot })
      : null;
    let reasonCode = "shared-reference";
    let proofVerified = Boolean(
      entry &&
      entry.entry_kind === "quest" &&
      entry.destination_kind === "quest" &&
      entry.destination_id === quest.id &&
      entry.decision === "create" &&
      entry.status === "committed" &&
      afterSnapshot?.present === true &&
      afterSnapshot.identity === quest.id &&
      afterSnapshot.destination === quest.id &&
      afterSnapshot.owner === "local" &&
      afterSnapshot.entryKind === "quest" &&
      afterSnapshot.sourceKey === entry.source_key &&
      typeof afterSnapshot.creationProof === "string" &&
      typeof afterSnapshot.mutableChecksum === "string" &&
      afterSnapshot.mutableFingerprint === afterSnapshot.mutableChecksum &&
      typeof afterSnapshot.version === "number" &&
      Number.isSafeInteger(afterSnapshot.version) &&
      afterSnapshot.version >= 1 &&
      currentSnapshot &&
      stableJson(currentSnapshot) === stableJson(snapshotDomain(afterSnapshot)),
    );
    if (quest.owner_key !== "local") reasonCode = "foreign-owner";
    else if (!entry) reasonCode = "preexisting-child";
    else if (entries.length !== 1) reasonCode = "shared-child";
    else if (!proofVerified) reasonCode = "child-changed";
    if (entry && proofVerified) {
      try {
        const applyProof = await assertSyntheticApplyReceiptProofInTransaction(
          tx,
          { batchId, entryId: entry.id, sequence: entry.sequence },
        );
        proofVerified = Boolean(
          applyProof.receipt.result === "created" &&
          applyProof.receipt.requestId === afterSnapshot?.creationProof &&
          applyProof.receipt.receiptChecksum ===
            entry.operation_receipt_checksum,
        );
      } catch (error) {
        if (!(error instanceof SyntheticImportLeaseError)) throw error;
        proofVerified = false;
      }
      if (!proofVerified) reasonCode = "child-proof-missing";
    }
    if (
      entry &&
      proofVerified &&
      afterSnapshot &&
      expectedFingerprint &&
      observedFingerprint
    ) {
      childDispositions.push({
        entry,
        afterSnapshot,
        expectedFingerprint,
        observedFingerprint,
      });
    } else {
      retainedQuests.push({ id: quest.id, reasonCode });
    }
  }
  const milestones = await tx.unsafe<{ id: string; owner_key: string }[]>(
    "SELECT id, owner_key FROM project_milestones WHERE project_id=$1 ORDER BY id FOR UPDATE",
    [projectId],
  );
  const libraryLinks = await tx.unsafe<{ item_id: string }[]>(
    "SELECT item_id FROM project_library_items WHERE project_id=$1 ORDER BY item_id FOR UPDATE",
    [projectId],
  );
  const personRelationships = await tx.unsafe<{ id: string }[]>(
    "SELECT id FROM person_relationships WHERE project_id=$1 ORDER BY id FOR UPDATE",
    [projectId],
  );
  const recurrenceOccurrences = await tx.unsafe<{ id: string }[]>(
    "SELECT id FROM recurrence_occurrences WHERE instance_project_id=$1 ORDER BY id FOR UPDATE",
    [projectId],
  );
  const events = await tx.unsafe<
    { id: string; owner_key: string; payload: unknown }[]
  >(
    "SELECT id, owner_key, payload FROM project_events WHERE project_id=$1 ORDER BY id FOR UPDATE",
    [projectId],
  );
  const nonBatchHistory = events.filter(
    (event) =>
      event.owner_key !== "local" ||
      !event.payload ||
      typeof event.payload !== "object" ||
      (event.payload as Record<string, unknown>).importId !== batchId,
  );
  return {
    quests,
    childDispositions,
    retainedQuests,
    runs: openQuestRuns,
    milestones,
    libraryLinks,
    personRelationships,
    recurrenceOccurrences,
    events,
    nonBatchHistory,
  };
}

async function recordRetainedProjectChildDisposition(
  tx: TransactionSql,
  input: {
    batchId: string;
    rollbackRequestId: string;
    leaseFence: number;
    child: {
      entry: RawEntry;
      afterSnapshot: Record<string, unknown>;
      expectedFingerprint: string;
      observedFingerprint: string;
    };
  },
) {
  const entry = input.child.entry;
  const requestId = deterministicUuid(
    `m26:rollback-request:${input.rollbackRequestId}:${entry.id}`,
  );
  const previous = await readRollbackReceipt(tx, {
    batchId: input.batchId,
    entryId: entry.id,
    sequence: entry.sequence,
  });
  if (previous) {
    if (!previous.proof)
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    return assertReplay(previous.receipt, previous.proof, {
      requestId,
      receiptChecksum: previous.receipt.receipt_checksum,
      batchId: input.batchId,
      entryId: entry.id,
      sequence: entry.sequence,
      rollbackRequestId: input.rollbackRequestId,
    });
  }
  const evidence = buildSyntheticRollbackReceiptEvidence({
    batchId: input.batchId,
    rollbackRequestId: input.rollbackRequestId,
    sequence: entry.sequence,
    entryId: entry.id,
    requestId,
    result: "skipped",
    reasonCode: "retained-project-child",
    leaseFence: input.leaseFence,
    destinationId: String(entry.destination_id),
    expectedVersion:
      typeof input.child.afterSnapshot.version === "number"
        ? input.child.afterSnapshot.version
        : null,
    observedVersion:
      typeof input.child.afterSnapshot.version === "number"
        ? input.child.afterSnapshot.version
        : null,
    expectedFingerprint: input.child.expectedFingerprint,
    observedFingerprint: input.child.observedFingerprint,
  });
  const receiptChecksum = syntheticRollbackReceiptChecksum(evidence);
  const receiptRows = await tx.unsafe<RawReceipt[]>(
    "INSERT INTO import_operation_receipts (id, batch_id, sequence, entry_id, operation, request_id, before_fingerprint, after_fingerprint, result, reason_code, receipt_checksum) VALUES ($1,$2,$3,$4,'rollback',$5,$6,$7,$8,$9,$10) RETURNING *",
    [
      deterministicUuid(`m26:rollback-receipt:${input.batchId}:${entry.id}`),
      input.batchId,
      entry.sequence,
      entry.id,
      requestId,
      input.child.expectedFingerprint,
      input.child.observedFingerprint,
      "skipped",
      "retained-project-child",
      receiptChecksum,
    ],
  );
  await tx.unsafe(
    "INSERT INTO import_rollback_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_rollback_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
    [
      input.batchId,
      entry.sequence,
      entry.id,
      requestId,
      input.leaseFence,
      receiptChecksum,
      tx.json(evidence as postgres.JSONValue),
    ],
  );
  return {
    result: "skipped" as const,
    status: entry.status,
    receipt: receiptRows[0],
    evidence,
    replayed: false as const,
  };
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
      batchId: input.batchId,
      entryId: entry.id,
      sequence: entry.sequence,
      rollbackRequestId: input.rollbackRequestId,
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
    const sourceRows = await tx.unsafe<
      { id: string; version: number; status: string }[]
    >(
      "SELECT id, version, status FROM content_items WHERE owner_key='local' AND id=$1 FOR UPDATE",
      [relation.source_item_id],
    );
    const source = sourceRows[0];
    const sourceStable =
      source?.status === "active" && source.version === relation.source_version;
    const observedSnapshot = relationSnapshot(relation);
    observedVersion = relation.version;
    observedFingerprint = fingerprint({ present: true, ...observedSnapshot });
    if (
      relation.owner_key === "local" &&
      relation.import_id === input.batchId &&
      relation.relation_status === "active" &&
      sourceStable &&
      relation.version === expectedSnapshot.version &&
      stableJson(observedSnapshot) === stableJson(expectedDomain)
    ) {
      await retireNoteRelationInTransaction(tx, relation.id, relation.version);
      result = "retired";
      reasonCode = "batch-owned-unchanged";
    } else if (relation.owner_key !== "local") reasonCode = "foreign-owner";
    else if (relation.import_id !== input.batchId)
      reasonCode = "shared-or-foreign-import";
    else if (!sourceStable) reasonCode = "source-changed";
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
  return {
    result,
    status,
    receipt: receiptRows[0],
    evidence,
    replayed: false as const,
  };
}

/** Remove one unchanged, batch-created attachment row without touching bytes. */
export async function rollbackSyntheticAttachmentInTransaction(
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
  const destinationId = entry?.destination_id;
  const afterSnapshot = entry?.after_snapshot;
  if (
    !entry ||
    entry.entry_kind !== "attachment" ||
    entry.decision !== "create" ||
    !destinationId ||
    !afterSnapshot ||
    afterSnapshot.present !== true ||
    afterSnapshot.identity !== destinationId ||
    afterSnapshot.owner !== "local" ||
    afterSnapshot.destination !== destinationId ||
    typeof afterSnapshot.creationProof !== "string" ||
    typeof afterSnapshot.itemId !== "string" ||
    typeof afterSnapshot.sourceKey !== "string" ||
    typeof afterSnapshot.checksumSha256 !== "string" ||
    typeof afterSnapshot.byteSize !== "number" ||
    typeof afterSnapshot.position !== "number" ||
    typeof afterSnapshot.detectedMediaType !== "string" ||
    typeof afterSnapshot.version !== "number" ||
    typeof afterSnapshot.mutableFingerprint !== "string"
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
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
      batchId: input.batchId,
      entryId: entry.id,
      sequence: entry.sequence,
      rollbackRequestId: input.rollbackRequestId,
    });
  }
  if (!["committed", "unchanged"].includes(entry.status))
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  const applyReceipts = await tx.unsafe<RawReceipt[]>(
    "SELECT * FROM import_operation_receipts WHERE batch_id=$1 AND operation='apply' AND entry_id=$2 AND sequence=$3 FOR SHARE",
    [input.batchId, entry.id, entry.sequence],
  );
  const applyReceipt = applyReceipts[0];
  if (
    applyReceipts.length !== 1 ||
    !applyReceipt ||
    applyReceipt.request_id !== afterSnapshot.creationProof ||
    applyReceipt.receipt_checksum !== entry.operation_receipt_checksum
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  const expectedFingerprint = fingerprint(afterSnapshot);
  const itemRows = await tx.unsafe<
    { id: string; owner_key: string; status: string }[]
  >("SELECT id, owner_key, status FROM content_items WHERE id=$1 FOR UPDATE", [
    afterSnapshot.itemId,
  ]);
  const attachmentRows = await tx.unsafe<RawAttachment[]>(
    "SELECT id, content_item_id, source_key, checksum_sha256, byte_size, position, detected_media_type, version FROM content_item_attachments WHERE owner_key='local' AND id=$1 FOR UPDATE",
    [destinationId],
  );
  const attachment = attachmentRows[0];
  // Current M24 schema has no separate attachment-source relation. A blob
  // referenced by another canonical attachment is the shared-source case.
  const sourceRows = await tx.unsafe<{ id: string }[]>(
    "SELECT id FROM content_item_attachments WHERE owner_key='local' AND checksum_sha256=(SELECT checksum_sha256 FROM content_item_attachments WHERE id=$1) AND id<>$1 ORDER BY id FOR UPDATE",
    [destinationId],
  );
  const observedSnapshot = attachment
    ? attachmentApplySnapshot(
        attachment,
        destinationId,
        afterSnapshot.creationProof,
        afterSnapshot.mutableFingerprint,
      )
    : null;
  let result: "retired" | "skipped" | "conflict" = "conflict";
  let reasonCode = "missing-attachment";
  if (!itemRows[0] || itemRows[0].owner_key !== "local")
    reasonCode = "foreign-owner";
  else if (itemRows[0].status !== "active") reasonCode = "source-changed";
  else if (applyReceipt.result !== "created") {
    result = "skipped";
    reasonCode = "reused-or-shared";
  } else if (!attachment) reasonCode = "missing-attachment";
  else if (sourceRows.length > 0) {
    result = "skipped";
    reasonCode = "shared-source-reference";
  } else if (
    stableJson(snapshotDomain(observedSnapshot!)) !==
    stableJson(snapshotDomain(afterSnapshot))
  )
    reasonCode = "attachment-changed";
  else {
    const deleted = await tx.unsafe(
      "DELETE FROM content_item_attachments WHERE owner_key='local' AND id=$1 AND version=$2 RETURNING id",
      [destinationId, attachment.version],
    );
    if (!deleted[0]) throw new SyntheticImportLeaseError("stale-fence");
    result = "retired";
    reasonCode = "batch-owned-unchanged";
  }
  const evidence = buildSyntheticRollbackReceiptEvidence({
    batchId: input.batchId,
    rollbackRequestId: input.rollbackRequestId,
    sequence: entry.sequence,
    entryId: entry.id,
    requestId: perEntryRequestId,
    result,
    reasonCode,
    leaseFence: input.leaseFence,
    destinationId,
    expectedVersion: afterSnapshot.version,
    observedVersion: attachment?.version ?? null,
    expectedFingerprint,
    observedFingerprint: observedSnapshot
      ? fingerprint(observedSnapshot)
      : null,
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
  return {
    result,
    status:
      result === "retired"
        ? "rolled_back"
        : result === "conflict"
          ? "conflict"
          : entry.status,
    receipt: receiptRows[0],
    evidence,
    replayed: false as const,
  };
}

function attachmentApplySnapshot(
  row: RawAttachment,
  destinationId: string,
  creationProof: string,
  mutableFingerprint: string,
) {
  const byteSize = Number(row.byte_size);
  return {
    id: row.id,
    itemId: row.content_item_id,
    sourceKey: row.source_key,
    checksumSha256: row.checksum_sha256,
    byteSize,
    position: Number(row.position),
    detectedMediaType: row.detected_media_type,
    present: true,
    identity: destinationId,
    owner: "local",
    destination: destinationId,
    creationProof,
    version: Number(row.version),
    mutableFingerprint,
    byteChecksum: row.checksum_sha256,
    byteLength: byteSize,
    mediaType: row.detected_media_type,
  };
}

/** Archive one unchanged, batch-created synthetic Project. */
export async function rollbackSyntheticProjectInTransaction(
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
  if (
    !entry ||
    entry.entry_kind !== "project" ||
    entry.destination_kind !== "project" ||
    entry.decision !== "create"
  )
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
      batchId: input.batchId,
      entryId: entry.id,
      sequence: entry.sequence,
      rollbackRequestId: input.rollbackRequestId,
    });
  }
  if (!entry.destination_id || !["committed"].includes(entry.status))
    throw new SyntheticImportLeaseError("batch-conflict");
  const afterSnapshot = entry.after_snapshot;
  if (
    !entry.before_snapshot ||
    entry.before_snapshot.present !== false ||
    !afterSnapshot?.present ||
    afterSnapshot.identity !== entry.destination_id ||
    afterSnapshot.destination !== entry.destination_id ||
    afterSnapshot.owner !== "local" ||
    afterSnapshot.entryKind !== "project" ||
    afterSnapshot.sourceKey !== entry.source_key ||
    typeof afterSnapshot.creationProof !== "string" ||
    typeof afterSnapshot.mutableChecksum !== "string" ||
    afterSnapshot.mutableFingerprint !== afterSnapshot.mutableChecksum ||
    typeof afterSnapshot.version !== "number" ||
    !Number.isSafeInteger(afterSnapshot.version) ||
    afterSnapshot.version < 1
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
    applyReceipt.request_id !== afterSnapshot.creationProof ||
    applyReceipt.receipt_checksum !== entry.operation_receipt_checksum
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");

  const projectRows = await tx.unsafe<RawProject[]>(
    "SELECT * FROM projects WHERE id=$1 FOR UPDATE",
    [entry.destination_id],
  );
  const project = projectRows[0];
  const expectedDomain = snapshotDomain(afterSnapshot);
  const expectedFingerprint = fingerprint(afterSnapshot);
  let result: "archived" | "conflict" | "skipped" = "conflict";
  let reasonCode = "missing-project";
  let observedVersion: number | null = null;
  let observedFingerprint: string | null = null;
  const childDispositionResults: unknown[] = [];
  if (project) {
    const currentDomain = projectSnapshot(project, entry.source_key);
    observedVersion = project.version;
    observedFingerprint = fingerprint({ present: true, ...currentDomain });
    if (project.owner_key !== "local") reasonCode = "foreign-owner";
    else if (stableJson(currentDomain) !== stableJson(expectedDomain))
      reasonCode = "project-changed";
    else {
      const references = await readProjectReverseReferences(
        tx,
        project.id,
        input.batchId,
      );
      if (references.runs.length > 0) reasonCode = "active-run";
      else if (references.retainedQuests.length > 0)
        reasonCode = "shared-reference";
      else if (
        references.milestones.length > 0 ||
        references.libraryLinks.length > 0 ||
        references.personRelationships.length > 0 ||
        references.recurrenceOccurrences.length > 0
      )
        reasonCode = "shared-reference";
      else if (references.nonBatchHistory.length > 0)
        reasonCode = "history-present";
      else {
        const archived = await tx.unsafe<RawProject[]>(
          "UPDATE projects SET state='archived', archived_from_state=$2, updated_at=now(), version=version+1 WHERE id=$1 AND owner_key='local' AND state=$3 AND version=$4 RETURNING *",
          [project.id, project.state, project.state, project.version],
        );
        if (!archived[0]) throw new SyntheticImportLeaseError("stale-fence");
        await recordProjectEvent(tx, project.id, "project_state_changed", {
          from: project.state,
          to: "archived",
          importId: input.batchId,
          rollbackRequestId: input.rollbackRequestId,
          sourceKey: entry.source_key,
        });
        result = "archived";
        reasonCode = "batch-owned-unchanged";
        observedVersion = archived[0].version;
        observedFingerprint = fingerprint({
          present: true,
          ...projectSnapshot(archived[0], entry.source_key),
        });
        for (const child of references.childDispositions) {
          childDispositionResults.push(
            await recordRetainedProjectChildDisposition(tx, {
              batchId: input.batchId,
              rollbackRequestId: input.rollbackRequestId,
              leaseFence: input.leaseFence,
              child,
            }),
          );
        }
      }
    }
  }
  if (result === "conflict" && reasonCode !== "missing-project")
    result =
      reasonCode === "project-changed" || reasonCode === "foreign-owner"
        ? "conflict"
        : "skipped";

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
      typeof afterSnapshot.version === "number" ? afterSnapshot.version : null,
    observedVersion,
    expectedFingerprint,
    observedFingerprint,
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
      observedFingerprint,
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
  return {
    result,
    status: result === "archived" ? "rolled_back" : result,
    receipt: receiptRows[0],
    evidence,
    childDispositions: childDispositionResults,
    replayed: false as const,
  };
}

/** Remove one unchanged, batch-created project-library association. */
export async function rollbackSyntheticProjectLibraryLinkInTransaction(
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
  const destinationId = entry?.destination_id;
  const afterSnapshot = entry?.after_snapshot;
  if (
    !entry ||
    entry.entry_kind !== "link" ||
    entry.decision !== "link" ||
    !destinationId ||
    !afterSnapshot ||
    afterSnapshot.associationKind !== "project-library-item"
  )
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
      batchId: input.batchId,
      entryId: entry.id,
      sequence: entry.sequence,
      rollbackRequestId: input.rollbackRequestId,
    });
  }
  if (!["committed", "unchanged"].includes(entry.status))
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  const creationProof = afterSnapshot.creationProof;
  const projectId = afterSnapshot.projectId;
  const itemId = afterSnapshot.itemId;
  const createdAt = afterSnapshot.createdAt;
  const mutableFingerprint = afterSnapshot.mutableFingerprint;
  if (
    afterSnapshot.present !== true ||
    afterSnapshot.identity !== destinationId ||
    afterSnapshot.owner !== "local" ||
    afterSnapshot.destination !== destinationId ||
    typeof creationProof !== "string" ||
    typeof projectId !== "string" ||
    typeof itemId !== "string" ||
    typeof createdAt !== "string" ||
    typeof mutableFingerprint !== "string"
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
    applyReceipt.result !== "linked" ||
    applyReceipt.request_id !== creationProof ||
    applyReceipt.receipt_checksum !== entry.operation_receipt_checksum
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  const expectedSnapshot = afterSnapshot;
  const expectedFingerprint = fingerprint(expectedSnapshot);
  const projectRows = await tx.unsafe<
    { id: string; owner_key: string; state: string }[]
  >("SELECT id, owner_key, state FROM projects WHERE id=$1 FOR UPDATE", [
    projectId,
  ]);
  const itemRows = await tx.unsafe<
    { id: string; owner_key: string; status: string }[]
  >("SELECT id, owner_key, status FROM content_items WHERE id=$1 FOR UPDATE", [
    itemId,
  ]);
  const linkRows = await tx.unsafe<RawProjectLibraryLink[]>(
    "SELECT project_id, item_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS created_at_text FROM project_library_items WHERE project_id=$1 AND item_id=$2 FOR UPDATE",
    [projectId, itemId],
  );
  const link = linkRows[0];
  const observedSnapshot = link
    ? buildProjectLinkSnapshot(
        destinationId,
        link,
        creationProof,
        mutableFingerprint,
      )
    : null;
  let result: "retired" | "conflict" = "conflict";
  let reasonCode = "missing-link";
  if (!projectRows[0] || !itemRows[0]) reasonCode = "missing-destination";
  else if (
    projectRows[0].owner_key !== "local" ||
    itemRows[0].owner_key !== "local"
  )
    reasonCode = "foreign-owner";
  else if (
    projectRows[0].state === "archived" ||
    itemRows[0].status !== "active"
  )
    reasonCode = "destination-changed";
  else if (!link) reasonCode = "missing-link";
  else if (stableJson(observedSnapshot) !== stableJson(expectedSnapshot))
    reasonCode = "link-changed";
  else {
    const deleted = await tx.unsafe(
      "DELETE FROM project_library_items WHERE project_id=$1 AND item_id=$2 RETURNING project_id",
      [projectId, itemId],
    );
    if (!deleted[0]) throw new SyntheticImportLeaseError("stale-fence");
    result = "retired";
    reasonCode = "batch-owned-unchanged";
  }
  const evidence = buildSyntheticRollbackReceiptEvidence({
    batchId: input.batchId,
    rollbackRequestId: input.rollbackRequestId,
    sequence: entry.sequence,
    entryId: entry.id,
    requestId: perEntryRequestId,
    result,
    reasonCode,
    leaseFence: input.leaseFence,
    destinationId,
    expectedVersion: 1,
    observedVersion: result === "retired" ? 2 : null,
    expectedFingerprint,
    observedFingerprint: observedSnapshot
      ? fingerprint(observedSnapshot)
      : null,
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
  return {
    result,
    status: result === "retired" ? "rolled_back" : "conflict",
    receipt: receiptRows[0],
    evidence,
    replayed: false as const,
  };
}

function buildProjectLinkSnapshot(
  identity: string,
  row: RawProjectLibraryLink,
  creationProof: string,
  mutableFingerprint: string,
) {
  return {
    present: true,
    identity,
    owner: "local",
    destination: identity,
    creationProof,
    version: 1,
    mutableFingerprint,
    associationKind: "project-library-item",
    projectId: row.project_id,
    itemId: row.item_id,
    createdAt: row.created_at_text,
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
      batchId: input.batchId,
      entryId: entry.id,
      sequence: entry.sequence,
      rollbackRequestId: input.rollbackRequestId,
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
  return {
    result,
    status,
    receipt: receiptRows[0],
    evidence,
    replayed: false as const,
  };
}
