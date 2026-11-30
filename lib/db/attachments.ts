import { createHash } from "node:crypto";
import { and, asc, eq, lt, sql } from "drizzle-orm";
import {
  AssetStorageError,
  MAX_ASSET_MAX_BYTES,
  checksumForBytes,
  detectMediaType,
  normalizeOriginalReference,
  publishStagedAsset,
  verifyPublishedAsset,
  stageAssetBytes,
  stagingNameForChecksum,
  validateSourceKey,
} from "../asset-storage";
import {
  type ManagedImageRepresentation,
  verifyManagedImage,
} from "../image-storage";
import { getDb } from "./client";
import { reservedGalleryPositions } from "./gallery-occurrences";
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
export const MAX_GALLERY_POSITION = 2_147_483_647;
export const MAX_ATTACHMENT_VERSION = 2_147_483_647;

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
  await verifyPublishedAsset(checksumSha256, ledger.byteSize);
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

/** Record a representation written by the managed image publisher. */
export async function markManagedImageBlobPublished(
  representation: ManagedImageRepresentation,
  ownerKey = CANONICAL_ASSET_OWNER,
) {
  validateOwner(ownerKey);
  const { db } = getDb();
  const [ledger] = await db
    .select()
    .from(contentAssetBlobs)
    .where(
      and(
        eq(contentAssetBlobs.ownerKey, ownerKey),
        eq(
          contentAssetBlobs.checksumSha256,
          representation.originalChecksumSha256,
        ),
      ),
    )
    .limit(1);
  if (!ledger || ledger.byteSize !== representation.originalByteSize)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Asset ledger does not match the published image.",
    );
  await verifyManagedImage(representation);
  const [row] = await db
    .update(contentAssetBlobs)
    .set({
      state: "published",
      stagingName: null,
      storageFormat: representation.storageFormat,
      storedChecksumSha256: representation.storedChecksumSha256,
      storedByteSize: representation.storedByteSize,
      originalMediaType: representation.originalMediaType,
      publishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(contentAssetBlobs.ownerKey, ownerKey),
        eq(
          contentAssetBlobs.checksumSha256,
          representation.originalChecksumSha256,
        ),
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
  try {
    const ledger = await requirePublishedAssetLedger(
      valid.checksumSha256,
      valid.byteSize,
    );
    if (ledger.storageFormat === "raw")
      await verifyPublishedAsset(
        valid.checksumSha256,
        valid.byteSize,
        valid.detectedMediaType,
      );
    else
      await verifyManagedImage({
        originalChecksumSha256: valid.checksumSha256,
        originalByteSize: valid.byteSize,
        originalMediaType: ledger.originalMediaType ?? valid.detectedMediaType,
        storageFormat: ledger.storageFormat as "jxl" | "gzip",
        storedChecksumSha256: ledger.storedChecksumSha256,
        storedByteSize: ledger.storedByteSize,
      });
  } catch (error) {
    if (error instanceof AssetStorageError) throw error;
    throw new AssetStorageError(
      "asset-missing",
      "Publish asset bytes before committing attachment metadata.",
    );
  }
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
    .select({ attachment: contentItemAttachments, blob: contentAssetBlobs })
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
  if (!row) return null;
  // Keep the attachment shape source-compatible while exposing the verified
  // representation metadata to the read/export boundary. The original
  // checksum and byte size remain the canonical identity.
  return {
    ...row.attachment,
    storageFormat: row.blob.storageFormat,
    storedChecksumSha256: row.blob.storedChecksumSha256,
    storedByteSize: row.blob.storedByteSize,
    originalMediaType: row.blob.originalMediaType,
  };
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

export async function getContentItemAttachmentBySourceKey(
  itemId: string,
  sourceKey: string,
  ownerKey = CANONICAL_ASSET_OWNER,
) {
  validateOwner(ownerKey);
  const { db } = getDb();
  const [row] = await db
    .select()
    .from(contentItemAttachments)
    .where(
      and(
        eq(contentItemAttachments.contentItemId, itemId),
        eq(contentItemAttachments.ownerKey, ownerKey),
        eq(contentItemAttachments.sourceKey, sourceKey),
      ),
    )
    .limit(1);
  return row ?? null;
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
