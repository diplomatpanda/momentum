"use client";

import type { CaptureKind, LibraryContentKind } from "./library-kinds";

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
  text: string;
  context?: string;
  kind?: CaptureKind;
  createdAt: number;
  status: CaptureOutboxStatus;
  lastError?: string;
};

type CaptureRequest = Pick<
  CaptureOutboxRecord,
  "requestId" | "text" | "context" | "kind"
>;

export type CaptureLibraryItem = {
  id: string;
  body: string;
  userComment: string | null;
  title: string;
  kind: LibraryContentKind;
  version: number;
};

type CaptureResponse =
  | { status: "saved"; item: CaptureLibraryItem }
  | { status: "conflict" | "deferred" | "rejected"; message: string };

export type CaptureOutboxSyncResult = {
  acknowledged: { record: CaptureOutboxRecord; item: CaptureLibraryItem }[];
  conflicts: number;
  rejected: string[];
  deferred: string[];
  storageUnavailable: boolean;
};

export const queuedCaptureNotice =
  "Queued on this device. Will save when connected.";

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
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open capture outbox."));
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error("Capture storage is blocked."));
    };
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

export { createBrowserRequestId as createCaptureRequestId } from "./browser-request-id";

export async function enqueueCapture(record: CaptureRequest) {
  await changeRecord(record.requestId, (existing) => {
    if (
      existing &&
      (existing.text !== record.text ||
        existing.context !== record.context ||
        existing.kind !== record.kind)
    )
      throw new CaptureOutboxConflictError();
    return existing ?? { ...record, createdAt: Date.now(), status: "pending" };
  });
}

async function getCaptureOutboxRecord(requestId: string) {
  const database = await openDatabase();
  try {
    return (
      (await transaction<CaptureOutboxRecord | undefined>(
        database,
        "readonly",
        (store) => store.get(requestId),
      )) ?? undefined
    );
  } finally {
    database.close();
  }
}

export async function retryCaptureFromOutbox(requestId: string) {
  await changeRecord(requestId, (record) =>
    record?.status === "conflict"
      ? { ...record, status: "pending", lastError: undefined }
      : record,
  );
}

export async function discardCaptureFromOutbox(requestId: string) {
  const database = await openDatabase();
  try {
    await transaction(database, "readwrite", (store) =>
      store.delete(requestId),
    );
  } finally {
    database.close();
  }
}

async function markCaptureConflict(requestId: string) {
  const message =
    "The server already has a different capture for this request.";
  await changeRecord(requestId, (record) =>
    record ? { ...record, status: "conflict", lastError: message } : undefined,
  );
}

async function markCaptureRejected(requestId: string, message: string) {
  await changeRecord(requestId, (record) =>
    record ? { ...record, status: "rejected", lastError: message } : undefined,
  );
}

export async function listCaptureOutbox() {
  const database = await openDatabase();
  try {
    const records =
      (await transaction<CaptureOutboxRecord[]>(database, "readonly", (store) =>
        store.getAll(),
      )) ?? [];
    return records
      .map((record): CaptureOutboxRecord => ({
        ...record,
        // Records written by the original M10 client had no rejected state.
        // Treat absent/unknown values as pending so they remain recoverable.
        status:
          record.status === "conflict" || record.status === "rejected"
            ? record.status
            : ("pending" as const),
      }))
      .sort((left, right) => left.createdAt - right.createdAt);
  } finally {
    database.close();
  }
}

async function sendCapture(record: CaptureRequest): Promise<CaptureResponse> {
  let response: Response;
  try {
    response = await fetch("/api/library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: record.requestId,
        text: record.text,
        context: record.context,
        kind: record.kind,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return {
      status: "deferred",
      message: "Library could not be reached. Try again.",
    };
  }
  const body = (await response.json().catch(() => null)) as {
    item?: CaptureLibraryItem;
    error?: unknown;
  } | null;
  if (response.ok) {
    if (
      (response.status === 200 || response.status === 201) &&
      typeof body?.item?.id === "string" &&
      body.item.id.trim()
    ) {
      return { status: "saved", item: body.item };
    }
    return {
      status: "deferred",
      message: "Library did not confirm this capture. Try again.",
    };
  }
  const message =
    typeof body?.error === "string"
      ? body.error
      : "Capture could not be saved.";
  if (response.status === 409) return { status: "conflict", message };
  const retryable =
    response.status === 408 ||
    response.status === 429 ||
    response.status >= 500;
  return { status: retryable ? "deferred" : "rejected", message };
}

export async function submitCapture(record: CaptureRequest) {
  let durable = false;
  try {
    const existing = await getCaptureOutboxRecord(record.requestId);
    if (
      existing?.status === "rejected" &&
      existing.text === record.text &&
      existing.context === record.context &&
      existing.kind === record.kind
    )
      return {
        status: "rejected" as const,
        message:
          existing.lastError ??
          "The Library rejected this capture. Edit the draft and try again.",
        durable: true,
      };
    await enqueueCapture(record);
    durable = true;
  } catch (error) {
    if (error instanceof CaptureOutboxConflictError) throw error;
  }
  const response = await sendCapture(record);
  if (durable && response.status === "saved") {
    await discardCaptureFromOutbox(record.requestId).catch(() => undefined);
  } else if (durable && response.status === "conflict") {
    await markCaptureConflict(record.requestId).catch(() => undefined);
  } else if (durable && response.status === "rejected") {
    await markCaptureRejected(record.requestId, response.message).catch(
      () => undefined,
    );
  }
  return { ...response, durable };
}

export function syncCaptureOutbox(): Promise<CaptureOutboxSyncResult> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    const result: CaptureOutboxSyncResult = {
      acknowledged: [],
      conflicts: 0,
      rejected: [],
      deferred: [],
      storageUnavailable: false,
    };
    let records: CaptureOutboxRecord[];
    try {
      records = await listCaptureOutbox();
    } catch {
      result.storageUnavailable = true;
      return result;
    }
    for (const record of records.filter((item) => item.status === "pending")) {
      const response = await sendCapture(record);
      try {
        if (response.status === "saved") {
          result.acknowledged.push({ record, item: response.item });
          await discardCaptureFromOutbox(record.requestId);
        } else if (response.status === "conflict") {
          await markCaptureConflict(record.requestId);
          result.conflicts += 1;
        } else if (response.status === "rejected") {
          await markCaptureRejected(record.requestId, response.message);
          result.rejected.push(record.requestId);
        } else {
          result.deferred.push(record.requestId);
        }
      } catch {
        result.storageUnavailable = true;
      }
    }
    return result;
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}
