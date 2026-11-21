"use client";

/**
 * A very small, browser-only outbox for capture requests.
 *
 * The server remains the source of truth. Records are removed only after the
 * idempotent Library endpoint acknowledges them, so a refresh or a temporary
 * network interruption cannot lose the user's exact draft.
 */

export type CaptureOutboxStatus = "pending" | "conflict";

export type CaptureOutboxRecord = {
  requestId: string;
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

export class CaptureOutboxConflictError extends Error {
  constructor() {
    super("This capture draft already has a different queued payload.");
    this.name = "CaptureOutboxConflictError";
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
          if (next && next !== previous) store.put(next);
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

export async function enqueueCapture(
  record: Pick<CaptureOutboxRecord, "requestId" | "text" | "context">,
) {
  await changeRecord(record.requestId, (existing) => {
    if (
      existing &&
      (existing.text !== record.text || existing.context !== record.context)
    )
      throw new CaptureOutboxConflictError();
    return existing ?? { ...record, createdAt: Date.now(), status: "pending" };
  });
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

export async function listCaptureOutbox() {
  const database = await openDatabase();
  const records =
    (await transaction(database, "readonly", (store) => store.getAll())) ?? [];
  database.close();
  return (records as CaptureOutboxRecord[]).sort(
    (left, right) => left.createdAt - right.createdAt,
  );
}

async function sendRecord(record: CaptureOutboxRecord) {
  const response = await fetch("/api/library", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: record.text,
      context: record.context,
      requestId: record.requestId,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.ok) return "sent" as const;
  if (response.status === 409) return "conflict" as const;
  throw new Error(`Library returned ${response.status}.`);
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
        const outcome = await sendRecord(record);
        if (outcome === "sent") {
          await removeCaptureFromOutbox(record.requestId);
          sent += 1;
        } else {
          await markCaptureConflict(
            record.requestId,
            "The server already has a different capture for this request.",
          );
          conflicts += 1;
        }
      } catch {
        deferred += 1;
      }
    }
    return { sent, conflicts, deferred };
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}
