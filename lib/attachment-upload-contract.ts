/** Shared limits and wire types for browser attachment uploads. */

export const ATTACHMENT_UPLOAD_MAX_BYTES = 128 * 1024 * 1024;
export const ATTACHMENT_UPLOAD_CHUNK_BYTES = 1024 * 1024;
export const ATTACHMENT_UPLOAD_MAX_CHUNKS = Math.ceil(
  ATTACHMENT_UPLOAD_MAX_BYTES / ATTACHMENT_UPLOAD_CHUNK_BYTES,
);
export const ATTACHMENT_UPLOAD_MAX_FILES_PER_BATCH = 16;
export const ATTACHMENT_UPLOAD_MAX_CAPTION_BYTES = 4 * 1024;

export type AttachmentUploadMetadata = {
  requestId: string;
  itemId: string;
  sourceKey: string;
  originalReference: string;
  sourceMediaType: string | null;
  detectedMediaType: string;
  checksumSha256: string;
  byteSize: number;
  originalChecksumSha256?: string;
  originalByteSize?: number;
  wireEncoding?: "identity" | "gzip";
  position: number;
  caption: string | null;
};

export type AttachmentUploadSession = {
  uploadId: string;
  requestId: string;
  offset: number;
  chunkSize: number;
  expiresAt: string;
};

export type AttachmentUploadReceipt = {
  requestId: string;
  attachment: {
    id: string;
    contentItemId: string;
    sourceKey: string;
    originalReference: string;
    detectedMediaType: string;
    byteSize: number;
    position: number;
    caption: string | null;
    version: number;
  };
};

export function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function validateAttachmentUploadMetadata(
  value: unknown,
): value is AttachmentUploadMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    isUuid(row.requestId) &&
    isUuid(row.itemId) &&
    typeof row.sourceKey === "string" &&
    row.sourceKey.length > 0 &&
    row.sourceKey.length <= 200 &&
    !/[\u0000-\u001f\u007f/\\]/.test(row.sourceKey) &&
    typeof row.originalReference === "string" &&
    row.originalReference.length > 0 &&
    row.originalReference.length <= 2048 &&
    !row.originalReference.includes("\\") &&
    !row.originalReference.startsWith("/") &&
    !row.originalReference.split("/").some((part) => !part || part === "..") &&
    !/^[a-z][a-z0-9+.-]*:/i.test(row.originalReference) &&
    (row.sourceMediaType === null ||
      (typeof row.sourceMediaType === "string" &&
        row.sourceMediaType.length <= 127 &&
        !row.sourceMediaType.includes("\0"))) &&
    typeof row.detectedMediaType === "string" &&
    row.detectedMediaType.length > 0 &&
    row.detectedMediaType.length <= 127 &&
    isSha256(row.checksumSha256) &&
    Number.isSafeInteger(row.byteSize) &&
    (row.byteSize as number) >= 0 &&
    (row.byteSize as number) <= ATTACHMENT_UPLOAD_MAX_BYTES &&
    (row.originalChecksumSha256 === undefined ||
      (isSha256(row.originalChecksumSha256) &&
        Number.isSafeInteger(row.originalByteSize) &&
        (row.originalByteSize as number) >= 0 &&
        (row.originalByteSize as number) <= ATTACHMENT_UPLOAD_MAX_BYTES)) &&
    (row.wireEncoding === undefined ||
      row.wireEncoding === "identity" ||
      row.wireEncoding === "gzip") &&
    Number.isSafeInteger(row.position) &&
    (row.position as number) >= 0 &&
    (row.position as number) <= 2_147_483_647 &&
    (row.caption === null ||
      (typeof row.caption === "string" &&
        !row.caption.includes("\0") &&
        new TextEncoder().encode(row.caption).byteLength <=
          ATTACHMENT_UPLOAD_MAX_CAPTION_BYTES))
  );
}

export function isAttachmentUploadReceipt(
  value: unknown,
): value is AttachmentUploadReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const attachment = row.attachment;
  return (
    isUuid(row.requestId) &&
    !!attachment &&
    typeof attachment === "object" &&
    isUuid((attachment as Record<string, unknown>).id) &&
    isUuid((attachment as Record<string, unknown>).contentItemId) &&
    typeof (attachment as Record<string, unknown>).sourceKey === "string" &&
    typeof (attachment as Record<string, unknown>).originalReference ===
      "string" &&
    typeof (attachment as Record<string, unknown>).detectedMediaType ===
      "string" &&
    Number.isSafeInteger((attachment as Record<string, unknown>).byteSize) &&
    Number.isSafeInteger((attachment as Record<string, unknown>).position) &&
    Number.isSafeInteger((attachment as Record<string, unknown>).version) &&
    ((attachment as Record<string, unknown>).version as number) > 0
  );
}
