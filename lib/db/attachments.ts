import { and, asc, eq, sql } from "drizzle-orm";
import {
  AssetStorageError,
  detectMediaType,
  normalizeOriginalReference,
  readPublishedAsset,
  validateSourceKey,
} from "../asset-storage";
import { getDb } from "./client";
import {
  contentItemAttachments,
  contentItems,
  type ContentItemAttachment,
} from "./schema";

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

function validateInput(input: CreateAttachmentInput) {
  validateSourceKey(input.sourceKey);
  const originalReference = normalizeOriginalReference(input.originalReference);
  if (!/^[a-f0-9]{64}$/.test(input.checksumSha256))
    throw new Error("Invalid asset checksum.");
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 0)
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

export async function createContentItemAttachment(
  input: CreateAttachmentInput,
): Promise<ContentItemAttachment> {
  const valid = validateInput(input);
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
    .where(eq(contentItems.id, valid.itemId))
    .limit(1);
  if (!item) throw new Error("Library item not found.");
  const [row] = await db
    .insert(contentItemAttachments)
    .values({
      id: crypto.randomUUID(),
      ownerKey: "local",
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
    .returning();
  if (!row) throw new Error("Attachment was not created.");
  return row;
}

export async function listContentItemAttachments(
  itemId: string,
  ownerKey = "local",
) {
  const { db } = getDb();
  return db
    .select()
    .from(contentItemAttachments)
    .where(
      and(
        eq(contentItemAttachments.ownerKey, ownerKey),
        eq(contentItemAttachments.contentItemId, itemId),
      ),
    )
    .orderBy(
      asc(contentItemAttachments.position),
      asc(contentItemAttachments.id),
    );
}

export async function getContentItemAttachment(
  itemId: string,
  attachmentId: string,
  ownerKey = "local",
) {
  const { db } = getDb();
  const [row] = await db
    .select()
    .from(contentItemAttachments)
    .where(
      and(
        eq(contentItemAttachments.id, attachmentId),
        eq(contentItemAttachments.ownerKey, ownerKey),
        eq(contentItemAttachments.contentItemId, itemId),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function updateContentItemAttachment(input: {
  itemId: string;
  attachmentId: string;
  ownerKey?: string;
  version: number;
  caption?: string | null;
  position?: number;
}): Promise<{ attachment: ContentItemAttachment; conflict: boolean } | null> {
  const { db } = getDb();
  const ownerKey = input.ownerKey ?? "local";
  if (
    input.caption?.includes("\0") ||
    (input.position !== undefined &&
      (!Number.isInteger(input.position) || input.position < 0))
  )
    throw new Error("Invalid attachment update.");
  const [row] = await db
    .update(contentItemAttachments)
    .set({
      ...(input.caption === undefined ? {} : { caption: input.caption }),
      ...(input.position === undefined ? {} : { position: input.position }),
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
