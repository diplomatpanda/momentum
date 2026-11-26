"use client";

/**
 * A very small, browser-only outbox for capture requests.
 *
 * The server remains the source of truth. Records are removed only after the
 * idempotent Library endpoint acknowledges them, so a refresh or a temporary
 * network interruption cannot lose the user's exact draft.
 */

export type CaptureOutboxStatus = "pending" | "conflict" | "rejected";

export type CaptureOutboxRecord = {
  requestId: string;
  originRequestId?: string;
  text: string;
  context?: string;
  createdAt: number;
  status: CaptureOutboxStatus;
  lastError?: string;
};

export type CaptureOutboxSyncResult = {
  sent: number;
  conflicts: number;
  deferred: number;
};

export type LibraryCaptureAcknowledgement = {
  id: string;
  body: string;
  userComment: string | null;
  title: string;
  kind: "Note" | "Link";
  version: number;
};

export type CaptureDeliveryFailureKind =
  "network" | "temporary" | "malformed" | "conflict" | "rejected";

export class CaptureDeliveryError extends Error {
  queued = false;
  requestId?: string;
  constructor(
    readonly kind: CaptureDeliveryFailureKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CaptureDeliveryError";
  }
}

export class CaptureOutboxConflictError extends Error {
  constructor() {
    super("This capture draft already has a different queued payload.");
    this.name = "CaptureOutboxConflictError";
  }
}

export class CaptureOutboxRejectedError extends Error {
  constructor(
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "CaptureOutboxRejectedError";
  }
}

const DATABASE_NAME = "momentum-capture-outbox";
const DATABASE_VERSION = 1;
const STORE_NAME = "captures";

let syncInFlight: Promise<CaptureOutboxSyncResult> | null = null;

function databaseAvailable() {
  return typeof window !== "undefined" && "indexedDB" in window;
}

function openDatabase(): Promise<IDBDatabase> {
  if (!databaseAvailable()) {
    return Promise.reject(
      new Error("This browser does not support durable offline capture."),
    );
  }
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, {
          keyPath: "requestId",
        });
        store.createIndex("status", "status", { unique: false });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open capture outbox."));
  });
}

function transaction<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    let request: IDBRequest<T> | void;
    try {
      request = operation(store);
    } catch (error) {
      reject(error);
      return;
    }
    let result: T | undefined;
    if (request) request.onsuccess = () => (result = request.result);
    if (request) request.onerror = () => reject(request.error);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () =>
      reject(tx.error ?? new Error("Capture transaction aborted."));
  });
}

async function changeRecord(
  requestId: string,
  update: (
    current: CaptureOutboxRecord | undefined,
  ) => CaptureOutboxRecord | undefined,
) {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(requestId);
      request.onsuccess = () => {
        const previous = request.result as CaptureOutboxRecord | undefined;
        try {
          const next = update(previous);
          if (!next || next === previous) return;
          if (next.requestId === requestId) {
            store.put(next);
          } else {
            // add() rejects a collision and IndexedDB rolls both writes back.
            store.add(next);
            store.delete(requestId);
          }
        } catch (error) {
          reject(error);
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(tx.error ?? new Error("Capture transaction aborted."));
    });
  } finally {
    database.close();
  }
}

export function createCaptureRequestId() {
  const browserCrypto = globalThis.crypto;
  if (typeof browserCrypto.randomUUID === "function") {
    return browserCrypto.randomUUID();
  }
  // This fallback is only for older browsers; the API still receives a UUID.
  const bytes = new Uint8Array(16);
  browserCrypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function retryCaptureFromOutbox(requestId: string) {
  await changeRecord(requestId, (record) =>
    record?.status === "conflict"
      ? { ...record, status: "pending", lastError: undefined }
      : record,
  );
}

export async function removeCaptureFromOutbox(requestId: string) {
  const database = await openDatabase();
  await transaction(database, "readwrite", (store) => store.delete(requestId));
  database.close();
}

export async function markCaptureConflict(requestId: string, message: string) {
  await changeRecord(requestId, (record) =>
    record ? { ...record, status: "conflict", lastError: message } : undefined,
  );
}

export async function markCaptureRejected(requestId: string, message: string) {
  await changeRecord(requestId, (record) =>
    record ? { ...record, status: "rejected", lastError: message } : undefined,
  );
}

export async function listCaptureOutbox() {
  const database = await openDatabase();
  const records =
    (await transaction(database, "readonly", (store) => store.getAll())) ?? [];
  database.close();
  return (records as CaptureOutboxRecord[]).sort(
    (left, right) => left.createdAt - right.createdAt,
  );
}

function isLibraryCaptureAcknowledgement(
  value: unknown,
): value is LibraryCaptureAcknowledgement {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    row.id.trim().length > 0 &&
    typeof row.body === "string" &&
    row.body.length > 0 &&
    typeof row.title === "string" &&
    row.title.length > 0 &&
    (row.userComment === null || typeof row.userComment === "string") &&
    (row.kind === "Note" || row.kind === "Link") &&
    typeof row.version === "number" &&
    Number.isInteger(row.version) &&
    row.version > 0
  );
}

export async function deliverCapture(
  record: Pick<CaptureOutboxRecord, "requestId" | "text" | "context">,
): Promise<LibraryCaptureAcknowledgement> {
  let response: Response;
  try {
    response = await fetch("/api/library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: record.text,
        context: record.context,
        requestId: record.requestId,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new CaptureDeliveryError("network", "The Library is unavailable.");
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    if (response.ok)
      throw new CaptureDeliveryError(
        "malformed",
        "Library did not confirm this capture. Try again.",
        response.status,
      );
  }
  const message =
    payload &&
    typeof payload === "object" &&
    typeof (payload as Record<string, unknown>).error === "string"
      ? String((payload as Record<string, unknown>).error)
      : `Library returned ${response.status}.`;
  if (!response.ok) {
    if (response.status === 409)
      throw new CaptureDeliveryError("conflict", message, response.status);
    if (
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
    )
      throw new CaptureDeliveryError("temporary", message, response.status);
    throw new CaptureDeliveryError("rejected", message, response.status);
  }
  const item =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>).item
      : undefined;
  if (!isLibraryCaptureAcknowledgement(item))
    throw new CaptureDeliveryError(
      "malformed",
      "Library did not confirm this capture. Try again.",
      response.status,
    );
  return item;
}

export async function saveCaptureToLibrary(input: {
  requestId: string;
  originRequestId?: string;
  text: string;
  context?: string;
}): Promise<{
  item: LibraryCaptureAcknowledgement;
  requestId: string;
  durable: boolean;
}> {
  let requestId = input.requestId;
  let durable = false;
  let replacementRequired = false;
  try {
    await changeRecord(input.requestId, (previous) => {
      if (!previous)
        return { ...input, createdAt: Date.now(), status: "pending" };
      const sameDraft =
        previous.text === input.text && previous.context === input.context;
      if (previous.status !== "rejected") {
        if (!sameDraft) throw new CaptureOutboxConflictError();
        return previous;
      }
      if (sameDraft)
        throw new CaptureOutboxRejectedError(
          previous.lastError ?? "Edit this capture before trying again.",
          requestId,
        );
      replacementRequired = true;
      requestId = createCaptureRequestId();
      return {
        ...input,
        requestId,
        originRequestId: previous.originRequestId ?? previous.requestId,
        createdAt: previous.createdAt,
        status: "pending",
      };
    });
    durable = true;
  } catch (error) {
    if (
      error instanceof CaptureOutboxConflictError ||
      error instanceof CaptureOutboxRejectedError
    )
      throw error;
    if (replacementRequired) throw error;
    // IndexedDB is optional. The online HTTP path remains usable when it is
    // unavailable, but no caller may claim that a draft was queued.
  }

  try {
    const item = await deliverCapture({
      requestId,
      text: input.text,
      context: input.context,
    });
    if (durable) await removeCaptureFromOutbox(requestId);
    return { item, requestId, durable };
  } catch (error) {
    if (error instanceof CaptureDeliveryError) {
      error.requestId = requestId;
      error.queued = durable;
      if (durable && error.kind === "conflict")
        await markCaptureConflict(
          requestId,
          "The server already has a different capture for this request.",
        ).catch(() => undefined);
      if (durable && error.kind === "rejected") {
        await markCaptureRejected(requestId, error.message).catch(
          () => undefined,
        );
        throw new CaptureOutboxRejectedError(error.message, requestId);
      }
    }
    throw error;
  }
}

export async function syncCaptureOutbox(): Promise<CaptureOutboxSyncResult> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    let sent = 0;
    let conflicts = 0;
    let deferred = 0;
    let records: CaptureOutboxRecord[];
    try {
      records = await listCaptureOutbox();
    } catch {
      return { sent, conflicts, deferred };
    }
    for (const record of records.filter((item) => item.status === "pending")) {
      try {
        await deliverCapture(record);
        await removeCaptureFromOutbox(record.requestId);
        sent += 1;
      } catch (error) {
        if (
          error instanceof CaptureDeliveryError &&
          error.kind === "conflict"
        ) {
          await markCaptureConflict(
            record.requestId,
            "The server already has a different capture for this request.",
          );
          conflicts += 1;
        } else if (
          error instanceof CaptureDeliveryError &&
          error.kind === "rejected"
        ) {
          await markCaptureRejected(
            record.requestId,
            error.message || "The server rejected this capture.",
          );
          deferred += 1;
        } else {
          // Network, temporary, malformed, and local storage failures leave
          // the original pending request intact for a later replay.
          deferred += 1;
        }
      }
    }
    return { sent, conflicts, deferred };
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}
