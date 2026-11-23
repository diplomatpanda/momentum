import { and, asc, eq, sql } from "drizzle-orm";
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
import {
  contentAssetBlobs,
  contentItemAttachments,
  contentItems,
  type ContentAssetBlob,
  type ContentItemAttachment,
} from "./schema";

export const CANONICAL_ASSET_OWNER = "local";
const SYNTHETIC_ATTACHMENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
  if (!Number.isInteger(input.position) || input.position < 0)
    throw new Error("Invalid asset position.");
  if (!input.detectedMediaType || input.detectedMediaType.includes("\0"))
    throw new Error("Invalid detected media type.");
  if (input.sourceMediaType?.includes("\0"))
    throw new Error("Invalid source media type.");
  if (input.caption?.includes("\0"))
    throw new Error("Invalid attachment caption.");
  return { ...input, originalReference };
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
  const [item] = await db
    .select({ id: contentItems.id })
    .from(contentItems)
    .where(
      and(
        eq(contentItems.id, valid.itemId),
        eq(contentItems.ownerKey, CANONICAL_ASSET_OWNER),
      ),
    )
    .limit(1);
  if (!item) throw new Error("Library item not found.");
  const [existing] = await db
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
    const same =
      existing.originalReference === valid.originalReference &&
      existing.sourceMediaType === (valid.sourceMediaType ?? null) &&
      existing.detectedMediaType === valid.detectedMediaType &&
      existing.checksumSha256 === valid.checksumSha256 &&
      existing.byteSize === valid.byteSize &&
      existing.position === valid.position &&
      existing.caption === (valid.caption ?? null);
    if (!same)
      throw new Error(
        "Attachment source key already exists with different metadata.",
      );
    return existing;
  }
  const [row] = await db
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
  const [retry] = await db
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
  const same =
    retry.originalReference === valid.originalReference &&
    retry.sourceMediaType === (valid.sourceMediaType ?? null) &&
    retry.detectedMediaType === valid.detectedMediaType &&
    retry.checksumSha256 === valid.checksumSha256 &&
    retry.byteSize === valid.byteSize &&
    retry.position === valid.position &&
    retry.caption === (valid.caption ?? null);
  if (!same)
    throw new Error(
      "Attachment source key already exists with different metadata.",
    );
  return retry;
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
  const [row] = await db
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
      ),
    )
    .returning();
  if (row) return { attachment: row, conflict: false };
  const current = await getContentItemAttachment(
    input.itemId,
    input.attachmentId,
    ownerKey,
  );
  return current ? { attachment: current, conflict: true } : null;
}
