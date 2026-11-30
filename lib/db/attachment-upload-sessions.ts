import { and, eq, gt } from "drizzle-orm";
import { ATTACHMENT_UPLOAD_MAX_BYTES } from "../attachment-upload-contract";
import { getDb } from "./client";
import {
  attachmentUploadSessions,
  contentItems,
  type AttachmentUploadSession,
} from "./schema";

const OWNER = "local";
const MAX_SESSION_LIFETIME_MS = 30 * 60 * 1000;

export type CreateAttachmentUploadSessionInput = {
  id: string;
  requestId: string;
  itemId: string;
  sourceKey: string;
  originalReference: string;
  sourceMediaType?: string | null;
  detectedMediaType: string;
  checksumSha256: string;
  byteSize: number;
  originalChecksumSha256: string;
  originalByteSize: number;
  wireEncoding: "identity" | "gzip";
  position: number;
  caption?: string | null;
};

function validate(input: CreateAttachmentUploadSessionInput) {
  if (
    !input.id ||
    !input.requestId ||
    !input.itemId ||
    !input.sourceKey ||
    !input.originalReference ||
    !/^[a-f0-9]{64}$/.test(input.checksumSha256) ||
    !/^[a-f0-9]{64}$/.test(input.originalChecksumSha256) ||
    !Number.isSafeInteger(input.byteSize) ||
    input.byteSize < 0 ||
    input.byteSize > ATTACHMENT_UPLOAD_MAX_BYTES ||
    !Number.isSafeInteger(input.originalByteSize) ||
    input.originalByteSize < 0 ||
    input.originalByteSize > ATTACHMENT_UPLOAD_MAX_BYTES ||
    !["identity", "gzip"].includes(input.wireEncoding) ||
    !Number.isSafeInteger(input.position) ||
    input.position < 0
  )
    throw new Error("Invalid attachment upload session.");
  if (input.sourceKey.includes("/") || input.sourceKey.includes("\\"))
    throw new Error("Attachment source key must be opaque.");
  if (
    input.originalReference.includes("\\") ||
    input.originalReference.startsWith("/") ||
    input.originalReference.split("/").some((part) => !part || part === "..")
  )
    throw new Error("Attachment reference must be relative.");
}

export async function createOrGetAttachmentUploadSession(
  input: CreateAttachmentUploadSessionInput,
): Promise<{ session: AttachmentUploadSession; created: boolean }> {
  validate(input);
  const { db } = getDb();
  const expiresAt = new Date(Date.now() + MAX_SESSION_LIFETIME_MS);
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select({ id: contentItems.id, status: contentItems.status })
      .from(contentItems)
      .where(
        and(
          eq(contentItems.ownerKey, OWNER),
          eq(contentItems.id, input.itemId),
        ),
      )
      .limit(1);
    if (!item || item.status !== "active")
      throw new Error("Library item not found.");
    const [existing] = await tx
      .select()
      .from(attachmentUploadSessions)
      .where(
        and(
          eq(attachmentUploadSessions.ownerKey, OWNER),
          eq(attachmentUploadSessions.requestId, input.requestId),
        ),
      )
      .limit(1);
    if (existing) {
      if (
        existing.contentItemId !== input.itemId ||
        existing.checksumSha256 !== input.checksumSha256 ||
        existing.byteSize !== input.byteSize ||
        existing.originalChecksumSha256 !== input.originalChecksumSha256 ||
        existing.originalByteSize !== input.originalByteSize ||
        existing.wireEncoding !== input.wireEncoding
      )
        throw new Error("This upload request already has a different payload.");
      return { session: existing, created: false };
    }
    const [session] = await tx
      .insert(attachmentUploadSessions)
      .values({
        ownerKey: OWNER,
        id: input.id,
        requestId: input.requestId,
        contentItemId: input.itemId,
        sourceKey: input.sourceKey,
        originalReference: input.originalReference,
        sourceMediaType: input.sourceMediaType ?? null,
        detectedMediaType: input.detectedMediaType,
        checksumSha256: input.checksumSha256,
        byteSize: input.byteSize,
        originalChecksumSha256: input.originalChecksumSha256,
        originalByteSize: input.originalByteSize,
        wireEncoding: input.wireEncoding,
        position: input.position,
        caption: input.caption ?? null,
        receivedBytes: 0,
        state: "open",
        expiresAt,
        updatedAt: new Date(),
      })
      .returning();
    if (!session) throw new Error("Upload session was not created.");
    return { session, created: true };
  });
}

export async function getAttachmentUploadSession(id: string) {
  const { db } = getDb();
  const [session] = await db
    .select()
    .from(attachmentUploadSessions)
    .where(
      and(
        eq(attachmentUploadSessions.ownerKey, OWNER),
        eq(attachmentUploadSessions.id, id),
      ),
    )
    .limit(1);
  return session ?? null;
}

export async function advanceAttachmentUploadSession(input: {
  id: string;
  expectedOffset: number;
  nextOffset: number;
}) {
  if (
    !Number.isSafeInteger(input.expectedOffset) ||
    !Number.isSafeInteger(input.nextOffset) ||
    input.expectedOffset < 0 ||
    input.nextOffset <= input.expectedOffset
  )
    throw new Error("Invalid upload offset.");
  const { db } = getDb();
  const [session] = await db
    .update(attachmentUploadSessions)
    .set({ receivedBytes: input.nextOffset, updatedAt: new Date() })
    .where(
      and(
        eq(attachmentUploadSessions.ownerKey, OWNER),
        eq(attachmentUploadSessions.id, input.id),
        eq(attachmentUploadSessions.state, "open"),
        eq(attachmentUploadSessions.receivedBytes, input.expectedOffset),
        gt(attachmentUploadSessions.expiresAt, new Date()),
      ),
    )
    .returning();
  return session ?? null;
}

export async function markAttachmentUploadSession(
  id: string,
  state: "publishing" | "published" | "failed",
) {
  const { db } = getDb();
  const [session] = await db
    .update(attachmentUploadSessions)
    .set({ state, updatedAt: new Date() })
    .where(
      and(
        eq(attachmentUploadSessions.ownerKey, OWNER),
        eq(attachmentUploadSessions.id, id),
      ),
    )
    .returning();
  return session ?? null;
}
