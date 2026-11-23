import { createHash } from "node:crypto";
import { and, asc, eq, lt, sql } from "drizzle-orm";
import {
  AssetStorageError,
  MAX_ASSET_MAX_BYTES,
  checksumForBytes,
  detectMediaType,
  normalizeOriginalReference,
  publishStagedAsset,
  readPublishedAsset,
  stageAssetBytes,
  stagingNameForChecksum,
  validateSourceKey,
} from "../asset-storage";
import { getDb } from "./client";
import { reservedGalleryPositions } from "./gallery-occurrences";
import {
  contentAssetBlobs,
  contentItemAttachments,
  contentItems,
  type ContentAssetBlob,
  type ContentItemAttachment,
} from "./schema";
import type { TransactionSql } from "./note-relations";
import { assertSyntheticBatchLeaseInTransaction } from "./m26-import";

export const CANONICAL_ASSET_OWNER = "local";
const SYNTHETIC_ATTACHMENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_GALLERY_POSITION = 2_147_483_647;
export const MAX_ATTACHMENT_VERSION = 2_147_483_647;

function safeDatabaseInteger(value: unknown, label: string) {
  let parsed: number;
  if (typeof value === "bigint") {
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error(`Invalid ${label} from the database.`);
    parsed = Number(value);
  } else if (typeof value === "string") {
    if (!/^\d+$/.test(value))
      throw new Error(`Invalid ${label} from the database.`);
    parsed = Number(value);
  } else if (typeof value === "number") {
    parsed = value;
  } else {
    throw new Error(`Invalid ${label} from the database.`);
  }
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error(`Invalid ${label} from the database.`);
  return parsed;
}

export type CreateAttachmentInput = {
  itemId: string;
  sourceKey: string;
  originalReference: string;
  sourceMediaType?: string | null;
  detectedMediaType: string;
  checksumSha256: string;
  byteSize: number;
  position: number;
  caption?: string | null;
};

/** Derive the stable opaque M24 source key for an M26 attachment destination. */
export function canonicalSyntheticAttachmentSourceKey(attachmentId: string) {
  if (!SYNTHETIC_ATTACHMENT_ID.test(attachmentId))
    throw new AssetStorageError(
      "asset-source-invalid",
      "Synthetic attachment ID must be a UUID.",
    );
  return `m26:attachment:${attachmentId.toLowerCase()}`;
}

export type GalleryExpectedRow = {
  id: string;
  version: number;
  sourceKey: string;
  position: number;
};

export type GalleryNextOrder = {
  id: string;
  position: number;
};

export type ReorderGalleryResult = {
  attachments: ContentItemAttachment[];
  fingerprint: string;
  conflict: boolean;
};

/** Hash only the ordered, mutable gallery identity used by M26 snapshots. */
export function galleryFingerprint(
  rows: readonly Pick<
    ContentItemAttachment,
    "id" | "sourceKey" | "version" | "position"
  >[],
) {
  const tuples = rows.map((row) => [
    row.id,
    row.sourceKey,
    row.version,
    row.position,
  ]);
  return createHash("sha256")
    .update(JSON.stringify(tuples), "utf8")
    .digest("hex");
}

function validateInput(input: CreateAttachmentInput) {
  validateSourceKey(input.sourceKey);
  const originalReference = normalizeOriginalReference(input.originalReference);
  if (!/^[a-f0-9]{64}$/.test(input.checksumSha256))
    throw new Error("Invalid asset checksum.");
  if (
    !Number.isSafeInteger(input.byteSize) ||
    input.byteSize < 0 ||
    input.byteSize > MAX_ASSET_MAX_BYTES
  )
    throw new Error("Invalid asset byte size.");
  if (
    !Number.isSafeInteger(input.position) ||
    input.position < 0 ||
    input.position > MAX_GALLERY_POSITION
  )
    throw new Error("Invalid asset position.");
  if (!input.detectedMediaType || input.detectedMediaType.includes("\0"))
    throw new Error("Invalid detected media type.");
  if (input.sourceMediaType?.includes("\0"))
    throw new Error("Invalid source media type.");
  if (input.caption?.includes("\0"))
    throw new Error("Invalid attachment caption.");
  return { ...input, originalReference };
}

function attachmentMatchesInput(
  row: ContentItemAttachment,
  input: ReturnType<typeof validateInput>,
) {
  return (
    row.originalReference === input.originalReference &&
    row.sourceMediaType === (input.sourceMediaType ?? null) &&
    row.detectedMediaType === input.detectedMediaType &&
    row.checksumSha256 === input.checksumSha256 &&
    row.byteSize === input.byteSize &&
    row.position === input.position &&
    row.caption === (input.caption ?? null)
  );
}

function validateOwner(ownerKey = CANONICAL_ASSET_OWNER) {
  if (ownerKey !== CANONICAL_ASSET_OWNER)
    throw new Error("Attachment owner is not available in this workspace.");
  return CANONICAL_ASSET_OWNER;
}

export async function stageAssetBlob(input: {
  checksumSha256: string;
  byteSize: number;
  stagingName: string;
  ownerKey?: string;
}): Promise<ContentAssetBlob> {
  const ownerKey = validateOwner(input.ownerKey);
  if (!/^[a-f0-9]{64}$/.test(input.checksumSha256))
    throw new Error("Invalid asset checksum.");
  if (
    !Number.isSafeInteger(input.byteSize) ||
    input.byteSize < 0 ||
    input.byteSize > MAX_ASSET_MAX_BYTES
  )
    throw new Error("Invalid asset byte size.");
  if (
    !new RegExp(`^\\.asset-${input.checksumSha256}-[0-9a-f-]+\\.tmp$`).test(
      input.stagingName,
    )
  )
    throw new Error("Invalid asset staging name.");
  const { db } = getDb();
  const [existing] = await db
    .select()
    .from(contentAssetBlobs)
    .where(
      and(
        eq(contentAssetBlobs.ownerKey, ownerKey),
        eq(contentAssetBlobs.checksumSha256, input.checksumSha256),
      ),
    )
    .limit(1);
  if (existing) {
    if (existing.byteSize !== input.byteSize)
      throw new AssetStorageError(
        "asset-checksum-mismatch",
        "Asset ledger size does not match its checksum.",
      );
    return existing;
  }
  const [row] = await db
    .insert(contentAssetBlobs)
    .values({
      ownerKey,
      checksumSha256: input.checksumSha256,
      byteSize: input.byteSize,
      state: "staged",
      stagingName: input.stagingName,
    })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [retry] = await db
    .select()
    .from(contentAssetBlobs)
    .where(
      and(
        eq(contentAssetBlobs.ownerKey, ownerKey),
        eq(contentAssetBlobs.checksumSha256, input.checksumSha256),
      ),
    )
    .limit(1);
  if (!retry) throw new Error("Asset ledger entry was not created.");
  if (retry.byteSize !== input.byteSize)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Asset ledger size does not match its checksum.",
    );
  return retry;
}

export async function markAssetBlobPublished(
  checksumSha256: string,
  ownerKey = CANONICAL_ASSET_OWNER,
) {
  validateOwner(ownerKey);
  const { db } = getDb();
  const [ledger] = await db
    .select()
    .from(contentAssetBlobs)
    .where(
      and(
        eq(contentAssetBlobs.ownerKey, CANONICAL_ASSET_OWNER),
        eq(contentAssetBlobs.checksumSha256, checksumSha256),
      ),
    )
    .limit(1);
  if (!ledger) throw new Error("Asset ledger entry was not found.");
  const bytes = await readPublishedAsset(checksumSha256);
  if (bytes.byteLength !== ledger.byteSize)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Published asset size does not match its ledger.",
    );
  const [row] = await db
    .update(contentAssetBlobs)
    .set({
      state: "published",
      stagingName: null,
      publishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(contentAssetBlobs.ownerKey, CANONICAL_ASSET_OWNER),
        eq(contentAssetBlobs.checksumSha256, checksumSha256),
      ),
    )
    .returning();
  if (!row) throw new Error("Asset ledger entry was not found.");
  return row;
}

async function requirePublishedAssetLedger(
  checksumSha256: string,
  byteSize: number,
) {
  const { db } = getDb();
  const [ledger] = await db
    .select()
    .from(contentAssetBlobs)
    .where(
      and(
        eq(contentAssetBlobs.ownerKey, CANONICAL_ASSET_OWNER),
        eq(contentAssetBlobs.checksumSha256, checksumSha256),
      ),
    )
    .limit(1);
  if (!ledger || ledger.state !== "published" || ledger.byteSize !== byteSize)
    throw new AssetStorageError(
      "asset-missing",
      "Publish and verify asset bytes before committing attachment metadata.",
    );
  return ledger;
}

export async function createContentItemAttachment(
  input: CreateAttachmentInput,
): Promise<ContentItemAttachment> {
  const valid = validateInput(input);
  validateOwner();
  await requirePublishedAssetLedger(valid.checksumSha256, valid.byteSize);
  let bytes: Buffer;
  try {
    bytes = await readPublishedAsset(valid.checksumSha256);
  } catch (error) {
    if (error instanceof AssetStorageError) throw error;
    throw new AssetStorageError(
      "asset-missing",
      "Publish asset bytes before committing attachment metadata.",
    );
  }
  if (bytes.byteLength !== valid.byteSize)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Attachment metadata byte size does not match its published bytes.",
    );
  if (detectMediaType(bytes) !== valid.detectedMediaType)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Attachment metadata media type does not match its published bytes.",
    );
  const { db } = getDb();
  return db.transaction(async (tx) => {
    // Reorder locks the parent before children. Keep creation in that same
    // order so a child cannot appear between the reorder snapshot and apply.
    const [item] = await tx
      .select({ id: contentItems.id })
      .from(contentItems)
      .where(
        and(
          eq(contentItems.id, valid.itemId),
          eq(contentItems.ownerKey, CANONICAL_ASSET_OWNER),
        ),
      )
      .for("update")
      .limit(1);
    if (!item) throw new Error("Library item not found.");
    const reserved = await reservedGalleryPositions(tx, valid.itemId);
    if (reserved.has(valid.position))
      throw new Error(
        "Attachment position is reserved by an imported gallery occurrence.",
      );
    const [existing] = await tx
      .select()
      .from(contentItemAttachments)
      .where(
        and(
          eq(contentItemAttachments.ownerKey, CANONICAL_ASSET_OWNER),
          eq(contentItemAttachments.contentItemId, valid.itemId),
          eq(contentItemAttachments.sourceKey, valid.sourceKey),
        ),
      )
      .limit(1);
    if (existing) {
      if (!attachmentMatchesInput(existing, valid))
        throw new Error(
          "Attachment source key already exists with different metadata.",
        );
      return existing;
    }
    const [row] = await tx
      .insert(contentItemAttachments)
      .values({
        id: crypto.randomUUID(),
        ownerKey: CANONICAL_ASSET_OWNER,
        contentItemId: valid.itemId,
        sourceKey: valid.sourceKey,
        originalReference: valid.originalReference,
        sourceMediaType: valid.sourceMediaType ?? null,
        detectedMediaType: valid.detectedMediaType,
        checksumSha256: valid.checksumSha256,
        byteSize: valid.byteSize,
        position: valid.position,
        caption: valid.caption ?? null,
        version: 1,
      })
      .onConflictDoNothing({
        target: [
          contentItemAttachments.ownerKey,
          contentItemAttachments.contentItemId,
          contentItemAttachments.sourceKey,
        ],
      })
      .returning();
    if (row) return row;
    const [retry] = await tx
      .select()
      .from(contentItemAttachments)
      .where(
        and(
          eq(contentItemAttachments.ownerKey, CANONICAL_ASSET_OWNER),
          eq(contentItemAttachments.contentItemId, valid.itemId),
          eq(contentItemAttachments.sourceKey, valid.sourceKey),
        ),
      )
      .limit(1);
    if (!retry) throw new Error("Attachment was not created.");
    if (!attachmentMatchesInput(retry, valid))
      throw new Error(
        "Attachment source key already exists with different metadata.",
      );
    return retry;
  });
}

export async function publishAndCreateContentItemAttachment(
  input: CreateAttachmentInput & { bytes: Uint8Array },
): Promise<ContentItemAttachment> {
  const valid = validateInput(input);
  validateOwner();
  const checksumSha256 = checksumForBytes(input.bytes);
  if (checksumSha256 !== valid.checksumSha256)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Asset checksum does not match its supplied bytes.",
    );
  if (input.bytes.byteLength !== valid.byteSize)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Asset byte size does not match its supplied bytes.",
    );
  if (detectMediaType(input.bytes) !== valid.detectedMediaType)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Asset media type does not match its supplied bytes.",
    );
  const stagingName = stagingNameForChecksum(valid.checksumSha256);
  const ledger = await stageAssetBlob({
    checksumSha256: valid.checksumSha256,
    byteSize: valid.byteSize,
    stagingName,
  });
  const publication = await stageAssetBytes(
    input.bytes,
    valid.checksumSha256,
    ledger.stagingName ?? stagingName,
  );
  await publishStagedAsset(publication);
  await markAssetBlobPublished(valid.checksumSha256);
  return createContentItemAttachment(valid);
}

/**
 * Register already-published bytes inside the caller's synthetic-import
 * transaction. Filesystem publication remains outside the transaction; the
 * lease fence makes that boundary recoverable without allowing a stale worker
 * to attach bytes.
 */
export async function createContentItemAttachmentInTransaction(
  tx: TransactionSql,
  input: CreateAttachmentInput & {
    attachmentId: string;
    ledgerSourceKey: string;
    batchId: string;
    leaseOwner: string;
    leaseFence: number;
  },
): Promise<ContentItemAttachment> {
  const valid = validateInput(input);
  validateOwner();
  if (
    !input.batchId ||
    !input.leaseOwner ||
    !Number.isSafeInteger(input.leaseFence)
  )
    throw new Error("Attachment registration requires a valid import lease.");
  await assertSyntheticBatchLeaseInTransaction(tx, {
    batchId: input.batchId,
    leaseOwner: input.leaseOwner,
    leaseFence: input.leaseFence,
  });
  const entryRows = await tx.unsafe<
    {
      destination_id: string | null;
      source_key: string;
      entry_kind: string;
      blob_checksum_sha256: string | null;
      provenance: Record<string, unknown>;
    }[]
  >(
    "SELECT destination_id, source_key, entry_kind, blob_checksum_sha256, provenance FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 FOR SHARE",
    [input.batchId, input.ledgerSourceKey],
  );
  const entry = entryRows[0];
  const canonicalSourceKey = entry?.destination_id
    ? canonicalSyntheticAttachmentSourceKey(entry.destination_id)
    : null;
  const mapping = entry?.provenance?.mapping;
  const binding =
    mapping && typeof mapping === "object" && !Array.isArray(mapping)
      ? (mapping as Record<string, unknown>)
      : null;
  if (
    !entry ||
    entry.entry_kind !== "attachment" ||
    !input.attachmentId ||
    entry.destination_id !== input.attachmentId ||
    valid.sourceKey !== canonicalSourceKey ||
    entry.blob_checksum_sha256 !== valid.checksumSha256 ||
    !binding ||
    binding.ownerSourceKey !== "vault:notes/Embed Note.md" ||
    binding.blobPath !== valid.originalReference ||
    binding.blobChecksum !== valid.checksumSha256 ||
    Number(binding.byteSize) !== valid.byteSize
  )
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Attachment does not match the authoritative synthetic fixture binding.",
    );
  const ownerRows = await tx.unsafe<
    { destination_id: string | null; source_key: string; entry_kind: string }[]
  >(
    "SELECT destination_id, source_key, entry_kind FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 FOR SHARE",
    [input.batchId, binding.ownerSourceKey],
  );
  if (
    !ownerRows[0] ||
    ownerRows[0].entry_kind !== "note" ||
    ownerRows[0].destination_id !== input.itemId
  )
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Attachment owner does not match the canonical synthetic note destination.",
    );
  const leaseRows = await tx.unsafe(
    "SELECT state, lease_owner, lease_fence, expires_at, byte_size, (expires_at > now()) AS lease_active FROM import_blob_leases WHERE owner_key='local' AND batch_id=$1 AND checksum_sha256=$2 FOR UPDATE",
    [input.batchId, valid.checksumSha256],
  );
  const lease = leaseRows[0];
  if (
    !lease ||
    lease.lease_owner !== input.leaseOwner ||
    safeDatabaseInteger(lease.lease_fence, "attachment lease fence") !==
      input.leaseFence ||
    safeDatabaseInteger(lease.byte_size, "attachment lease byte size") !==
      valid.byteSize ||
    !["pending", "published"].includes(String(lease.state)) ||
    lease.lease_active !== true
  )
    throw new AssetStorageError("asset-missing", "Attachment lease is stale.");
  const ledgerRows = await tx.unsafe(
    "SELECT byte_size, state FROM content_asset_blobs WHERE owner_key='local' AND checksum_sha256=$1 FOR SHARE",
    [valid.checksumSha256],
  );
  const ledger = ledgerRows[0];
  if (
    !ledger ||
    ledger.state !== "published" ||
    safeDatabaseInteger(ledger.byte_size, "asset ledger byte size") !==
      valid.byteSize
  )
    throw new AssetStorageError(
      "asset-missing",
      "Publish and verify asset bytes before committing attachment metadata.",
    );
  const bytes = await readPublishedAsset(valid.checksumSha256);
  if (
    bytes.byteLength !== valid.byteSize ||
    detectMediaType(bytes) !== valid.detectedMediaType
  )
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Attachment metadata does not match its published bytes.",
    );
  const itemRows = await tx.unsafe(
    "SELECT id FROM content_items WHERE id=$1 AND owner_key='local' FOR SHARE",
    [valid.itemId],
  );
  if (!itemRows[0]) throw new Error("Library item not found.");
  const existingRows = await tx.unsafe(
    "SELECT * FROM content_item_attachments WHERE owner_key='local' AND content_item_id=$1 AND source_key=$2 FOR UPDATE",
    [valid.itemId, valid.sourceKey],
  );
  const mapAttachment = (row: Record<string, unknown>) => {
    const raw = (snake: string, camel: string) =>
      row[snake] !== undefined ? row[snake] : row[camel];
    return {
      ...row,
      ownerKey: raw("owner_key", "ownerKey"),
      contentItemId: raw("content_item_id", "contentItemId"),
      sourceKey: raw("source_key", "sourceKey"),
      originalReference: raw("original_reference", "originalReference"),
      sourceMediaType: raw("source_media_type", "sourceMediaType"),
      detectedMediaType: raw("detected_media_type", "detectedMediaType"),
      checksumSha256: raw("checksum_sha256", "checksumSha256"),
      byteSize: safeDatabaseInteger(
        raw("byte_size", "byteSize"),
        "attachment byte size",
      ),
      position: safeDatabaseInteger(
        raw("position", "position"),
        "attachment position",
      ),
      caption: raw("caption", "caption"),
      version: safeDatabaseInteger(
        raw("version", "version"),
        "attachment version",
      ),
      createdAt: raw("created_at", "createdAt"),
      updatedAt: raw("updated_at", "updatedAt"),
    } as ContentItemAttachment;
  };
  const existing = existingRows[0]
    ? mapAttachment(existingRows[0] as Record<string, unknown>)
    : undefined;
  const same = (row: ContentItemAttachment) =>
    row.originalReference === valid.originalReference &&
    row.sourceMediaType === (valid.sourceMediaType ?? null) &&
    row.detectedMediaType === valid.detectedMediaType &&
    row.checksumSha256 === valid.checksumSha256 &&
    row.byteSize === valid.byteSize &&
    row.position === valid.position &&
    row.caption === (valid.caption ?? null);
  if (existing) {
    if (existing.id !== input.attachmentId)
      throw new Error(
        "Attachment source key already exists with a different identity.",
      );
    if (!same(existing))
      throw new Error(
        "Attachment source key already exists with different metadata.",
      );
    return existing;
  }
  const inserted = await tx.unsafe(
    "INSERT INTO content_item_attachments (id, owner_key, content_item_id, source_key, original_reference, source_media_type, detected_media_type, checksum_sha256, byte_size, position, caption, version) SELECT $1,'local',$2,$3,$4,$5,$6,$7,$8,$9,$10,1 WHERE EXISTS (SELECT 1 FROM import_blob_leases WHERE owner_key='local' AND batch_id=$11 AND checksum_sha256=$7 AND lease_owner=$12 AND lease_fence=$13 AND state IN ('pending','published') AND expires_at > now()) ON CONFLICT (owner_key, content_item_id, source_key) DO NOTHING RETURNING *",
    [
      input.attachmentId,
      valid.itemId,
      valid.sourceKey,
      valid.originalReference,
      valid.sourceMediaType ?? null,
      valid.detectedMediaType,
      valid.checksumSha256,
      valid.byteSize,
      valid.position,
      valid.caption ?? null,
      input.batchId,
      input.leaseOwner,
      input.leaseFence,
    ],
  );
  if (!inserted[0]) {
    const leaseCheck = await tx.unsafe<{ lease_active: boolean }[]>(
      "SELECT (expires_at > now()) AS lease_active FROM import_blob_leases WHERE owner_key='local' AND batch_id=$1 AND checksum_sha256=$2 AND lease_owner=$3 AND lease_fence=$4 AND state IN ('pending','published') FOR SHARE",
      [input.batchId, valid.checksumSha256, input.leaseOwner, input.leaseFence],
    );
    if (leaseCheck[0]?.lease_active !== true)
      throw new AssetStorageError(
        "asset-missing",
        "Attachment lease is stale.",
      );
  }
  if (inserted[0]) return mapAttachment(inserted[0] as Record<string, unknown>);
  const replayRows = await tx.unsafe(
    "SELECT * FROM content_item_attachments WHERE owner_key='local' AND content_item_id=$1 AND source_key=$2 FOR UPDATE",
    [valid.itemId, valid.sourceKey],
  );
  const replay = replayRows[0]
    ? mapAttachment(replayRows[0] as Record<string, unknown>)
    : undefined;
  if (replay && replay.id === input.attachmentId && same(replay)) return replay;
  if (replay && replay.id !== input.attachmentId)
    throw new Error(
      "Attachment source key already exists with a different identity.",
    );
  throw new Error("Attachment replay conflicts with existing metadata.");
}

export async function getContentItemAttachment(
  itemId: string,
  attachmentId: string,
  ownerKey = CANONICAL_ASSET_OWNER,
) {
  try {
    validateOwner(ownerKey);
  } catch {
    return null;
  }
  const { db } = getDb();
  const [row] = await db
    .select({ attachment: contentItemAttachments })
    .from(contentItemAttachments)
    .innerJoin(
      contentItems,
      and(
        eq(contentItems.id, contentItemAttachments.contentItemId),
        eq(contentItems.ownerKey, ownerKey),
      ),
    )
    .innerJoin(
      contentAssetBlobs,
      and(
        eq(contentAssetBlobs.ownerKey, ownerKey),
        eq(
          contentAssetBlobs.checksumSha256,
          contentItemAttachments.checksumSha256,
        ),
        eq(contentAssetBlobs.state, "published"),
        eq(contentAssetBlobs.byteSize, contentItemAttachments.byteSize),
      ),
    )
    .where(
      and(
        eq(contentItemAttachments.id, attachmentId),
        eq(contentItemAttachments.ownerKey, ownerKey),
        eq(contentItemAttachments.contentItemId, itemId),
      ),
    )
    .limit(1);
  return row?.attachment ?? null;
}

/** Return every attachment record in source order, including unavailable bytes. */
export async function listContentItemAttachments(
  itemId: string,
  ownerKey = CANONICAL_ASSET_OWNER,
) {
  try {
    validateOwner(ownerKey);
  } catch {
    return [];
  }
  const { db } = getDb();
  return db
    .select()
    .from(contentItemAttachments)
    .where(
      and(
        eq(contentItemAttachments.contentItemId, itemId),
        eq(contentItemAttachments.ownerKey, ownerKey),
      ),
    )
    .orderBy(
      asc(contentItemAttachments.position),
      asc(contentItemAttachments.createdAt),
      asc(contentItemAttachments.id),
    );
}

function validateGalleryRows(
  rows: readonly GalleryExpectedRow[],
  label: string,
) {
  if (!Array.isArray(rows)) throw new Error(`Invalid ${label}.`);
  const ids = new Set<string>();
  const positions = new Set<number>();
  for (const row of rows) {
    if (
      !row ||
      typeof row.id !== "string" ||
      row.id.length === 0 ||
      ids.has(row.id) ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1 ||
      row.version > MAX_ATTACHMENT_VERSION ||
      typeof row.sourceKey !== "string" ||
      !Number.isSafeInteger(row.position) ||
      row.position < 0 ||
      row.position > MAX_GALLERY_POSITION ||
      positions.has(row.position)
    )
      throw new Error(`Invalid ${label}.`);
    validateSourceKey(row.sourceKey);
    ids.add(row.id);
    positions.add(row.position);
  }
  return { ids, positions };
}

function validateGalleryOrder(rows: readonly GalleryNextOrder[]) {
  if (!Array.isArray(rows)) throw new Error("Invalid gallery order.");
  const ids = new Set<string>();
  const positions = new Set<number>();
  for (const row of rows) {
    if (
      !row ||
      typeof row.id !== "string" ||
      row.id.length === 0 ||
      ids.has(row.id) ||
      !Number.isSafeInteger(row.position) ||
      row.position < 0 ||
      row.position > MAX_GALLERY_POSITION ||
      positions.has(row.position)
    )
      throw new Error("Invalid gallery order.");
    ids.add(row.id);
    positions.add(row.position);
  }
  return { ids, positions };
}

/**
 * Reorder one owner's complete gallery under a parent-plus-children lock.
 * The parent lock also makes the foreign-key child-insert path wait, so the
 * child set cannot change between the locked snapshot and the two-phase move.
 */
export async function reorderGallery(input: {
  itemId: string;
  expectedRows: readonly GalleryExpectedRow[];
  nextOrder: readonly GalleryNextOrder[];
  ownerKey?: string;
}): Promise<ReorderGalleryResult | null> {
  const ownerKey = validateOwner(input.ownerKey);
  const expected = validateGalleryRows(input.expectedRows, "gallery rows");
  const next = validateGalleryOrder(input.nextOrder);
  if (expected.ids.size !== next.ids.size)
    throw new Error("Gallery order must contain the expected attachment set.");
  for (const id of expected.ids) {
    if (!next.ids.has(id))
      throw new Error(
        "Gallery order must contain the expected attachment set.",
      );
  }

  const { db } = getDb();
  return db.transaction(async (tx) => {
    // M20 restore and future M26 writers must keep attachment inserts/edits in
    // a transaction that honors this parent lock. The FK's parent key-share
    // check also blocks direct child inserts until this snapshot commits.
    const [item] = await tx
      .select({ id: contentItems.id, status: contentItems.status })
      .from(contentItems)
      .where(
        and(
          eq(contentItems.id, input.itemId),
          eq(contentItems.ownerKey, ownerKey),
        ),
      )
      .for("update")
      .limit(1);
    if (!item || item.status !== "active") return null;

    const current = await tx
      .select()
      .from(contentItemAttachments)
      .where(
        and(
          eq(contentItemAttachments.ownerKey, ownerKey),
          eq(contentItemAttachments.contentItemId, input.itemId),
        ),
      )
      .orderBy(asc(contentItemAttachments.id))
      .for("update");
    const reservedPositions = await reservedGalleryPositions(tx, input.itemId);
    const currentById = new Map(current.map((row) => [row.id, row]));
    let matches = current.length === expected.ids.size;
    if (matches) {
      for (const row of input.expectedRows) {
        const actual = currentById.get(row.id);
        if (
          !actual ||
          actual.version !== row.version ||
          actual.sourceKey !== row.sourceKey ||
          actual.position !== row.position
        ) {
          matches = false;
          break;
        }
      }
    }
    const currentOrdered = [...current].sort(
      (left, right) =>
        left.position - right.position ||
        left.createdAt.getTime() - right.createdAt.getTime() ||
        left.id.localeCompare(right.id),
    );
    if (
      !matches ||
      input.nextOrder.some((row) => reservedPositions.has(row.position))
    ) {
      return {
        attachments: currentOrdered,
        fingerprint: galleryFingerprint(currentOrdered),
        conflict: true,
      };
    }

    const nextPosition = new Map(
      input.nextOrder.map((row) => [row.id, row.position]),
    );
    const changed = current.filter(
      (row) => row.position !== nextPosition.get(row.id),
    );
    if (changed.length > 0) {
      if (changed.some((row) => row.version >= MAX_ATTACHMENT_VERSION))
        throw new Error("Gallery attachment version would overflow.");
      const occupied = new Set([
        ...current.map((row) => row.position),
        ...input.nextOrder.map((row) => row.position),
      ]);
      const temporaryPositions: number[] = [];
      for (
        let candidate = MAX_GALLERY_POSITION;
        candidate >= 0 && temporaryPositions.length < changed.length;
        candidate -= 1
      ) {
        if (!occupied.has(candidate)) {
          temporaryPositions.push(candidate);
          occupied.add(candidate);
        }
      }
      if (temporaryPositions.length !== changed.length)
        throw new Error("No free temporary gallery position is available.");
      for (const [index, row] of changed.entries()) {
        await tx
          .update(contentItemAttachments)
          .set({
            position: temporaryPositions[index],
            version: sql`${contentItemAttachments.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(contentItemAttachments.id, row.id),
              eq(contentItemAttachments.ownerKey, ownerKey),
              eq(contentItemAttachments.contentItemId, input.itemId),
            ),
          );
      }
      for (const row of changed) {
        await tx
          .update(contentItemAttachments)
          .set({ position: nextPosition.get(row.id)! })
          .where(
            and(
              eq(contentItemAttachments.id, row.id),
              eq(contentItemAttachments.ownerKey, ownerKey),
              eq(contentItemAttachments.contentItemId, input.itemId),
            ),
          );
      }
    }
    const result = await tx
      .select()
      .from(contentItemAttachments)
      .where(
        and(
          eq(contentItemAttachments.ownerKey, ownerKey),
          eq(contentItemAttachments.contentItemId, input.itemId),
        ),
      )
      .orderBy(
        asc(contentItemAttachments.position),
        asc(contentItemAttachments.createdAt),
        asc(contentItemAttachments.id),
      );
    return {
      attachments: result,
      fingerprint: galleryFingerprint(result),
      conflict: false,
    };
  });
}

export async function updateContentItemAttachment(input: {
  itemId: string;
  attachmentId: string;
  ownerKey?: string;
  version: number;
  caption?: string | null;
}): Promise<{ attachment: ContentItemAttachment; conflict: boolean } | null> {
  const { db } = getDb();
  const ownerKey = validateOwner(input.ownerKey);
  if (input.caption?.includes("\0"))
    throw new Error("Invalid attachment update.");
  return db.transaction(async (tx) => {
    // Caption edits take the same parent-then-child order as reorder/create.
    const [item] = await tx
      .select({ id: contentItems.id, status: contentItems.status })
      .from(contentItems)
      .where(
        and(
          eq(contentItems.id, input.itemId),
          eq(contentItems.ownerKey, ownerKey),
        ),
      )
      .for("update")
      .limit(1);
    if (!item || item.status !== "active") return null;
    const [row] = await tx
      .update(contentItemAttachments)
      .set({
        ...(input.caption === undefined ? {} : { caption: input.caption }),
        version: sql`${contentItemAttachments.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(contentItemAttachments.id, input.attachmentId),
          eq(contentItemAttachments.ownerKey, ownerKey),
          eq(contentItemAttachments.contentItemId, input.itemId),
          eq(contentItemAttachments.version, input.version),
          lt(contentItemAttachments.version, MAX_ATTACHMENT_VERSION),
        ),
      )
      .returning();
    if (row) return { attachment: row, conflict: false };
    const [current] = await tx
      .select()
      .from(contentItemAttachments)
      .where(
        and(
          eq(contentItemAttachments.id, input.attachmentId),
          eq(contentItemAttachments.ownerKey, ownerKey),
          eq(contentItemAttachments.contentItemId, input.itemId),
        ),
      )
      .limit(1);
    return current ? { attachment: current, conflict: true } : null;
  });
}
