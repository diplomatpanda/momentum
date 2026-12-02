"use client";

import { createBrowserRequestId } from "./browser-request-id";
import {
  ATTACHMENT_UPLOAD_CHUNK_BYTES,
  ATTACHMENT_UPLOAD_MAX_BYTES,
  type AttachmentUploadMetadata,
  type AttachmentUploadReceipt,
  type AttachmentUploadSession,
  isAttachmentUploadReceipt,
  isUuid,
} from "./attachment-upload-contract";

export const ATTACHMENT_DATABASE_NAME = "momentum-attachment-outbox";
export const ATTACHMENT_DATABASE_VERSION = 1;
export const ATTACHMENT_STORE_NAME = "uploads";

export type AttachmentUploadStatus =
  "pending" | "uploading" | "failed" | "conflict";

/**
 * The original is retained until the server acknowledges the immutable packed
 * bytes. This lets a disconnected form retry without silently replacing the
 * user's source file with a browser-generated derivative.
 */
export type AttachmentUploadRecord = AttachmentUploadMetadata & {
  originalName: string;
  originalMediaType: string;
  originalBlob: Blob;
  packedBlob: Blob;
  packedMediaType: string;
  packedByteSize: number;
  originalChecksumSha256: string;
  originalByteSize: number;
  compressionApplied: boolean;
  wireEncoding: "identity" | "gzip";
  createdAt: number;
  updatedAt: number;
  status: AttachmentUploadStatus;
  offset: number;
  uploadId?: string;
  lastError?: string;
};

export type AttachmentUploadResult = {
  status: "saved" | "deferred" | "conflict" | "failed";
  requestId: string;
  receipt?: AttachmentUploadReceipt;
  message?: string;
};

function browserOnly() {
  if (typeof window === "undefined" || !("indexedDB" in window))
    throw new Error(
      "This browser does not support durable attachment uploads.",
    );
}

export function openAttachmentDatabase(): Promise<IDBDatabase> {
  browserOnly();
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(
      ATTACHMENT_DATABASE_NAME,
      ATTACHMENT_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(ATTACHMENT_STORE_NAME)) {
        const store = database.createObjectStore(ATTACHMENT_STORE_NAME, {
          keyPath: "requestId",
        });
        store.createIndex("status", "status", { unique: false });
        store.createIndex("createdAt", "createdAt", { unique: false });
        store.createIndex("itemId", "itemId", { unique: false });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open attachment queue."));
    request.onblocked = () =>
      reject(new Error("Attachment queue upgrade is blocked by another tab."));
  });
}

function idb<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | undefined,
) {
  return new Promise<T | undefined>((resolve, reject) => {
    const transaction = database.transaction(ATTACHMENT_STORE_NAME, mode);
    let result: T | undefined;
    let request: IDBRequest<T> | undefined;
    try {
      request = action(transaction.objectStore(ATTACHMENT_STORE_NAME));
    } catch (error) {
      transaction.abort();
      reject(error);
      return;
    }
    if (request) {
      request.onsuccess = () => {
        result = request?.result;
      };
      request.onerror = () => reject(request?.error);
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(
        transaction.error ?? new Error("Attachment queue transaction aborted."),
      );
  });
}

async function digest(bytes: Blob) {
  const buffer = await bytes.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function mediaType(file: File) {
  if (file.type) return file.type.toLowerCase();
  const extension = file.name.split(".").pop()?.toLowerCase();
  return extension === "png"
    ? "image/png"
    : extension === "jpg" || extension === "jpeg"
      ? "image/jpeg"
      : extension === "webp"
        ? "image/webp"
        : "application/octet-stream";
}

async function packImage(file: File): Promise<{
  blob: Blob;
  mediaType: string;
  compressed: boolean;
}> {
  const type = mediaType(file);
  if (typeof CompressionStream === "undefined")
    return { blob: file, mediaType: type, compressed: false };
  try {
    const stream = file.stream().pipeThrough(new CompressionStream("gzip"));
    const packed = await new Response(stream).blob();
    if (packed.size < file.size)
      return { blob: packed, mediaType: type, compressed: true };
  } catch {
    /* Older installed browsers keep the identity wire format. */
  }
  return { blob: file, mediaType: type, compressed: false };
}

export async function createAttachmentUploadRecord(input: {
  itemId: string;
  file: File;
  position: number;
  caption?: string | null;
  requestId?: string;
}): Promise<AttachmentUploadRecord> {
  if (!isUuid(input.itemId)) throw new Error("Library item ID is invalid.");
  if (input.file.size > ATTACHMENT_UPLOAD_MAX_BYTES)
    throw new Error("This attachment is larger than 128 MiB.");
  if (!Number.isSafeInteger(input.position) || input.position < 0)
    throw new Error("Attachment position is invalid.");
  const requestId = input.requestId ?? createBrowserRequestId();
  if (!isUuid(requestId)) throw new Error("Upload request ID is invalid.");
  const originalType = mediaType(input.file);
  const packed = await packImage(input.file);
  const checksumSha256 = await digest(packed.blob);
  const originalChecksumSha256 = await digest(input.file);
  const originalReference = input.file.name.trim() || `${requestId}.bin`;
  const sourceKey = `upload:${requestId}`;
  const now = Date.now();
  return {
    requestId,
    itemId: input.itemId,
    sourceKey,
    originalReference: originalReference
      .replaceAll("\\", "/")
      .split("/")
      .pop()!,
    sourceMediaType: originalType || null,
    detectedMediaType: packed.mediaType,
    checksumSha256,
    byteSize: packed.blob.size,
    originalChecksumSha256,
    originalByteSize: input.file.size,
    position: input.position,
    caption: input.caption?.trim() || null,
    originalName: input.file.name,
    originalMediaType: originalType,
    // Gzip is reversible, so retaining the packed blob is sufficient for
    // retries; do not persist two full copies in IndexedDB.
    originalBlob: packed.compressed ? packed.blob : input.file,
    packedBlob: packed.blob,
    packedMediaType: packed.mediaType,
    packedByteSize: packed.blob.size,
    compressionApplied: packed.compressed,
    wireEncoding: packed.compressed ? "gzip" : "identity",
    createdAt: now,
    updatedAt: now,
    status: "pending",
    offset: 0,
  };
}

export async function enqueueAttachmentUpload(record: AttachmentUploadRecord) {
  const database = await openAttachmentDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(
        ATTACHMENT_STORE_NAME,
        "readwrite",
      );
      const store = transaction.objectStore(ATTACHMENT_STORE_NAME);
      const request = store.get(record.requestId);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const existing = request.result as AttachmentUploadRecord | undefined;
        if (
          existing &&
          (existing.itemId !== record.itemId ||
            existing.checksumSha256 !== record.checksumSha256 ||
            existing.byteSize !== record.byteSize)
        ) {
          transaction.abort();
          reject(
            new Error("This upload request already has a different file."),
          );
          return;
        }
        if (!existing) store.add(record);
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transaction.error ?? new Error("Attachment queue write aborted."),
        );
    });
  } finally {
    database.close();
  }
  return record;
}

export async function listAttachmentUploads(
  statuses: AttachmentUploadStatus[] = [
    "pending",
    "uploading",
    "failed",
    "conflict",
  ],
) {
  const database = await openAttachmentDatabase();
  try {
    const rows =
      (await idb<AttachmentUploadRecord[]>(database, "readonly", (store) =>
        store.getAll(),
      )) ?? [];
    return rows
      .filter((record) => statuses.includes(record.status))
      .sort((left, right) => left.createdAt - right.createdAt);
  } finally {
    database.close();
  }
}

export async function removeAttachmentUpload(requestId: string) {
  const database = await openAttachmentDatabase();
  try {
    await idb(database, "readwrite", (store) => store.delete(requestId));
  } finally {
    database.close();
  }
}

async function updateAttachmentUpload(
  requestId: string,
  update: (record: AttachmentUploadRecord) => AttachmentUploadRecord,
) {
  const database = await openAttachmentDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(
        ATTACHMENT_STORE_NAME,
        "readwrite",
      );
      const store = transaction.objectStore(ATTACHMENT_STORE_NAME);
      const request = store.get(requestId);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        if (request.result)
          store.put(update(request.result as AttachmentUploadRecord));
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export type AttachmentUploadTransport = {
  initialize: (
    record: AttachmentUploadRecord,
  ) => Promise<AttachmentUploadSession>;
  append: (
    record: AttachmentUploadRecord,
    session: AttachmentUploadSession,
    chunk: Blob,
    offset: number,
  ) => Promise<{ offset: number }>;
  finalize: (
    record: AttachmentUploadRecord,
    session: AttachmentUploadSession,
  ) => Promise<AttachmentUploadReceipt>;
};

let attachmentSyncInFlight: Promise<AttachmentUploadResult[]> | null = null;
const ATTACHMENT_SYNC_EVENT = "momentum:attachment-upload-enqueued";
export const ATTACHMENT_UPLOAD_SAVED_EVENT = "momentum:attachment-upload-saved";

/** Broadcast a durable receipt so open galleries can update without a route refresh. */
export function notifyAttachmentUploadSaved(result: AttachmentUploadResult) {
  if (
    typeof window === "undefined" ||
    result.status !== "saved" ||
    !result.receipt
  )
    return;
  window.dispatchEvent(
    new CustomEvent(ATTACHMENT_UPLOAD_SAVED_EVENT, {
      detail: result.receipt,
    }),
  );
}

export function notifyAttachmentUploadEnqueued() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(ATTACHMENT_SYNC_EVENT));
}

export function setAttachmentUploadsPaused(paused: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      "momentum:attachment-uploads-paused",
      String(paused),
    );
  } catch {
    /* optional device preference */
  }
}

function attachmentUploadsPaused() {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage.getItem("momentum:attachment-uploads-paused") ===
        "true" ||
      window.localStorage.getItem("momentum:offline-sync-paused") === "true"
    );
  } catch {
    return false;
  }
}

function defaultTransport(): AttachmentUploadTransport {
  return {
    async initialize(record) {
      const response = await fetch(
        `/api/library/${encodeURIComponent(record.itemId)}/attachments/uploads`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            requestId: record.requestId,
            sourceKey: record.sourceKey,
            originalReference: record.originalReference,
            sourceMediaType: record.sourceMediaType,
            detectedMediaType: record.detectedMediaType,
            checksumSha256: record.checksumSha256,
            byteSize: record.byteSize,
            originalChecksumSha256: record.originalChecksumSha256,
            originalByteSize: record.originalByteSize,
            wireEncoding: record.wireEncoding,
            position: record.position,
            caption: record.caption,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok || !body || typeof body !== "object")
        throw new Error("Momentum could not start this upload.");
      const value = body as Partial<AttachmentUploadSession>;
      if (
        !isUuid(value.uploadId) ||
        value.requestId !== record.requestId ||
        !Number.isSafeInteger(value.offset) ||
        !Number.isSafeInteger(value.chunkSize) ||
        typeof value.expiresAt !== "string"
      )
        throw new Error("Momentum returned an invalid upload session.");
      return value as AttachmentUploadSession;
    },
    async append(record, session, chunk, offset) {
      const response = await fetch(
        `/api/library/${encodeURIComponent(record.itemId)}/attachments/uploads/${encodeURIComponent(session.uploadId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Range": `bytes ${offset}-${offset + chunk.size - 1}/${record.byteSize}`,
            "X-Upload-Checksum": record.checksumSha256,
            "X-Upload-Request": record.requestId,
          },
          body: chunk,
        },
      );
      const body = (await response.json().catch(() => null)) as {
        offset?: unknown;
      } | null;
      if (!response.ok || !body || !Number.isSafeInteger(body.offset))
        throw new Error("Momentum could not continue this upload.");
      return { offset: body.offset as number };
    },
    async finalize(record, session) {
      const response = await fetch(
        `/api/library/${encodeURIComponent(record.itemId)}/attachments/uploads/${encodeURIComponent(session.uploadId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Upload-Request": record.requestId,
          },
          body: JSON.stringify({ checksumSha256: record.checksumSha256 }),
        },
      );
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok || !isAttachmentUploadReceipt(body))
        throw new Error("Momentum could not publish this attachment.");
      return body;
    },
  };
}

async function drainAttachmentUploads(
  transport = defaultTransport(),
): Promise<AttachmentUploadResult[]> {
  const results: AttachmentUploadResult[] = [];
  for (const queued of await listAttachmentUploads([
    "pending",
    "failed",
    "uploading",
  ])) {
    let record = queued;
    try {
      const session = await transport.initialize(record);
      record = {
        ...record,
        status: "uploading",
        uploadId: session.uploadId,
        offset: session.offset,
        updatedAt: Date.now(),
      };
      await updateAttachmentUpload(record.requestId, () => record);
      const chunkSize = Math.max(
        1,
        Math.min(session.chunkSize, ATTACHMENT_UPLOAD_CHUNK_BYTES),
      );
      let offset = Math.max(0, Math.min(record.offset, record.packedByteSize));
      while (offset < record.packedByteSize) {
        const chunk = record.packedBlob.slice(
          offset,
          Math.min(offset + chunkSize, record.packedByteSize),
        );
        const next = await transport.append(record, session, chunk, offset);
        if (next.offset <= offset || next.offset > record.packedByteSize)
          throw new Error("Upload writer returned an invalid offset.");
        offset = next.offset;
        record = { ...record, offset, updatedAt: Date.now() };
        await updateAttachmentUpload(record.requestId, () => record);
      }
      const receipt = await transport.finalize(record, session);
      await removeAttachmentUpload(record.requestId);
      const result = {
        status: "saved" as const,
        requestId: record.requestId,
        receipt,
      };
      results.push(result);
      notifyAttachmentUploadSaved(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upload failed.";
      await updateAttachmentUpload(record.requestId, (current) => ({
        ...current,
        status: "failed",
        lastError: message,
        updatedAt: Date.now(),
      })).catch(() => undefined);
      results.push({
        status: "deferred",
        requestId: record.requestId,
        message,
      });
    }
  }
  return results;
}

/** Serialize every foreground/background caller into one durable pump. */
export function syncAttachmentUploads(
  transport = defaultTransport(),
): Promise<AttachmentUploadResult[]> {
  if (
    attachmentUploadsPaused() ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  )
    return Promise.resolve([]);
  if (!attachmentSyncInFlight) {
    attachmentSyncInFlight = drainAttachmentUploads(transport).finally(() => {
      attachmentSyncInFlight = null;
    });
  }
  return attachmentSyncInFlight;
}

export { ATTACHMENT_SYNC_EVENT };
