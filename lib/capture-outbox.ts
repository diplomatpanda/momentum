"use client";

import type { CaptureKind, LibraryContentKind } from "./library-kinds";
import { createBrowserRequestId } from "./browser-request-id";
import { CAPTURES_STORE_NAME, openCaptureDatabase } from "./capture-storage";
import {
  fetchOfflineRestoreGeneration,
  readOfflineRestoreGeneration,
} from "./offline-restore-generation";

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
  kind?: CaptureKind;
  quickCapture?: true;
  createdAt: number;
  status: CaptureOutboxStatus;
  lastError?: string;
  restoreGeneration?: string;
  restoreRequired?: boolean;
};

type CaptureRequest = Pick<
  CaptureOutboxRecord,
  "requestId" | "originRequestId" | "text" | "context" | "kind" | "quickCapture"
> & { restoreGeneration?: string };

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
  | {
      status: "conflict" | "deferred" | "rejected";
      message: string;
      restoreRequired?: boolean;
    };

export type CaptureSubmitResult = CaptureResponse & {
  durable: boolean;
  requestId: string;
};

function isLibraryCaptureAcknowledgement(
  value: unknown,
): value is CaptureLibraryItem {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    row.id.trim().length > 0 &&
    typeof row.body === "string" &&
    row.body.length > 0 &&
    (row.userComment === null || typeof row.userComment === "string") &&
    typeof row.title === "string" &&
    row.title.length > 0 &&
    (row.kind === "Note" || row.kind === "Link" || row.kind === "Review") &&
    typeof row.version === "number" &&
    Number.isSafeInteger(row.version) &&
    row.version > 0
  );
}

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

export class CaptureArchiveConflictError extends Error {
  constructor() {
    super("This capture changed elsewhere.");
    this.name = "CaptureArchiveConflictError";
  }
}

const STORE_NAME = CAPTURES_STORE_NAME;

let syncInFlight: Promise<CaptureOutboxSyncResult> | null = null;

const openDatabase = openCaptureDatabase;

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
  ) => CaptureOutboxRecord | null | undefined,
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
          if (next === null) {
            store.delete(requestId);
            return;
          }
          if (!next || next === previous) return;
          if (next.requestId === requestId) store.put(next);
          else {
            // Add before deleting so a collision rolls back the whole update.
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

export { createBrowserRequestId as createCaptureRequestId } from "./browser-request-id";

export async function enqueueCapture(record: CaptureRequest) {
  const restoreGeneration = await readOfflineRestoreGeneration().catch(
    () => undefined,
  );
  await changeRecord(record.requestId, (existing) => {
    if (
      existing &&
      (existing.text !== record.text ||
        existing.context !== record.context ||
        existing.kind !== record.kind)
    )
      throw new CaptureOutboxConflictError();
    return (
      existing ?? {
        ...record,
        ...(restoreGeneration ? { restoreGeneration } : {}),
        createdAt: Date.now(),
        status: "pending",
      }
    );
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

type RejectedReplacementResult = "replaced" | "same" | "conflict";

async function replaceRejectedCapture(
  requestId: string,
  replacement: CaptureRequest,
): Promise<RejectedReplacementResult> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const read = store.get(requestId);
      let result: RejectedReplacementResult = "conflict";
      read.onsuccess = () => {
        const previous = read.result as CaptureOutboxRecord | undefined;
        if (!previous || previous.status !== "rejected") return;
        const sameDraft =
          previous.text === replacement.text &&
          previous.context === replacement.context &&
          previous.kind === replacement.kind;
        if (sameDraft) {
          result = "same";
          return;
        }
        store.add({
          ...replacement,
          originRequestId: previous.originRequestId ?? previous.requestId,
          createdAt: previous.createdAt,
          status: "pending",
        });
        store.delete(requestId);
        result = "replaced";
      };
      read.onerror = () => reject(read.error);
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Capture transaction aborted."));
    });
  } finally {
    database.close();
  }
}

export async function retryCaptureFromOutbox(requestId: string) {
  const current = await fetchOfflineRestoreGeneration();
  if (!current.available)
    throw new Error("Momentum could not read the current restore boundary.");
  await changeRecord(requestId, (record) =>
    record?.status === "conflict"
      ? {
          ...record,
          status: "pending",
          lastError: undefined,
          restoreRequired: undefined,
          restoreGeneration: current.generation,
        }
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

export async function discardRejectedCapture(requestId: string) {
  await changeRecord(requestId, (record) =>
    record?.status === "rejected" ? null : record,
  );
}

async function markCaptureConflict(
  requestId: string,
  restoreRequired = false,
  message = "The server already has a different capture for this request.",
) {
  await changeRecord(requestId, (record) =>
    record
      ? {
          ...record,
          status: "conflict",
          lastError: message,
          ...(restoreRequired ? { restoreRequired: true } : {}),
        }
      : undefined,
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
      headers: {
        "Content-Type": "application/json",
        ...(record.restoreGeneration
          ? { "X-Momentum-Restore-Generation": record.restoreGeneration }
          : {}),
      },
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
    restoreRequired?: unknown;
  } | null;
  if (response.ok) {
    if (
      (response.status === 200 || response.status === 201) &&
      isLibraryCaptureAcknowledgement(body?.item)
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
  if (response.status === 409)
    return {
      status: "conflict",
      message,
      restoreRequired: body?.restoreRequired === true,
    };
  const retryable =
    response.status === 408 ||
    response.status === 429 ||
    response.status >= 500;
  return { status: retryable ? "deferred" : "rejected", message };
}

export async function submitCapture(
  record: CaptureRequest,
): Promise<CaptureSubmitResult> {
  let request = record;
  let durable = false;
  try {
    const existing = await getCaptureOutboxRecord(request.requestId);
    if (existing && existing.status !== "rejected")
      request = { ...request, restoreGeneration: existing.restoreGeneration };
    else if (!existing) {
      const restoreGeneration = await readOfflineRestoreGeneration({
        refreshServer: true,
      });
      if (restoreGeneration) request = { ...request, restoreGeneration };
    }
    if (
      existing?.status === "rejected" &&
      existing.text === request.text &&
      existing.context === request.context &&
      existing.kind === request.kind
    )
      return {
        status: "rejected" as const,
        message:
          existing.lastError ??
          "The Library rejected this capture. Edit the draft and try again.",
        durable: true,
        requestId: existing.requestId,
      };
    if (existing?.status === "rejected") {
      const restoreGeneration = await readOfflineRestoreGeneration({
        refreshServer: true,
      });
      request = {
        ...request,
        requestId: createBrowserRequestId(),
        originRequestId: existing.originRequestId ?? existing.requestId,
        ...(restoreGeneration ? { restoreGeneration } : {}),
      };
      const replacement = await replaceRejectedCapture(
        existing.requestId,
        request,
      );
      if (replacement === "same")
        return {
          status: "rejected" as const,
          message:
            existing.lastError ??
            "The Library rejected this capture. Edit the draft and try again.",
          durable: true,
          requestId: existing.requestId,
        };
      if (replacement !== "replaced") throw new CaptureOutboxConflictError();
    } else if (
      request.originRequestId &&
      request.originRequestId !== request.requestId
    ) {
      const origin = await getCaptureOutboxRecord(request.originRequestId);
      if (origin?.status === "rejected") {
        const sameDraft =
          origin.text === request.text &&
          origin.context === request.context &&
          origin.kind === request.kind;
        if (sameDraft)
          return {
            status: "rejected" as const,
            message:
              origin.lastError ??
              "The Library rejected this capture. Edit the draft and try again.",
            durable: true,
            requestId: origin.requestId,
          };
        const replacement = await replaceRejectedCapture(
          request.originRequestId,
          request,
        );
        if (replacement !== "replaced") throw new CaptureOutboxConflictError();
      } else if (origin) {
        throw new CaptureOutboxConflictError();
      } else {
        await enqueueCapture(request);
      }
    } else {
      await enqueueCapture(request);
    }
    durable = true;
  } catch (error) {
    if (error instanceof CaptureOutboxConflictError) throw error;
  }
  if (!durable && record.quickCapture)
    return {
      status: "deferred",
      durable: false,
      requestId: record.requestId,
      message:
        "This browser could not queue the capture. Your draft is still open.",
    };
  const response = await sendCapture(request);
  if (durable && response.status === "saved") {
    await discardCaptureFromOutbox(request.requestId).catch(() => undefined);
  } else if (durable && response.status === "conflict") {
    await markCaptureConflict(
      request.requestId,
      response.restoreRequired,
      response.message,
    ).catch(() => undefined);
  } else if (durable && response.status === "rejected") {
    await markCaptureRejected(request.requestId, response.message).catch(
      () => undefined,
    );
  }
  return { ...response, durable, requestId: request.requestId };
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
          await markCaptureConflict(
            record.requestId,
            response.restoreRequired,
            response.message,
          );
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

/**
 * Archive a saved capture using its current version. A concurrent archive is
 * considered success when the server confirms that the item is already
 * archived; every other failed response remains an Undo failure for the UI.
 */
export async function archiveCapture(id: string, version = 1): Promise<void> {
  const response = await fetch(`/api/library/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version, status: "archived" }),
  });
  if (response.ok) return;
  if (response.status === 409) {
    const payload = (await response.json().catch(() => ({}))) as {
      item?: { status?: string };
    };
    if (payload.item?.status === "archived") return;
    throw new CaptureArchiveConflictError();
  }
  throw new Error("Capture could not be undone.");
}
