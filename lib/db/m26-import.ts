import type { TransactionSql } from "./note-relations";
import type postgres from "postgres";
import { createHash } from "node:crypto";
import type {
  ImportBatch,
  ImportBlobLease,
  ImportLedgerEntry,
  ImportOperationReceipt,
} from "./schema";
import type {
  SyntheticImportEntry,
  SyntheticImportPlan,
  SyntheticImportScope,
} from "../m26-synthetic-import";
import {
  assertSyntheticImportScope,
  assertSyntheticImportPlanEntries,
  assertSyntheticImportPlanIntegrity,
  M26_SYNTHETIC_MANIFEST_CHECKSUM,
  M26_SYNTHETIC_PERMISSION_SNAPSHOT,
  M26_SYNTHETIC_SOURCE_FINGERPRINT,
  permissionSnapshotChecksum,
  receiptChecksum,
  stableJson,
} from "../m26-synthetic-import";

const AUTHORITATIVE_PERMISSION_CHECKSUM = permissionSnapshotChecksum(
  M26_SYNTHETIC_PERMISSION_SNAPSHOT,
);

const MIN_LEASE_MS = 1_000;
const MAX_LEASE_MS = 15 * 60 * 1_000;
const TERMINAL_BATCH_STATES = new Set(["applied", "rolled_back", "blocked"]);
type DatabaseInteger = number | string | bigint;
type DatabaseTimestamp = Date | string;

function safeDatabaseInteger(value: DatabaseInteger, label: string) {
  let parsed: number;
  if (typeof value === "bigint") {
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error(`Invalid ${label} from the database.`);
    parsed = Number(value);
  } else if (typeof value === "string") {
    if (!/^\d+$/.test(value))
      throw new Error(`Invalid ${label} from the database.`);
    parsed = Number(value);
  } else {
    parsed = value;
  }
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error(`Invalid ${label} from the database.`);
  return parsed;
}

function safeDatabaseTimestamp(value: DatabaseTimestamp | null, label: string) {
  if (value === null) return null;
  if (typeof value !== "string" && !(value instanceof Date))
    throw new Error(`Invalid ${label} from the database.`);
  if (
    typeof value === "string" &&
    !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(value)
  )
    throw new Error(`Invalid ${label} from the database.`);
  const parsed =
    value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(parsed.getTime()))
    throw new Error(`Invalid ${label} from the database.`);
  return parsed;
}

const BATCH_TRANSITIONS: Record<string, readonly string[]> = {
  pending: ["applying", "blocked"],
  applying: ["reconciling", "blocked"],
  reconciling: ["applying", "rolled_back", "blocked"],
  applied: [],
  rolled_back: [],
  blocked: [],
};

type RawBatch = {
  id: string;
  owner_key: string;
  schema_version: number;
  source_kind: string;
  fixture_revision: string;
  source_fingerprint: string;
  manifest_checksum: string;
  mapping_fingerprint: string;
  permission_snapshot: Record<string, unknown>;
  permission_snapshot_checksum: string;
  state: string;
  expected_counts: Record<string, number>;
  actual_counts: Record<string, number>;
  lease_owner: string | null;
  lease_fence: DatabaseInteger;
  lease_expires_at: DatabaseTimestamp | null;
  apply_receipt_checksum: string | null;
  rollback_receipt_checksum: string | null;
  created_at: DatabaseTimestamp;
  applied_at: DatabaseTimestamp | null;
  reconciled_at: DatabaseTimestamp | null;
  rolled_back_at: DatabaseTimestamp | null;
  updated_at: DatabaseTimestamp;
};

type RawBatchWithLeaseClock = RawBatch & { lease_active: boolean };

type RawEntry = {
  id: string;
  batch_id: string;
  sequence: number;
  source_key: string;
  entry_kind: string;
  source_path: string;
  source_checksum: string;
  occurrence_locator: string | null;
  destination_kind: string | null;
  destination_id: string | null;
  canonical_relation_id: string | null;
  planned_fingerprint: string;
  observed_version: number | null;
  decision: string;
  status: string;
  candidate_destinations: unknown[];
  provenance: Record<string, unknown>;
  before_snapshot: Record<string, unknown> | null;
  after_snapshot: Record<string, unknown> | null;
  reason_code: string | null;
  reason_evidence: Record<string, unknown>;
  retry_class: string | null;
  operation_receipt_checksum: string | null;
  blob_checksum_sha256: string | null;
  created_at: DatabaseTimestamp;
  updated_at: DatabaseTimestamp;
};

type RawLease = {
  owner_key: string;
  batch_id: string;
  checksum_sha256: string;
  lease_owner: string;
  lease_fence: DatabaseInteger;
  state: string;
  expires_at: DatabaseTimestamp;
  renewed_at: DatabaseTimestamp;
  byte_size: DatabaseInteger;
  source_checksum: string;
  source_key: string;
  created_at: DatabaseTimestamp;
  updated_at: DatabaseTimestamp;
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
  created_at: DatabaseTimestamp;
};

type RawApplyReceiptProof = {
  batch_id: string;
  sequence: number;
  entry_id: string;
  request_id: string;
  lease_fence: DatabaseInteger;
  canonical_apply_hash: string;
  evidence: Record<string, unknown>;
  created_at: DatabaseTimestamp;
};

type RawReceiptWithApplyProof = RawReceipt & {
  proof_batch_id: string | null;
  proof_sequence: number | null;
  proof_entry_id: string | null;
  proof_request_id: string | null;
  proof_lease_fence: DatabaseInteger | null;
  proof_canonical_apply_hash: string | null;
  proof_evidence: Record<string, unknown> | null;
  proof_created_at: DatabaseTimestamp | null;
};

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function mapBatch(row: RawBatch): ImportBatch {
  return {
    id: row.id,
    ownerKey: row.owner_key,
    schemaVersion: row.schema_version,
    sourceKind: row.source_kind,
    fixtureRevision: row.fixture_revision,
    sourceFingerprint: row.source_fingerprint,
    manifestChecksum: row.manifest_checksum,
    mappingFingerprint: row.mapping_fingerprint,
    permissionSnapshot: row.permission_snapshot,
    permissionSnapshotChecksum: row.permission_snapshot_checksum,
    state: row.state,
    expectedCounts: row.expected_counts,
    actualCounts: row.actual_counts,
    leaseOwner: row.lease_owner,
    leaseFence: safeDatabaseInteger(
      row.lease_fence,
      "import batch lease fence",
    ),
    leaseExpiresAt: safeDatabaseTimestamp(
      row.lease_expires_at,
      "import batch lease expiry",
    ),
    applyReceiptChecksum: row.apply_receipt_checksum,
    rollbackReceiptChecksum: row.rollback_receipt_checksum,
    createdAt: safeDatabaseTimestamp(
      row.created_at,
      "import batch created_at",
    )!,
    appliedAt: safeDatabaseTimestamp(row.applied_at, "import batch applied_at"),
    reconciledAt: safeDatabaseTimestamp(
      row.reconciled_at,
      "import batch reconciled_at",
    ),
    rolledBackAt: safeDatabaseTimestamp(
      row.rolled_back_at,
      "import batch rolled_back_at",
    ),
    updatedAt: safeDatabaseTimestamp(
      row.updated_at,
      "import batch updated_at",
    )!,
  };
}

function mapEntry(row: RawEntry): ImportLedgerEntry {
  return {
    id: row.id,
    batchId: row.batch_id,
    sequence: row.sequence,
    sourceKey: row.source_key,
    entryKind: row.entry_kind,
    sourcePath: row.source_path,
    sourceChecksum: row.source_checksum,
    occurrenceLocator: row.occurrence_locator,
    destinationKind: row.destination_kind,
    destinationId: row.destination_id,
    canonicalRelationId: row.canonical_relation_id,
    plannedFingerprint: row.planned_fingerprint,
    observedVersion: row.observed_version,
    decision: row.decision,
    status: row.status,
    candidateDestinations: row.candidate_destinations,
    provenance: row.provenance,
    beforeSnapshot: row.before_snapshot,
    afterSnapshot: row.after_snapshot,
    reasonCode: row.reason_code,
    reasonEvidence: row.reason_evidence,
    retryClass: row.retry_class,
    operationReceiptChecksum: row.operation_receipt_checksum,
    blobChecksumSha256: row.blob_checksum_sha256,
    createdAt: safeDatabaseTimestamp(
      row.created_at,
      "ledger entry created_at",
    )!,
    updatedAt: safeDatabaseTimestamp(
      row.updated_at,
      "ledger entry updated_at",
    )!,
  };
}

function mapLease(row: RawLease): ImportBlobLease {
  return {
    ownerKey: row.owner_key,
    batchId: row.batch_id,
    checksumSha256: row.checksum_sha256,
    leaseOwner: row.lease_owner,
    leaseFence: safeDatabaseInteger(row.lease_fence, "blob lease fence"),
    state: row.state,
    expiresAt: safeDatabaseTimestamp(row.expires_at, "blob lease expiry")!,
    renewedAt: safeDatabaseTimestamp(row.renewed_at, "blob lease renewed_at")!,
    byteSize: safeDatabaseInteger(row.byte_size, "blob lease byte size"),
    sourceChecksum: row.source_checksum,
    sourceKey: row.source_key,
    createdAt: safeDatabaseTimestamp(row.created_at, "blob lease created_at")!,
    updatedAt: safeDatabaseTimestamp(row.updated_at, "blob lease updated_at")!,
  };
}

function mapReceipt(row: RawReceipt): ImportOperationReceipt {
  return {
    id: row.id,
    batchId: row.batch_id,
    sequence: row.sequence,
    entryId: row.entry_id,
    operation: row.operation,
    requestId: row.request_id,
    beforeFingerprint: row.before_fingerprint,
    afterFingerprint: row.after_fingerprint,
    result: row.result,
    reasonCode: row.reason_code,
    receiptChecksum: row.receipt_checksum,
    createdAt: safeDatabaseTimestamp(row.created_at, "receipt created_at")!,
  };
}

function mapApplyReceiptProof(row: RawApplyReceiptProof) {
  return {
    batchId: row.batch_id,
    sequence: row.sequence,
    entryId: row.entry_id,
    requestId: row.request_id,
    leaseFence: safeDatabaseInteger(
      row.lease_fence,
      "apply receipt proof lease fence",
    ),
    canonicalApplyHash: row.canonical_apply_hash,
    evidence: row.evidence,
    createdAt: safeDatabaseTimestamp(
      row.created_at,
      "apply receipt proof created_at",
    )!,
  };
}

export function buildSyntheticApplyReceiptEvidence(input: {
  batchId: string;
  sequence: number;
  entryId: string;
  requestId: string;
  result: string;
  beforeFingerprint: string | null;
  afterFingerprint: string | null;
  reasonCode: string | null;
}) {
  return {
    kind: "m26-apply-receipt-v1",
    batchId: input.batchId,
    sequence: input.sequence,
    entryId: input.entryId,
    requestId: input.requestId,
    result: input.result,
    beforeFingerprint: input.beforeFingerprint,
    afterFingerprint: input.afterFingerprint,
    reasonCode: input.reasonCode,
  } as const;
}

export function buildSyntheticAbsentApplySnapshot(input: {
  reason: string;
  outcome?: string;
  outcomeReason?: string;
  details?: Record<string, unknown>;
}) {
  return {
    present: false,
    identity: null,
    owner: null,
    destination: null,
    creationProof: null,
    version: null,
    mutableFingerprint: null,
    absenceReason: input.reason,
    ...(input.outcome ? { outcome: input.outcome } : {}),
    ...(input.outcomeReason ? { outcomeReason: input.outcomeReason } : {}),
    ...(input.details ?? {}),
  } as const;
}

export function buildSyntheticPresentApplySnapshot(
  domain: Record<string, unknown>,
  input: {
    identity: string;
    owner: string;
    destination: string;
    creationProof: string;
    version: number;
    mutableFingerprint?: string;
    asset?: {
      byteChecksum: string;
      byteLength: number;
      mediaType: string;
      sourceKey: string;
    };
  },
) {
  return {
    ...domain,
    present: true,
    identity: input.identity,
    owner: input.owner,
    destination: input.destination,
    creationProof: input.creationProof,
    version: input.version,
    mutableFingerprint: input.mutableFingerprint ?? sha256(stableJson(domain)),
    ...(input.asset ?? {}),
  };
}

function assertApplyReceiptEvidence(
  evidence: Record<string, unknown>,
  input: {
    batchId: string;
    sequence: number;
    entryId: string;
    requestId: string;
    result: string;
    beforeFingerprint: string | null;
    afterFingerprint: string | null;
    reasonCode: string | null;
  },
) {
  const expected = buildSyntheticApplyReceiptEvidence(input);
  if (stableJson(evidence) !== stableJson(expected))
    throw new Error("Invalid synthetic apply receipt proof evidence.");
  if (Buffer.byteLength(stableJson(evidence), "utf8") > 8192)
    throw new Error("Synthetic apply receipt proof evidence is too large.");
}

export async function readSyntheticApplyReceiptWithProofInTransaction(
  tx: TransactionSql,
  input: { batchId: string; entryId: string; sequence: number },
) {
  const rows = await tx.unsafe<RawReceiptWithApplyProof[]>(
    `SELECT r.*,
            p.batch_id AS proof_batch_id,
            p.sequence AS proof_sequence,
            p.entry_id AS proof_entry_id,
            p.request_id AS proof_request_id,
            p.lease_fence AS proof_lease_fence,
            p.canonical_apply_hash AS proof_canonical_apply_hash,
            p.evidence AS proof_evidence,
            p.created_at AS proof_created_at
       FROM import_operation_receipts r
       LEFT JOIN import_apply_receipt_proofs p
         ON p.batch_id = r.batch_id
        AND p.sequence = r.sequence
        AND p.entry_id = r.entry_id
      WHERE r.batch_id=$1
        AND r.operation='apply'
        AND r.entry_id=$2
        AND r.sequence=$3`,
    [input.batchId, input.entryId, input.sequence],
  );
  const row = rows[0];
  if (!row) return null;
  const proof = row.proof_batch_id
    ? mapApplyReceiptProof({
        batch_id: row.proof_batch_id,
        sequence: row.proof_sequence!,
        entry_id: row.proof_entry_id!,
        request_id: row.proof_request_id!,
        lease_fence: row.proof_lease_fence!,
        canonical_apply_hash: row.proof_canonical_apply_hash!,
        evidence: row.proof_evidence!,
        created_at: row.proof_created_at!,
      })
    : null;
  return { receipt: mapReceipt(row), proof };
}

export async function assertSyntheticApplyReceiptProofInTransaction(
  tx: TransactionSql,
  input: { batchId: string; entryId: string; sequence: number },
) {
  const result = await readSyntheticApplyReceiptWithProofInTransaction(
    tx,
    input,
  );
  if (
    !result ||
    !result.proof ||
    result.proof.requestId !== result.receipt.requestId ||
    result.proof.canonicalApplyHash !== result.receipt.receiptChecksum
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  if (
    stableJson(result.proof.evidence) !==
    stableJson(
      buildSyntheticApplyReceiptEvidence({
        batchId: result.receipt.batchId,
        sequence: result.receipt.sequence,
        entryId: result.receipt.entryId,
        requestId: result.receipt.requestId,
        result: result.receipt.result,
        beforeFingerprint: result.receipt.beforeFingerprint,
        afterFingerprint: result.receipt.afterFingerprint,
        reasonCode: result.receipt.reasonCode,
      }),
    )
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  return result;
}

function assertPlanAuthority(plan: SyntheticImportPlan) {
  if (
    plan.batch.sourceFingerprint !== M26_SYNTHETIC_SOURCE_FINGERPRINT ||
    plan.batch.manifestChecksum !== M26_SYNTHETIC_MANIFEST_CHECKSUM ||
    permissionSnapshotChecksum(plan.batch.permissionSnapshot) !==
      AUTHORITATIVE_PERMISSION_CHECKSUM
  )
    throw new SyntheticImportLeaseError("batch-conflict");
}

function persistedEntryAuthorityShape(entry: RawEntry) {
  return {
    sourceKey: entry.source_key,
    entryKind: entry.entry_kind,
    sourcePath: entry.source_path,
    sourceChecksum: entry.source_checksum,
    occurrenceLocator: entry.occurrence_locator,
    destinationKind: entry.destination_kind,
    destinationId: entry.destination_id,
    plannedFingerprint: entry.planned_fingerprint,
    decision: entry.decision,
    candidateDestinations: entry.candidate_destinations,
    provenance: entry.provenance,
    reasonCode: entry.reason_code,
    retryClass: entry.retry_class,
  };
}

function plannedEntryAuthorityShape(
  plan: SyntheticImportPlan,
  entry: SyntheticImportEntry,
) {
  return {
    sourceKey: entry.sourceKey,
    entryKind: entry.entryKind,
    sourcePath: entry.sourcePath,
    sourceChecksum: entry.sourceChecksum,
    occurrenceLocator: entry.occurrenceLocator ?? null,
    destinationKind: entry.destinationKind ?? null,
    destinationId: entry.destinationId,
    plannedFingerprint: entry.plannedFingerprint,
    decision: entry.decision,
    candidateDestinations: entry.candidateDestinations ?? [],
    provenance: entryProvenance(plan, entry),
    reasonCode: entry.reasonCode ?? null,
    retryClass: entry.retryClass ?? null,
  };
}

function assertImmutableApplySnapshot(
  snapshot: Record<string, unknown> | null,
  entry: RawEntry,
  label: string,
) {
  if (!snapshot || Array.isArray(snapshot) || typeof snapshot !== "object")
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  if (
    Object.keys(snapshot).length > 64 ||
    Buffer.byteLength(stableJson(snapshot), "utf8") > 8192 ||
    "bytes" in snapshot ||
    "rawBytes" in snapshot
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  if (
    typeof snapshot.present !== "boolean" ||
    !(typeof snapshot.identity === "string" || snapshot.identity === null) ||
    !(typeof snapshot.owner === "string" || snapshot.owner === null) ||
    !(
      typeof snapshot.destination === "string" || snapshot.destination === null
    ) ||
    !(
      typeof snapshot.creationProof === "string" ||
      snapshot.creationProof === null
    ) ||
    !(typeof snapshot.version === "number" || snapshot.version === null) ||
    !(
      typeof snapshot.mutableFingerprint === "string" ||
      snapshot.mutableFingerprint === null
    )
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  if (snapshot.present) {
    const version = snapshot.version;
    const mutableFingerprint = snapshot.mutableFingerprint;
    if (
      typeof snapshot.identity !== "string" ||
      typeof snapshot.owner !== "string" ||
      typeof snapshot.destination !== "string" ||
      typeof snapshot.creationProof !== "string" ||
      !Number.isSafeInteger(version) ||
      (version as number) < 1 ||
      typeof mutableFingerprint !== "string" ||
      !/^[0-9a-f]{64}$/.test(mutableFingerprint)
    )
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
  } else if (
    snapshot.identity !== null ||
    snapshot.owner !== null ||
    snapshot.destination !== null ||
    snapshot.creationProof !== null ||
    snapshot.version !== null ||
    snapshot.mutableFingerprint !== null ||
    typeof snapshot.absenceReason !== "string"
  ) {
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  }
  if (
    entry.entry_kind === "attachment" &&
    snapshot.present &&
    (() => {
      const byteChecksum = snapshot.byteChecksum;
      const byteLength = snapshot.byteLength;
      return (
        typeof byteChecksum !== "string" ||
        !/^[0-9a-f]{64}$/.test(byteChecksum) ||
        !Number.isSafeInteger(byteLength) ||
        (byteLength as number) < 0 ||
        typeof snapshot.mediaType !== "string" ||
        typeof snapshot.sourceKey !== "string"
      );
    })()
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  if (label.length === 0) throw new Error("Invalid snapshot label.");
}

function snapshotChecksum(snapshot: Record<string, unknown>) {
  return sha256(stableJson(snapshot));
}

export function syntheticApplyAttestationChecksum(input: {
  batchId: string;
  permissionSnapshotChecksum: string;
  entries: readonly {
    sequence: number;
    entryId: string;
    requestId: string;
    result: string;
    status: string;
    beforeFingerprint: string;
    afterFingerprint: string;
    beforeSnapshot: Record<string, unknown>;
    afterSnapshot: Record<string, unknown>;
    receiptChecksum: string;
  }[];
}) {
  return sha256(
    stableJson({
      kind: "m26-apply-attestation-v1",
      batchId: input.batchId,
      permissionSnapshotChecksum: input.permissionSnapshotChecksum,
      entries: [...input.entries]
        .sort(
          (left, right) =>
            left.sequence - right.sequence ||
            left.entryId.localeCompare(right.entryId),
        )
        .map((entry) => ({
          sequence: entry.sequence,
          entryId: entry.entryId,
          requestId: entry.requestId,
          result: entry.result,
          status: entry.status,
          beforeFingerprint: entry.beforeFingerprint,
          afterFingerprint: entry.afterFingerprint,
          beforeSnapshotChecksum: snapshotChecksum(entry.beforeSnapshot),
          afterSnapshotChecksum: snapshotChecksum(entry.afterSnapshot),
          receiptChecksum: entry.receiptChecksum,
        })),
    }),
  );
}

/** Verify every immutable apply proof, then atomically complete this fenced batch. */
export async function finalizeSyntheticApplyInTransaction(
  tx: TransactionSql,
  input: {
    plan: SyntheticImportPlan;
    expectedCounts: Record<string, number>;
    leaseOwner: string;
    leaseFence: number;
  },
) {
  assertPlanAuthority(input.plan);
  assertSyntheticImportPlanEntries(input.plan.entries);
  assertSyntheticImportPlanIntegrity(input.plan, input.expectedCounts);
  const batch = await assertSyntheticBatchLeaseInTransaction(tx, {
    batchId: input.plan.batch.id,
    leaseOwner: input.leaseOwner,
    leaseFence: input.leaseFence,
  });
  if (batch.state !== "applying")
    throw new SyntheticImportLeaseError("batch-conflict");
  if (
    batch.expectedCounts &&
    stableJson(batch.expectedCounts) !== stableJson(input.expectedCounts)
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  if (batch.applyReceiptChecksum !== null)
    throw new SyntheticImportLeaseError("batch-conflict");
  if (
    batch.ownerKey !== "local" ||
    batch.schemaVersion !== input.plan.batch.schemaVersion ||
    batch.sourceKind !== input.plan.batch.sourceKind ||
    batch.fixtureRevision !== input.plan.batch.fixtureRevision ||
    batch.sourceFingerprint !== input.plan.batch.sourceFingerprint ||
    batch.manifestChecksum !== input.plan.batch.manifestChecksum ||
    batch.mappingFingerprint !== input.plan.batch.mappingFingerprint ||
    stableJson(batch.permissionSnapshot) !==
      stableJson(input.plan.batch.permissionSnapshot) ||
    batch.permissionSnapshotChecksum !==
      permissionSnapshotChecksum(input.plan.batch.permissionSnapshot)
  )
    throw new SyntheticImportLeaseError("batch-conflict");

  const entryRows = await tx.unsafe<RawEntry[]>(
    "SELECT * FROM import_ledger_entries WHERE batch_id=$1 ORDER BY sequence, id FOR UPDATE",
    [input.plan.batch.id],
  );
  if (entryRows.length !== input.plan.entries.length)
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  const entryBySequence = new Map(entryRows.map((row) => [row.sequence, row]));
  const attestationEntries: {
    sequence: number;
    entryId: string;
    requestId: string;
    result: string;
    status: string;
    beforeFingerprint: string;
    afterFingerprint: string;
    beforeSnapshot: Record<string, unknown>;
    afterSnapshot: Record<string, unknown>;
    receiptChecksum: string;
  }[] = [];
  for (const planned of input.plan.entries) {
    const row = entryBySequence.get(planned.sequence);
    if (
      !row ||
      row.id !== planned.id ||
      row.batch_id !== input.plan.batch.id ||
      row.sequence !== planned.sequence ||
      stableJson(persistedEntryAuthorityShape(row)) !==
        stableJson(plannedEntryAuthorityShape(input.plan, planned))
    )
      throw new SyntheticImportLeaseError("batch-conflict");
    if (
      (planned.decision === "unresolved" && row.status !== "unresolved") ||
      (planned.decision !== "unresolved" &&
        !["committed", "unchanged"].includes(row.status)) ||
      (planned.decision === "unresolved" && row.destination_id !== null)
    )
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    assertImmutableApplySnapshot(row.before_snapshot, row, "before");
    assertImmutableApplySnapshot(row.after_snapshot, row, "after");
    if (
      row.after_snapshot?.present === true &&
      (row.destination_id === null ||
        row.after_snapshot.identity !== row.destination_id ||
        row.after_snapshot.destination !== row.destination_id ||
        row.after_snapshot.owner !== "local" ||
        row.after_snapshot.creationProof !== planned.requestId)
    )
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    if (
      planned.decision === "unresolved" &&
      (row.after_snapshot?.present !== false ||
        row.after_snapshot.outcome !== "unresolved" ||
        typeof row.after_snapshot.outcomeReason !== "string")
    )
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    const receipts = await tx.unsafe<RawReceipt[]>(
      "SELECT * FROM import_operation_receipts WHERE batch_id=$1 AND operation='apply' AND entry_id=$2 AND sequence=$3 FOR UPDATE",
      [input.plan.batch.id, row.id, row.sequence],
    );
    const proofs = await tx.unsafe<RawApplyReceiptProof[]>(
      "SELECT * FROM import_apply_receipt_proofs WHERE batch_id=$1 AND entry_id=$2 AND sequence=$3 FOR UPDATE",
      [input.plan.batch.id, row.id, row.sequence],
    );
    const receipt = receipts[0];
    const proof = proofs[0];
    // Insert-time validation bound each immutable proof to its active fence.
    // A reclaimed batch may finish work already committed by an earlier fence.
    const proofFence = proof
      ? safeDatabaseInteger(
          proof.lease_fence,
          "apply receipt proof lease fence",
        )
      : 0;
    if (
      receipts.length !== 1 ||
      proofs.length !== 1 ||
      !receipt ||
      !proof ||
      receipt.request_id !== planned.requestId ||
      receipt.receipt_checksum !== row.operation_receipt_checksum ||
      receipt.before_fingerprint !== snapshotChecksum(row.before_snapshot!) ||
      receipt.after_fingerprint !== snapshotChecksum(row.after_snapshot!) ||
      proof.request_id !== receipt.request_id ||
      proofFence < 1 ||
      proofFence > batch.leaseFence ||
      proof.canonical_apply_hash !== receipt.receipt_checksum
    )
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    const allowedResults =
      planned.decision === "unresolved"
        ? ["unresolved"]
        : planned.decision === "link"
          ? ["linked"]
          : planned.decision === "create"
            ? ["created", "reused", "unchanged"]
            : [];
    if (!allowedResults.includes(receipt.result))
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    if (
      stableJson(proof.evidence) !==
      stableJson(
        buildSyntheticApplyReceiptEvidence({
          batchId: receipt.batch_id,
          sequence: receipt.sequence,
          entryId: receipt.entry_id,
          requestId: receipt.request_id,
          result: receipt.result,
          beforeFingerprint: receipt.before_fingerprint,
          afterFingerprint: receipt.after_fingerprint,
          reasonCode: receipt.reason_code,
        }),
      )
    )
      throw new SyntheticImportLeaseError("incomplete-apply-proof");
    attestationEntries.push({
      sequence: row.sequence,
      entryId: row.id,
      requestId: receipt.request_id,
      result: receipt.result,
      status: row.status,
      beforeFingerprint: receipt.before_fingerprint!,
      afterFingerprint: receipt.after_fingerprint!,
      beforeSnapshot: row.before_snapshot!,
      afterSnapshot: row.after_snapshot!,
      receiptChecksum: receipt.receipt_checksum,
    });
  }
  if (stableJson(batch.actualCounts) !== stableJson(input.expectedCounts))
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  const attestation = syntheticApplyAttestationChecksum({
    batchId: batch.id,
    permissionSnapshotChecksum: batch.permissionSnapshotChecksum,
    entries: attestationEntries,
  });
  const updated = await tx.unsafe<RawBatch[]>(
    "UPDATE import_batches SET state='applied', apply_receipt_checksum=$1, lease_owner=NULL, lease_expires_at=NULL, applied_at=now(), updated_at=now() WHERE id=$2 AND owner_key='local' AND state='applying' AND lease_owner=$3 AND lease_fence=$4 AND lease_expires_at > clock_timestamp() RETURNING *",
    [attestation, batch.id, input.leaseOwner, input.leaseFence],
  );
  if (!updated[0]) throw new SyntheticImportLeaseError("stale-fence");
  return mapBatch(updated[0]);
}

export async function beginSyntheticApplyInTransaction(
  tx: TransactionSql,
  input: {
    scope: SyntheticImportScope;
    plan: SyntheticImportPlan;
    expectedCounts: Record<string, number>;
    leaseOwner: string;
    leaseMs: number;
  },
) {
  assertSyntheticImportScope(input.scope);
  assertPlanAuthority(input.plan);
  if (
    input.plan.batch.sourceKind !== input.scope.sourceKind ||
    input.plan.batch.fixtureRevision !== input.scope.fixtureRevision ||
    input.plan.batch.permissionVersion !== input.scope.permissionVersion
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const batch = await persistSyntheticPlanInTransaction(
    tx,
    input.plan,
    input.expectedCounts,
  );
  const claimed = await claimSyntheticBatchLeaseInTransaction(tx, {
    batchId: String(batch.id),
    leaseOwner: input.leaseOwner,
    leaseMs: input.leaseMs,
  });
  const surface = await lockSyntheticBatchSurfaceInTransaction(
    tx,
    input.plan.batch.id,
  );
  return { ...surface, batch: claimed };
}

export class SyntheticImportLeaseError extends Error {
  readonly code:
    | "lease-expired"
    | "stale-fence"
    | "batch-conflict"
    | "incomplete-apply-proof";

  constructor(code: SyntheticImportLeaseError["code"]) {
    super(code);
    this.code = code;
  }
}

/** Lock and validate the batch fence before any ledger-owned mutation. */
export async function assertSyntheticBatchLeaseInTransaction(
  tx: TransactionSql,
  input: { batchId: string; leaseOwner: string; leaseFence: number },
) {
  const rows = await tx.unsafe<RawBatchWithLeaseClock[]>(
    "SELECT *, (lease_expires_at IS NOT NULL AND lease_expires_at > now()) AS lease_active FROM import_batches WHERE id=$1 AND owner_key='local' FOR UPDATE",
    [input.batchId],
  );
  const row = rows[0];
  const batch = row ? mapBatch(row) : undefined;
  if (
    !batch ||
    !["applying", "reconciling"].includes(batch.state) ||
    TERMINAL_BATCH_STATES.has(batch.state) ||
    batch.leaseOwner !== input.leaseOwner ||
    batch.leaseFence !== input.leaseFence ||
    !batch.leaseExpiresAt ||
    row.lease_active !== true
  )
    throw new SyntheticImportLeaseError(
      TERMINAL_BATCH_STATES.has(batch?.state ?? "")
        ? "batch-conflict"
        : "stale-fence",
    );
  return batch;
}

function leaseDuration(value: number) {
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_LEASE_MS ||
    value > MAX_LEASE_MS
  )
    throw new Error("Invalid bounded synthetic import lease duration.");
  return value;
}

function entryProvenance(
  plan: SyntheticImportPlan,
  entry: SyntheticImportEntry,
): postgres.JSONValue {
  return {
    sourceKind: plan.batch.sourceKind,
    fixtureRevision: plan.batch.fixtureRevision,
    sourcePath: entry.sourcePath,
    sourceKey: entry.sourceKey,
    occurrenceLocator: entry.occurrenceLocator ?? null,
    mapping: entry.mapping as postgres.JSONValue,
  };
}

/** Persist a deterministic plan; this does not create canonical workspace rows. */
export async function persistSyntheticPlanInTransaction(
  tx: TransactionSql,
  plan: SyntheticImportPlan,
  expectedCounts: Record<string, number>,
) {
  assertPlanAuthority(plan);
  assertSyntheticImportPlanEntries(plan.entries);
  assertSyntheticImportPlanIntegrity(plan, expectedCounts);
  const batchRows = await tx.unsafe<RawBatch[]>(
    "INSERT INTO import_batches (id, owner_key, schema_version, source_kind, fixture_revision, source_fingerprint, manifest_checksum, mapping_fingerprint, permission_snapshot, permission_snapshot_checksum, state, expected_counts) VALUES ($1,'local',$2,$3,$4,$5,$6,$7,$8::jsonb,$9,'pending',$10::jsonb) ON CONFLICT (owner_key, source_kind, source_fingerprint, manifest_checksum, mapping_fingerprint) DO NOTHING RETURNING *",
    [
      plan.batch.id,
      plan.batch.schemaVersion,
      plan.batch.sourceKind,
      plan.batch.fixtureRevision,
      plan.batch.sourceFingerprint,
      plan.batch.manifestChecksum,
      plan.batch.mappingFingerprint,
      tx.json(plan.batch.permissionSnapshot),
      permissionSnapshotChecksum(plan.batch.permissionSnapshot),
      tx.json(expectedCounts),
    ],
  );
  let batch = batchRows[0] ? mapBatch(batchRows[0]) : undefined;
  if (!batch) {
    const replay = await tx.unsafe<RawBatch[]>(
      "SELECT * FROM import_batches WHERE owner_key='local' AND source_kind=$1 AND source_fingerprint=$2 AND manifest_checksum=$3 AND mapping_fingerprint=$4 FOR UPDATE",
      [
        plan.batch.sourceKind,
        plan.batch.sourceFingerprint,
        plan.batch.manifestChecksum,
        plan.batch.mappingFingerprint,
      ],
    );
    batch = replay[0] ? mapBatch(replay[0]) : undefined;
  }
  if (
    !batch ||
    String(batch.id) !== plan.batch.id ||
    batch.permissionSnapshotChecksum !==
      permissionSnapshotChecksum(plan.batch.permissionSnapshot) ||
    stableJson(batch.permissionSnapshot) !==
      stableJson(plan.batch.permissionSnapshot)
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  for (const entry of plan.entries) {
    const rows = await tx.unsafe<RawEntry[]>(
      "INSERT INTO import_ledger_entries (id, batch_id, sequence, source_key, entry_kind, source_path, source_checksum, occurrence_locator, destination_kind, destination_id, planned_fingerprint, decision, status, candidate_destinations, provenance, reason_code, retry_class, blob_checksum_sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18) ON CONFLICT (batch_id, source_key) DO NOTHING RETURNING *",
      [
        entry.id,
        batch.id,
        entry.sequence,
        entry.sourceKey,
        entry.entryKind,
        entry.sourcePath,
        entry.sourceChecksum,
        entry.occurrenceLocator ?? null,
        entry.destinationKind ?? null,
        entry.destinationId,
        entry.plannedFingerprint,
        entry.decision,
        entry.decision === "unresolved" ? "unresolved" : "planned",
        tx.json(entry.candidateDestinations ?? []),
        tx.json(entryProvenance(plan, entry)),
        entry.reasonCode ?? null,
        entry.retryClass ?? null,
        entry.entryKind === "attachment" &&
        typeof entry.mapping.blobChecksum === "string"
          ? entry.mapping.blobChecksum
          : null,
      ],
    );
    if (!rows[0]) {
      const replay = await tx.unsafe<RawEntry[]>(
        "SELECT * FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 FOR UPDATE",
        [batch.id, entry.sourceKey],
      );
      const existing = replay[0] ? mapEntry(replay[0]) : undefined;
      if (
        !existing ||
        String(existing.id) !== entry.id ||
        existing.plannedFingerprint !== entry.plannedFingerprint ||
        existing.destinationId !== entry.destinationId
      )
        throw new SyntheticImportLeaseError("batch-conflict");
    }
  }
  return batch;
}

export async function claimSyntheticBatchLeaseInTransaction(
  tx: TransactionSql,
  input: { batchId: string; leaseOwner: string; leaseMs: number },
) {
  leaseDuration(input.leaseMs);
  if (!input.leaseOwner || input.leaseOwner.length > 200)
    throw new Error("Invalid synthetic import lease owner.");
  const rows = await tx.unsafe<RawBatchWithLeaseClock[]>(
    "SELECT *, (lease_expires_at IS NOT NULL AND lease_expires_at > now()) AS lease_active FROM import_batches WHERE id=$1 AND owner_key='local' FOR UPDATE",
    [input.batchId],
  );
  const row = rows[0];
  const batch = row ? mapBatch(row) : undefined;
  if (!batch) throw new SyntheticImportLeaseError("batch-conflict");
  if (TERMINAL_BATCH_STATES.has(batch.state))
    throw new SyntheticImportLeaseError("batch-conflict");
  if (
    batch.leaseOwner &&
    batch.leaseOwner !== input.leaseOwner &&
    row.lease_active === true
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const updated = await tx.unsafe<RawBatch[]>(
    "UPDATE import_batches SET state='applying', lease_owner=$1, lease_fence=lease_fence+1, lease_expires_at=now() + ($2::double precision * interval '1 millisecond'), updated_at=now() WHERE id=$3 AND owner_key='local' AND state IN ('pending','applying','reconciling') AND (lease_owner IS NULL OR lease_owner=$1 OR lease_expires_at <= now()) RETURNING *",
    [input.leaseOwner, input.leaseMs, input.batchId],
  );
  if (!updated[0]) throw new SyntheticImportLeaseError("batch-conflict");
  return mapBatch(updated[0]);
}

/** Guard every terminal/reconciliation transition under the batch fence. */
export async function transitionSyntheticBatchInTransaction(
  tx: TransactionSql,
  input: {
    batchId: string;
    fromState: string;
    toState: string;
    leaseOwner: string;
    leaseFence: number;
  },
) {
  if (!BATCH_TRANSITIONS[input.fromState]?.includes(input.toState))
    throw new SyntheticImportLeaseError("batch-conflict");
  const rows = await tx.unsafe<RawBatch[]>(
    "UPDATE import_batches SET state=$1, lease_owner=CASE WHEN $1 IN ('rolled_back','blocked') THEN NULL ELSE lease_owner END, lease_expires_at=CASE WHEN $1 IN ('rolled_back','blocked') THEN NULL ELSE lease_expires_at END, reconciled_at=CASE WHEN $1='reconciling' THEN now() ELSE reconciled_at END, rolled_back_at=CASE WHEN $1='rolled_back' THEN now() ELSE rolled_back_at END, updated_at=now() WHERE id=$2 AND owner_key='local' AND state=$3 AND lease_owner=$4 AND lease_fence=$5 AND lease_expires_at > clock_timestamp() RETURNING *",
    [
      input.toState,
      input.batchId,
      input.fromState,
      input.leaseOwner,
      input.leaseFence,
    ],
  );
  if (!rows[0]) throw new SyntheticImportLeaseError("stale-fence");
  return mapBatch(rows[0]);
}

export async function renewSyntheticBatchLeaseInTransaction(
  tx: TransactionSql,
  input: {
    batchId: string;
    leaseOwner: string;
    leaseFence: number;
    leaseMs: number;
  },
) {
  leaseDuration(input.leaseMs);
  await assertSyntheticBatchLeaseInTransaction(tx, input);
  const updated = await tx.unsafe<RawBatch[]>(
    "UPDATE import_batches SET lease_expires_at=now() + ($1::double precision * interval '1 millisecond'), updated_at=now() WHERE id=$2 AND owner_key='local' AND lease_owner=$3 AND lease_fence=$4 AND lease_expires_at > now() RETURNING *",
    [input.leaseMs, input.batchId, input.leaseOwner, input.leaseFence],
  );
  if (!updated[0]) throw new SyntheticImportLeaseError("stale-fence");
  return mapBatch(updated[0]);
}

export async function acquireSyntheticBlobLeaseInTransaction(
  tx: TransactionSql,
  input: {
    batchId: string;
    checksumSha256: string;
    sourceChecksum: string;
    sourceKey: string;
    byteSize: number;
    leaseOwner: string;
    leaseFence: number;
    leaseMs: number;
  },
) {
  leaseDuration(input.leaseMs);
  await assertSyntheticBatchLeaseInTransaction(tx, input);
  const rows = await tx.unsafe<(RawLease & { lease_active: boolean })[]>(
    "SELECT *, (expires_at > now()) AS lease_active FROM import_blob_leases WHERE owner_key='local' AND batch_id=$1 AND checksum_sha256=$2 FOR UPDATE",
    [input.batchId, input.checksumSha256],
  );
  if (rows[0]) {
    const current = mapLease(rows[0]);
    if (!new Set(["pending", "published"]).has(current.state))
      throw new SyntheticImportLeaseError("batch-conflict");
    if (
      current.leaseOwner !== input.leaseOwner ||
      current.leaseFence !== input.leaseFence ||
      rows[0].lease_active !== true
    )
      throw new SyntheticImportLeaseError("stale-fence");
    return current;
  }
  const inserted = await tx.unsafe<RawLease[]>(
    "INSERT INTO import_blob_leases (owner_key, batch_id, checksum_sha256, lease_owner, lease_fence, state, expires_at, renewed_at, byte_size, source_checksum, source_key) VALUES ('local',$1,$2,$3,$4,'pending',now() + ($5::double precision * interval '1 millisecond'),now(),$6,$7,$8) RETURNING *",
    [
      input.batchId,
      input.checksumSha256,
      input.leaseOwner,
      input.leaseFence,
      input.leaseMs,
      input.byteSize,
      input.sourceChecksum,
      input.sourceKey,
    ],
  );
  return mapLease(inserted[0]);
}

export async function recordSyntheticOperationReceiptInTransaction(
  tx: TransactionSql,
  input: {
    id: string;
    batchId: string;
    sequence: number;
    entryId: string;
    operation: "apply" | "rollback";
    requestId: string;
    leaseOwner: string;
    leaseFence: number;
    result: string;
    receiptChecksum: string;
    beforeFingerprint?: string | null;
    afterFingerprint?: string | null;
    reasonCode?: string | null;
    evidence: Record<string, unknown>;
  },
) {
  await assertSyntheticBatchLeaseInTransaction(tx, input);
  if (input.operation !== "apply")
    throw new SyntheticImportLeaseError("batch-conflict");
  const proofInput = {
    batchId: input.batchId,
    sequence: input.sequence,
    entryId: input.entryId,
    requestId: input.requestId,
    result: input.result,
    beforeFingerprint: input.beforeFingerprint ?? null,
    afterFingerprint: input.afterFingerprint ?? null,
    reasonCode: input.reasonCode ?? null,
  };
  if (
    input.receiptChecksum !==
    receiptChecksum({
      batchId: input.batchId,
      operation: "apply",
      sequence: input.sequence,
      entryId: input.entryId,
      result: input.result,
      beforeFingerprint: input.beforeFingerprint ?? null,
      afterFingerprint: input.afterFingerprint ?? null,
      reasonCode: input.reasonCode ?? null,
    })
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  assertApplyReceiptEvidence(input.evidence, proofInput);
  const entryRows = await tx.unsafe<RawEntry[]>(
    "SELECT * FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR SHARE",
    [input.batchId, input.entryId, input.sequence],
  );
  if (!entryRows[0]) throw new SyntheticImportLeaseError("batch-conflict");
  const rows = await tx.unsafe<RawReceipt[]>(
    "INSERT INTO import_operation_receipts (id, batch_id, sequence, entry_id, operation, request_id, before_fingerprint, after_fingerprint, result, reason_code, receipt_checksum) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (batch_id, operation, entry_id) DO NOTHING RETURNING *",
    [
      input.id,
      input.batchId,
      input.sequence,
      input.entryId,
      input.operation,
      input.requestId,
      input.beforeFingerprint ?? null,
      input.afterFingerprint ?? null,
      input.result,
      input.reasonCode ?? null,
      input.receiptChecksum,
    ],
  );
  if (rows[0]) {
    await tx.unsafe(
      "INSERT INTO import_apply_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_apply_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
      [
        input.batchId,
        input.sequence,
        input.entryId,
        input.requestId,
        input.leaseFence,
        input.receiptChecksum,
        tx.json(input.evidence as postgres.JSONValue),
      ],
    );
    return mapReceipt(rows[0]);
  }
  const replay = await tx.unsafe<RawReceiptWithApplyProof[]>(
    `SELECT r.*,
            p.batch_id AS proof_batch_id,
            p.sequence AS proof_sequence,
            p.entry_id AS proof_entry_id,
            p.request_id AS proof_request_id,
            p.lease_fence AS proof_lease_fence,
            p.canonical_apply_hash AS proof_canonical_apply_hash,
            p.evidence AS proof_evidence,
            p.created_at AS proof_created_at
       FROM import_operation_receipts r
       LEFT JOIN import_apply_receipt_proofs p
         ON p.batch_id = r.batch_id
        AND p.sequence = r.sequence
        AND p.entry_id = r.entry_id
      WHERE r.batch_id=$1 AND r.operation=$2 AND r.entry_id=$3
      FOR UPDATE OF r`,
    [input.batchId, input.operation, input.entryId],
  );
  const existing = replay[0] ? mapReceipt(replay[0]) : undefined;
  if (
    !existing ||
    existing.receiptChecksum !== input.receiptChecksum ||
    existing.requestId !== input.requestId
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const replayProof = replay[0]?.proof_batch_id
    ? mapApplyReceiptProof({
        batch_id: replay[0].proof_batch_id,
        sequence: replay[0].proof_sequence!,
        entry_id: replay[0].proof_entry_id!,
        request_id: replay[0].proof_request_id!,
        lease_fence: replay[0].proof_lease_fence!,
        canonical_apply_hash: replay[0].proof_canonical_apply_hash!,
        evidence: replay[0].proof_evidence!,
        created_at: replay[0].proof_created_at!,
      })
    : null;
  if (
    !replayProof ||
    replayProof.requestId !== existing.requestId ||
    replayProof.canonicalApplyHash !== existing.receiptChecksum ||
    stableJson(replayProof.evidence) !== stableJson(input.evidence)
  )
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  return existing;
}

export async function quarantineSyntheticBlobLeaseInTransaction(
  tx: TransactionSql,
  input: {
    batchId: string;
    checksumSha256: string;
    leaseOwner: string;
    leaseFence: number;
  },
) {
  await assertSyntheticBatchLeaseInTransaction(tx, input);
  const rows = await tx.unsafe<RawLease[]>(
    "UPDATE import_blob_leases SET state='quarantined', updated_at=now() WHERE owner_key='local' AND batch_id=$1 AND checksum_sha256=$2 AND lease_owner=$3 AND lease_fence=$4 AND state IN ('pending','published') RETURNING *",
    [input.batchId, input.checksumSha256, input.leaseOwner, input.leaseFence],
  );
  if (!rows[0]) throw new SyntheticImportLeaseError("stale-fence");
  return mapLease(rows[0]);
}

/** Lock the full import-owned surface in the shared ascending order. */
export async function lockSyntheticBatchSurfaceInTransaction(
  tx: TransactionSql,
  batchId: string,
) {
  const batches = await tx.unsafe<RawBatch[]>(
    "SELECT * FROM import_batches WHERE id=$1 AND owner_key='local' FOR UPDATE",
    [batchId],
  );
  if (!batches[0]) throw new SyntheticImportLeaseError("batch-conflict");
  const entries = await tx.unsafe<RawEntry[]>(
    "SELECT * FROM import_ledger_entries WHERE batch_id=$1 ORDER BY sequence, id FOR UPDATE",
    [batchId],
  );
  const leases = await tx.unsafe<RawLease[]>(
    "SELECT * FROM import_blob_leases WHERE batch_id=$1 ORDER BY checksum_sha256 FOR UPDATE",
    [batchId],
  );
  return {
    batch: mapBatch(batches[0]),
    entries: entries.map(mapEntry),
    leases: leases.map(mapLease),
  };
}

/** Recompute complete plan counts so mixed domain writers cannot overwrite each other. */
export async function refreshSyntheticActualCountsInTransaction(
  tx: TransactionSql,
  batchId: string,
) {
  const rows = await tx.unsafe<{ entry_kind: string; count: string }[]>(
    "SELECT entry_kind, count(*)::text AS count FROM import_ledger_entries WHERE batch_id=$1 AND status IN ('committed','unchanged','unresolved') GROUP BY entry_kind",
    [batchId],
  );
  const keys: Record<string, string> = {
    project: "projects",
    quest: "quests",
    note: "notes",
    attachment: "attachments",
    link: "links",
  };
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const key = keys[row.entry_kind];
    if (!key) throw new SyntheticImportLeaseError("batch-conflict");
    counts[key] = Number(row.count);
  }
  await tx.unsafe(
    "UPDATE import_batches SET actual_counts=$1::jsonb, updated_at=now() WHERE id=$2 AND owner_key='local'",
    [tx.json(counts as postgres.JSONValue), batchId],
  );
}
