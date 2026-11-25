import { createHash } from "node:crypto";
import type postgres from "postgres";
import {
  AssetStorageError,
  checksumForBytes,
  detectMediaType,
  publishStagedAsset,
  stageAssetBytes,
  stagingNameForChecksum,
} from "../asset-storage";
import {
  acquireSyntheticBlobLeaseInTransaction,
  assertSyntheticBatchLeaseInTransaction,
  buildSyntheticAbsentApplySnapshot,
  buildSyntheticApplyReceiptEvidence,
  buildSyntheticPresentApplySnapshot,
  readSyntheticApplyReceiptWithProofInTransaction,
  recordSyntheticOperationReceiptInTransaction,
  refreshSyntheticActualCountsInTransaction,
  SyntheticImportLeaseError,
} from "./m26-import";
import {
  canonicalSyntheticAttachmentSourceKey,
  markAssetBlobPublished,
  stageAssetBlob,
  type CreateAttachmentInput,
} from "./attachments";
import { getDb } from "./client";
import type { TransactionSql } from "./note-relations";

async function createContentItemAttachmentInTransaction(
  tx: TransactionSql,
  input: CreateAttachmentInput & {
    attachmentId: string;
    ledgerSourceKey: string;
    batchId: string;
    leaseOwner: string;
    leaseFence: number;
  },
) {
  if (
    !Number.isSafeInteger(input.byteSize) ||
    input.byteSize < 0 ||
    !input.attachmentId
  )
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Invalid attachment metadata.",
    );
  const ledger = await tx.unsafe<Record<string, unknown>[]>(
    "SELECT destination_id, source_key, entry_kind, blob_checksum_sha256, provenance FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 FOR SHARE",
    [input.batchId, input.ledgerSourceKey],
  );
  if (
    !ledger[0] ||
    ledger[0].destination_id !== input.attachmentId ||
    ledger[0].entry_kind !== "attachment"
  )
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Attachment does not match the authoritative ledger.",
    );
  const existing = await tx.unsafe<Record<string, unknown>[]>(
    "SELECT * FROM content_item_attachments WHERE owner_key='local' AND content_item_id=$1 AND source_key=$2 FOR UPDATE",
    [input.itemId, input.sourceKey],
  );
  if (existing[0]) {
    if (
      existing[0].id !== input.attachmentId ||
      existing[0].checksum_sha256 !== input.checksumSha256 ||
      Number(existing[0].byte_size) !== input.byteSize
    )
      throw new AssetStorageError(
        "asset-checksum-mismatch",
        "Existing attachment has a different identity or reviewed bytes.",
      );
    return mapAttachmentRow(existing[0]);
  }
  const rows = await tx.unsafe<Record<string, unknown>[]>(
    `INSERT INTO content_item_attachments
      (id, owner_key, content_item_id, source_key, original_reference,
       source_media_type, detected_media_type, checksum_sha256, byte_size, position,
       caption, version, created_at, updated_at)
     VALUES ($1,'local',$2,$3,$4,$5,$6,$7,$8,$9,$10,1,now(),now())
     ON CONFLICT (id) DO NOTHING RETURNING *`,
    [
      input.attachmentId,
      input.itemId,
      input.sourceKey,
      input.originalReference,
      input.sourceMediaType ?? null,
      input.detectedMediaType,
      input.checksumSha256,
      input.byteSize,
      input.position,
      input.caption ?? null,
    ],
  );
  if (rows[0]) return mapAttachmentRow(rows[0]);
  const replay = await tx.unsafe<Record<string, unknown>[]>(
    "SELECT * FROM content_item_attachments WHERE owner_key='local' AND id=$1 FOR UPDATE",
    [input.attachmentId],
  );
  if (!replay[0])
    throw new AssetStorageError(
      "asset-missing",
      "Attachment metadata was not created.",
    );
  return mapAttachmentRow(replay[0]);
}

function mapAttachmentRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    sourceMediaType:
      row.source_media_type == null ? null : String(row.source_media_type),
    contentItemId: String(row.content_item_id),
    sourceKey: String(row.source_key),
    originalReference: String(row.original_reference),
    checksumSha256: String(row.checksum_sha256),
    byteSize: Number(row.byte_size),
    position: Number(row.position),
    detectedMediaType: String(row.detected_media_type),
    caption: row.caption == null ? null : String(row.caption),
  };
}
import {
  assertSyntheticImportPlanEntries,
  assertSyntheticImportPlanIntegrity,
  M26_PERMISSION_VERSION,
  permissionSnapshotChecksum,
  receiptChecksum,
  stableJson,
  type SyntheticImportEntry,
  type SyntheticImportPlan,
} from "../m26-synthetic-import";

type AttachmentApplyInput = {
  plan: SyntheticImportPlan;
  attachmentEntry: SyntheticImportEntry;
  itemId: string;
  batchId: string;
  leaseOwner: string;
  leaseFence: number;
  ownerKey?: string;
};

type SyntheticAttachmentSpec = CreateAttachmentInput & {
  attachmentId: string;
  ledgerSourceKey: string;
};

type ReceiptLike = {
  id: string;
  requestId: string;
  beforeFingerprint: string | null;
  afterFingerprint: string | null;
  result: string;
  reasonCode: string | null;
  receiptChecksum: string;
};

type PersistedAttachmentEntry = {
  id: string;
  sequence: number;
  source_key: string;
  entry_kind: string;
  source_path: string;
  source_checksum: string;
  occurrence_locator: string | null;
  destination_kind: string | null;
  destination_id: string | null;
  planned_fingerprint: string;
  decision: string;
  candidate_destinations: unknown[];
  provenance: Record<string, unknown>;
  reason_code: string | null;
  retry_class: string | null;
  blob_checksum_sha256: string | null;
};

function operationReceiptId(entryId: string) {
  const hex = createHash("sha256")
    .update(`m26:attachment-apply:${entryId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function entryShape(entry: SyntheticImportEntry) {
  return {
    id: entry.id,
    sequence: entry.sequence,
    sourceKey: entry.sourceKey,
    entryKind: entry.entryKind,
    sourcePath: entry.sourcePath,
    sourceChecksum: entry.sourceChecksum,
    occurrenceLocator: entry.occurrenceLocator ?? null,
    destinationKind: entry.destinationKind ?? null,
    destinationId: entry.destinationId,
    plannedFingerprint: entry.plannedFingerprint,
    decision: entry.decision,
    candidateDestinations: [...(entry.candidateDestinations ?? [])],
    mapping: entry.mapping,
    reasonCode: entry.reasonCode ?? null,
    retryClass: entry.retryClass ?? null,
  };
}

function persistedEntryShape(row: PersistedAttachmentEntry) {
  return {
    id: row.id,
    sequence: row.sequence,
    sourceKey: row.source_key,
    entryKind: row.entry_kind,
    sourcePath: row.source_path,
    sourceChecksum: row.source_checksum,
    occurrenceLocator: row.occurrence_locator,
    destinationKind: row.destination_kind,
    destinationId: row.destination_id,
    plannedFingerprint: row.planned_fingerprint,
    decision: row.decision,
    candidateDestinations: row.candidate_destinations ?? [],
    mapping: row.provenance?.mapping,
    reasonCode: row.reason_code,
    retryClass: row.retry_class,
  };
}

function requireMappingString(entry: SyntheticImportEntry, key: string) {
  const value = entry.mapping[key];
  if (typeof value !== "string" || !value.trim())
    throw new SyntheticImportLeaseError("batch-conflict");
  return value;
}

function requireMappingNumber(entry: SyntheticImportEntry, key: string) {
  const value = entry.mapping[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new SyntheticImportLeaseError("batch-conflict");
  return value;
}

function authoritativeSpec(entry: SyntheticImportEntry, itemId: string) {
  if (
    entry.entryKind !== "attachment" ||
    entry.decision !== "create" ||
    entry.destinationKind !== "content-item-attachment" ||
    !entry.destinationId
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const blobPath = requireMappingString(entry, "blobPath");
  const checksumSha256 = requireMappingString(entry, "blobChecksum");
  const byteSize = requireMappingNumber(entry, "byteSize");
  if (
    blobPath !== "attachments/tiny.png" ||
    entry.sourcePath !== "notes/Embed Note.md" ||
    entry.occurrenceLocator !== "line:5:39" ||
    entry.mapping.ownerSourceKey !== "vault:notes/Embed Note.md"
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  return {
    itemId,
    attachmentId: entry.destinationId,
    ledgerSourceKey: entry.sourceKey,
    sourceKey: canonicalSyntheticAttachmentSourceKey(entry.destinationId),
    originalReference: blobPath,
    detectedMediaType: "image/png",
    checksumSha256,
    byteSize,
    position: 0,
    caption: null,
  } satisfies SyntheticAttachmentSpec;
}

function assertBytesMatch(spec: SyntheticAttachmentSpec, bytes: Uint8Array) {
  if (
    checksumForBytes(bytes) !== spec.checksumSha256 ||
    bytes.byteLength !== spec.byteSize ||
    detectMediaType(bytes) !== spec.detectedMediaType
  )
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Synthetic attachment bytes do not match the authoritative fixture.",
    );
}

async function existingReceipt(
  tx: TransactionSql,
  batchId: string,
  entryId: string,
  sequence: number,
) {
  const result = await readSyntheticApplyReceiptWithProofInTransaction(tx, {
    batchId,
    entryId,
    sequence,
  });
  if (result && !result.proof)
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  return (result?.receipt as ReceiptLike | undefined) ?? null;
}

async function assertAttachmentAuthority(
  tx: TransactionSql,
  input: AttachmentApplyInput,
) {
  const batch = await assertSyntheticBatchLeaseInTransaction(tx, input);
  if (input.batchId !== input.plan.batch.id)
    throw new SyntheticImportLeaseError("batch-conflict");
  try {
    assertSyntheticImportPlanEntries(input.plan.entries);
    assertSyntheticImportPlanIntegrity(input.plan, batch.expectedCounts);
  } catch {
    throw new SyntheticImportLeaseError("batch-conflict");
  }
  if (
    input.plan.batch.schemaVersion !== batch.schemaVersion ||
    input.plan.batch.sourceKind !== batch.sourceKind ||
    input.plan.batch.fixtureRevision !== batch.fixtureRevision ||
    input.plan.batch.sourceFingerprint !== batch.sourceFingerprint ||
    input.plan.batch.manifestChecksum !== batch.manifestChecksum ||
    input.plan.batch.mappingFingerprint !== batch.mappingFingerprint ||
    input.plan.batch.permissionVersion !== M26_PERMISSION_VERSION ||
    permissionSnapshotChecksum(input.plan.batch.permissionSnapshot) !==
      batch.permissionSnapshotChecksum ||
    stableJson(input.plan.batch.permissionSnapshot) !==
      stableJson(batch.permissionSnapshot)
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const planned = input.plan.entries.find(
    (entry) =>
      entry.id === input.attachmentEntry.id &&
      entry.sequence === input.attachmentEntry.sequence,
  );
  if (
    !planned ||
    stableJson(entryShape(planned)) !==
      stableJson(entryShape(input.attachmentEntry))
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const rows = await tx.unsafe<PersistedAttachmentEntry[]>(
    "SELECT id, sequence, source_key, entry_kind, source_path, source_checksum, occurrence_locator, destination_kind, destination_id, planned_fingerprint, decision, candidate_destinations, provenance, reason_code, retry_class, blob_checksum_sha256 FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 FOR SHARE",
    [input.batchId, input.attachmentEntry.sourceKey],
  );
  const row = rows[0];
  if (
    !row ||
    stableJson(entryShape(input.attachmentEntry)) !==
      stableJson(persistedEntryShape(row)) ||
    row.blob_checksum_sha256 !== input.attachmentEntry.mapping.blobChecksum
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  return batch;
}

/** Publish only the factory-pinned PNG bytes; retries reuse verified M24 bytes. */
export async function publishSyntheticAttachmentBytes(input: {
  entry: SyntheticImportEntry;
  itemId: string;
  bytes: Uint8Array;
  ownerKey?: string;
}) {
  if ((input.ownerKey ?? "local") !== "local")
    throw new SyntheticImportLeaseError("batch-conflict");
  const spec = authoritativeSpec(input.entry, input.itemId);
  assertBytesMatch(spec, input.bytes);
  const stagingName = stagingNameForChecksum(spec.checksumSha256);
  const ledger = await stageAssetBlob({
    checksumSha256: spec.checksumSha256,
    byteSize: spec.byteSize,
    stagingName,
  });
  const publication = await stageAssetBytes(
    input.bytes,
    spec.checksumSha256,
    ledger.stagingName ?? stagingName,
  );
  const published = await publishStagedAsset(publication);
  await markAssetBlobPublished(spec.checksumSha256);
  return published;
}

async function markBlobLeasePublished(
  tx: TransactionSql,
  input: AttachmentApplyInput,
  spec: SyntheticAttachmentSpec,
) {
  const rows = await tx.unsafe<
    {
      state: string;
      lease_owner: string;
      lease_fence: number | string | bigint;
      expires_at: Date;
      byte_size: number | string | bigint;
      lease_active: boolean;
    }[]
  >(
    "SELECT state, lease_owner, lease_fence, expires_at, byte_size, (expires_at > now()) AS lease_active FROM import_blob_leases WHERE owner_key='local' AND batch_id=$1 AND checksum_sha256=$2 FOR UPDATE",
    [input.batchId, spec.checksumSha256],
  );
  const lease = rows[0];
  if (
    !lease ||
    lease.lease_owner !== input.leaseOwner ||
    Number(lease.lease_fence) !== input.leaseFence ||
    Number(lease.byte_size) !== spec.byteSize ||
    !["pending", "published"].includes(lease.state) ||
    lease.lease_active !== true
  )
    throw new SyntheticImportLeaseError("stale-fence");
  const published = await tx.unsafe(
    "UPDATE import_blob_leases SET state='published', renewed_at=now(), updated_at=now() WHERE owner_key='local' AND batch_id=$1 AND checksum_sha256=$2 AND lease_owner=$3 AND lease_fence=$4 AND state IN ('pending','published') AND expires_at > now() RETURNING checksum_sha256",
    [input.batchId, spec.checksumSha256, input.leaseOwner, input.leaseFence],
  );
  if (!published[0]) throw new SyntheticImportLeaseError("stale-fence");
}

async function updateEntry(
  tx: TransactionSql,
  input: {
    batchId: string;
    entry: SyntheticImportEntry;
    status: "committed" | "unchanged";
    beforeSnapshot: Record<string, unknown>;
    afterSnapshot: Record<string, unknown>;
    receiptChecksum: string;
    preserveAfterSnapshot: boolean;
  },
) {
  const rows = await tx.unsafe(
    "UPDATE import_ledger_entries SET status=$1, before_snapshot=CASE WHEN $6 THEN before_snapshot ELSE $2::jsonb END, after_snapshot=CASE WHEN $6 THEN after_snapshot ELSE $3::jsonb END, operation_receipt_checksum=$4, updated_at=now() WHERE batch_id=$5 AND id=$7 AND sequence=$8 RETURNING id",
    [
      input.status,
      tx.json(input.beforeSnapshot as postgres.JSONValue),
      tx.json(input.afterSnapshot as postgres.JSONValue),
      input.receiptChecksum,
      input.batchId,
      input.preserveAfterSnapshot,
      input.entry.id,
      input.entry.sequence,
    ],
  );
  if (!rows[0]) throw new SyntheticImportLeaseError("batch-conflict");
}

async function updateActualCounts(tx: TransactionSql, batchId: string) {
  await refreshSyntheticActualCountsInTransaction(tx, batchId);
}

/** Register a previously published synthetic PNG in one fenced transaction. */
export async function applySyntheticAttachmentInTransaction(
  tx: TransactionSql,
  input: AttachmentApplyInput,
) {
  if ((input.ownerKey ?? "local") !== "local")
    throw new SyntheticImportLeaseError("batch-conflict");
  await assertAttachmentAuthority(tx, input);
  const spec = authoritativeSpec(input.attachmentEntry, input.itemId);
  await markBlobLeasePublished(tx, input, spec);
  const previous = await existingReceipt(
    tx,
    input.batchId,
    input.attachmentEntry.id,
    input.attachmentEntry.sequence,
  );
  const existingRows = await tx.unsafe<
    {
      id: string;
      content_item_id: string;
      source_key: string;
      checksum_sha256: string;
      byte_size: number;
      position: number;
      detected_media_type: string;
    }[]
  >(
    "SELECT id, content_item_id, source_key, checksum_sha256, byte_size, position, detected_media_type FROM content_item_attachments WHERE owner_key='local' AND content_item_id=$1 AND source_key=$2 FOR SHARE",
    [spec.itemId, spec.sourceKey],
  );
  const attachment = await createContentItemAttachmentInTransaction(tx, {
    ...spec,
    batchId: input.batchId,
    leaseOwner: input.leaseOwner,
    leaseFence: input.leaseFence,
  });
  const result = previous?.result ?? (existingRows[0] ? "reused" : "created");
  const afterDomainSnapshot = {
    id: attachment.id,
    itemId: attachment.contentItemId,
    sourceKey: attachment.sourceKey,
    checksumSha256: attachment.checksumSha256,
    byteSize: attachment.byteSize,
    position: attachment.position,
    detectedMediaType: attachment.detectedMediaType,
  };
  const afterSnapshot = buildSyntheticPresentApplySnapshot(
    afterDomainSnapshot,
    {
      identity: String(attachment.id),
      owner: "local",
      destination: String(attachment.id),
      creationProof: input.attachmentEntry.requestId,
      version: 1,
      asset: {
        byteChecksum: attachment.checksumSha256,
        byteLength: attachment.byteSize,
        mediaType: attachment.detectedMediaType,
        sourceKey: attachment.sourceKey,
      },
    },
  );
  const beforeSnapshot = existingRows[0]
    ? buildSyntheticPresentApplySnapshot(
        {
          id: existingRows[0].id,
          itemId: existingRows[0].content_item_id,
          sourceKey: existingRows[0].source_key,
          checksumSha256: existingRows[0].checksum_sha256,
          byteSize: existingRows[0].byte_size,
          position: existingRows[0].position,
          detectedMediaType: existingRows[0].detected_media_type,
        },
        {
          identity: String(existingRows[0].id),
          owner: "local",
          destination: String(existingRows[0].id),
          creationProof: input.attachmentEntry.requestId,
          version: 1,
          asset: {
            byteChecksum: existingRows[0].checksum_sha256,
            byteLength: existingRows[0].byte_size,
            mediaType: existingRows[0].detected_media_type,
            sourceKey: existingRows[0].source_key,
          },
        },
      )
    : buildSyntheticAbsentApplySnapshot({ reason: "not-created" });
  const beforeFingerprint = createHash("sha256")
    .update(stableJson(beforeSnapshot), "utf8")
    .digest("hex");
  let receipt = previous;
  if (!receipt) {
    const afterFingerprint = createHash("sha256")
      .update(stableJson(afterSnapshot), "utf8")
      .digest("hex");
    receipt = await recordSyntheticOperationReceiptInTransaction(tx, {
      id: operationReceiptId(input.attachmentEntry.id),
      batchId: input.batchId,
      sequence: input.attachmentEntry.sequence,
      entryId: input.attachmentEntry.id,
      operation: "apply",
      requestId: input.attachmentEntry.requestId,
      result,
      beforeFingerprint,
      receiptChecksum: receiptChecksum({
        batchId: input.batchId,
        operation: "apply",
        sequence: input.attachmentEntry.sequence,
        entryId: input.attachmentEntry.id,
        result,
        beforeFingerprint,
        afterFingerprint,
        reasonCode: null,
      }),
      afterFingerprint,
      evidence: buildSyntheticApplyReceiptEvidence({
        batchId: input.batchId,
        sequence: input.attachmentEntry.sequence,
        entryId: input.attachmentEntry.id,
        requestId: input.attachmentEntry.requestId,
        result,
        beforeFingerprint,
        afterFingerprint,
        reasonCode: null,
      }),
      leaseOwner: input.leaseOwner,
      leaseFence: input.leaseFence,
    });
  } else if (receipt.requestId !== input.attachmentEntry.requestId) {
    throw new SyntheticImportLeaseError("batch-conflict");
  }
  const priorRows = previous
    ? await tx.unsafe<
        { status: string; after_snapshot: Record<string, unknown> | null }[]
      >(
        "SELECT status, after_snapshot FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR SHARE",
        [
          input.batchId,
          input.attachmentEntry.id,
          input.attachmentEntry.sequence,
        ],
      )
    : [];
  const prior = priorRows[0];
  await updateEntry(tx, {
    batchId: input.batchId,
    entry: input.attachmentEntry,
    status:
      (prior?.status as "committed" | "unchanged") ??
      (result === "created" ? "committed" : "unchanged"),
    beforeSnapshot,
    afterSnapshot: prior?.after_snapshot ?? afterSnapshot,
    receiptChecksum: receipt.receiptChecksum,
    preserveAfterSnapshot: Boolean(previous),
  });
  await updateActualCounts(tx, input.batchId);
  return { attachment, result };
}

/** Acquire the fenced blob lease, publish bytes, and leave metadata to the caller's transaction. */
export async function publishSyntheticAttachment(
  input: AttachmentApplyInput & { bytes: Uint8Array },
) {
  if ((input.ownerKey ?? "local") !== "local")
    throw new SyntheticImportLeaseError("batch-conflict");
  const spec = authoritativeSpec(input.attachmentEntry, input.itemId);
  assertBytesMatch(spec, input.bytes);
  const { sql } = getDb();
  await sql.begin((tx) =>
    acquireSyntheticBlobLeaseInTransaction(tx, {
      batchId: input.batchId,
      checksumSha256: spec.checksumSha256,
      sourceChecksum: input.attachmentEntry.sourceChecksum,
      sourceKey: input.attachmentEntry.sourceKey,
      byteSize: spec.byteSize,
      leaseOwner: input.leaseOwner,
      leaseFence: input.leaseFence,
      leaseMs: 60_000,
    }),
  );
  return publishSyntheticAttachmentBytes({
    entry: input.attachmentEntry,
    itemId: input.itemId,
    bytes: input.bytes,
    ownerKey: input.ownerKey,
  });
}
