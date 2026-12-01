"use client";

import { createBrowserRequestId } from "./browser-request-id";
import {
  fetchOfflineRestoreGeneration,
  readOfflineRestoreGeneration,
} from "./offline-restore-generation";

/**
 * Workspace quick capture is intentionally kept in its own database. The
 * Library and Task outboxes have already shipped database versions in the
 * wild; sharing their upgrade path would make an otherwise unrelated capture
 * change capable of blocking an older tab.
 */
export const WORKSPACE_CAPTURE_DATABASE_NAME =
  "momentum-workspace-capture-outbox";
export const WORKSPACE_CAPTURE_DATABASE_VERSION = 1;
export const WORKSPACE_CAPTURE_STORE_NAME = "captures";
const LINKED_CAPTURE_DATABASE_NAME = "momentum-linked-capture-outbox";

export type WorkspaceCaptureType = "project" | "quest" | "task";
type WorkspaceCaptureQueue = "legacy" | "linked";
export type WorkspaceCaptureStatus = "pending" | "conflict" | "rejected";

export type WorkspaceCaptureRecord = {
  requestId: string;
  originRequestId?: string;
  type: WorkspaceCaptureType;
  title: string;
  notes: string;
  projectId?: string;
  projectName?: string;
  addToThisWeek?: true;
  createdAt: number;
  status: WorkspaceCaptureStatus;
  lastError?: string;
  restoreGeneration?: string;
  restoreRequired?: boolean;
};

export type WorkspaceCaptureEntity = { id: string };

export type WorkspaceCaptureSubmitResult =
  | {
      status: "saved";
      requestId: string;
      record: WorkspaceCaptureRecord;
      entity: WorkspaceCaptureEntity;
      durable: boolean;
    }
  | {
      status: "deferred" | "conflict" | "rejected";
      requestId: string;
      record: WorkspaceCaptureRecord;
      message: string;
      durable: boolean;
    };

export type WorkspaceCaptureSyncResult = {
  acknowledged: Array<{
    record: WorkspaceCaptureRecord;
    entity: WorkspaceCaptureEntity;
  }>;
  conflicts: number;
  rejected: string[];
  deferred: string[];
  storageUnavailable: boolean;
};

type StoredWorkspaceCaptureRecord = WorkspaceCaptureRecord & {
  leaseOwner?: string;
  leaseUntil?: number;
};

type SendResult =
  | { status: "saved"; entity: WorkspaceCaptureEntity }
  | {
      status: "deferred" | "conflict" | "rejected";
      message: string;
      restoreRequired?: boolean;
    };

type EnqueueResult =
  | { record: StoredWorkspaceCaptureRecord; shouldSend: boolean }
  | { conflict: WorkspaceCaptureRecord; message: string };

const LEASE_MS = 15_000;
const requestOwner = createBrowserRequestId();
const syncInFlight = new Map<
  WorkspaceCaptureQueue,
  Promise<WorkspaceCaptureSyncResult>
>();

function databaseUnavailable() {
  return new Error("This browser does not support durable workspace capture.");
}

export function openWorkspaceCaptureDatabase(
  queue: WorkspaceCaptureQueue = "legacy",
): Promise<IDBDatabase> {
  if (typeof window === "undefined" || !("indexedDB" in window))
    return Promise.reject(databaseUnavailable());
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(
      // Earlier app versions omit the project from the request body.
      queue === "linked"
        ? LINKED_CAPTURE_DATABASE_NAME
        : WORKSPACE_CAPTURE_DATABASE_NAME,
      WORKSPACE_CAPTURE_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(WORKSPACE_CAPTURE_STORE_NAME)) {
        const store = database.createObjectStore(WORKSPACE_CAPTURE_STORE_NAME, {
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
      reject(
        request.error ?? new Error("Could not open workspace capture queue."),
      );
    request.onblocked = () =>
      reject(
        new Error("Workspace capture queue upgrade is blocked by another tab."),
      );
  });
}

function transactionError(transaction: IDBTransaction, fallback: string) {
  return transaction.error ?? new Error(fallback);
}

function withoutLease(
  record: StoredWorkspaceCaptureRecord,
): WorkspaceCaptureRecord {
  return {
    requestId: record.requestId,
    ...(record.originRequestId
      ? { originRequestId: record.originRequestId }
      : {}),
    type: record.type,
    title: record.title,
    notes: record.notes,
    ...(record.projectId ? { projectId: record.projectId } : {}),
    ...(record.projectName ? { projectName: record.projectName } : {}),
    ...(record.addToThisWeek ? { addToThisWeek: true } : {}),
    createdAt: record.createdAt,
    status: record.status,
    ...(record.lastError ? { lastError: record.lastError } : {}),
    ...(record.restoreGeneration
      ? { restoreGeneration: record.restoreGeneration }
      : {}),
    ...(record.restoreRequired ? { restoreRequired: true } : {}),
  };
}

function samePayload(
  left: Pick<
    WorkspaceCaptureRecord,
    "type" | "title" | "notes" | "projectId" | "addToThisWeek"
  >,
  right: Pick<
    WorkspaceCaptureRecord,
    "type" | "title" | "notes" | "projectId" | "addToThisWeek"
  >,
) {
  return (
    left.type === right.type &&
    left.title === right.title &&
    left.notes === right.notes &&
    left.projectId === right.projectId &&
    left.addToThisWeek === right.addToThisWeek
  );
}

async function readRecord(queue: WorkspaceCaptureQueue, requestId: string) {
  const database = await openWorkspaceCaptureDatabase(queue);
  try {
    return await new Promise<StoredWorkspaceCaptureRecord | undefined>(
      (resolve, reject) => {
        const transaction = database.transaction(
          WORKSPACE_CAPTURE_STORE_NAME,
          "readonly",
        );
        const request = transaction
          .objectStore(WORKSPACE_CAPTURE_STORE_NAME)
          .get(requestId);
        request.onsuccess = () =>
          resolve(request.result as StoredWorkspaceCaptureRecord | undefined);
        request.onerror = () => reject(request.error);
        transaction.onerror = () => reject(transaction.error);
      },
    );
  } finally {
    database.close();
  }
}

async function readAllRecords(queue: WorkspaceCaptureQueue) {
  const database = await openWorkspaceCaptureDatabase(queue);
  try {
    return await new Promise<StoredWorkspaceCaptureRecord[]>(
      (resolve, reject) => {
        const transaction = database.transaction(
          WORKSPACE_CAPTURE_STORE_NAME,
          "readonly",
        );
        const request = transaction
          .objectStore(WORKSPACE_CAPTURE_STORE_NAME)
          .getAll();
        request.onsuccess = () =>
          resolve(
            (request.result as StoredWorkspaceCaptureRecord[]).sort(
              (left, right) => left.createdAt - right.createdAt,
            ),
          );
        request.onerror = () => reject(request.error);
        transaction.onerror = () => reject(transaction.error);
      },
    );
  } finally {
    database.close();
  }
}

async function enqueue(
  queue: WorkspaceCaptureQueue,
  input: Omit<WorkspaceCaptureRecord, "createdAt" | "status">,
): Promise<EnqueueResult> {
  const database = await openWorkspaceCaptureDatabase(queue);
  try {
    return await new Promise<EnqueueResult>((resolve, reject) => {
      const transaction = database.transaction(
        WORKSPACE_CAPTURE_STORE_NAME,
        "readwrite",
      );
      const store = transaction.objectStore(WORKSPACE_CAPTURE_STORE_NAME);
      const read = store.get(input.requestId);
      let outcome: EnqueueResult | undefined;
      const processExisting = (
        existing: StoredWorkspaceCaptureRecord | undefined,
        directRequest = true,
      ) => {
        if (existing) {
          if (samePayload(existing, input)) {
            outcome = {
              record: existing,
              shouldSend: existing.status === "pending",
            };
            return;
          }
          if (existing.status !== "rejected") {
            outcome = {
              conflict: withoutLease(existing),
              message:
                "This workspace draft is already queued with different details.",
            };
            return;
          }
          const replacement: StoredWorkspaceCaptureRecord = {
            ...input,
            requestId: directRequest
              ? createBrowserRequestId()
              : input.requestId,
            originRequestId: existing.originRequestId ?? existing.requestId,
            createdAt: existing.createdAt,
            status: "pending",
          };
          store.put(replacement);
          store.delete(existing.requestId);
          outcome = { record: replacement, shouldSend: true };
          return;
        }
        const record: StoredWorkspaceCaptureRecord = {
          ...input,
          createdAt: Date.now(),
          status: "pending",
        };
        store.add(record);
        outcome = { record, shouldSend: true };
      };
      read.onsuccess = () => {
        const existing = read.result as
          StoredWorkspaceCaptureRecord | undefined;
        if (
          existing ||
          !input.originRequestId ||
          input.originRequestId === input.requestId
        ) {
          processExisting(existing);
          return;
        }
        const originRead = store.get(input.originRequestId);
        originRead.onsuccess = () =>
          processExisting(
            originRead.result as StoredWorkspaceCaptureRecord | undefined,
            false,
          );
        originRead.onerror = () => reject(originRead.error);
      };
      read.onerror = () => reject(read.error);
      transaction.oncomplete = () => {
        if (!outcome)
          reject(new Error("Workspace capture write did not complete."));
        else resolve(outcome);
      };
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transactionError(transaction, "Workspace capture write aborted."),
        );
    });
  } finally {
    database.close();
  }
}

async function updateIfLeased(
  queue: WorkspaceCaptureQueue,
  requestId: string,
  update: (
    record: StoredWorkspaceCaptureRecord,
  ) => StoredWorkspaceCaptureRecord | null,
  lease?: { owner: string; required: boolean },
) {
  const database = await openWorkspaceCaptureDatabase(queue);
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(
        WORKSPACE_CAPTURE_STORE_NAME,
        "readwrite",
      );
      const store = transaction.objectStore(WORKSPACE_CAPTURE_STORE_NAME);
      const read = store.get(requestId);
      let changed = false;
      read.onsuccess = () => {
        const current = read.result as StoredWorkspaceCaptureRecord | undefined;
        if (!current) {
          changed = false;
          return;
        }
        if (
          lease?.required &&
          (current.leaseOwner !== lease.owner ||
            (current.leaseUntil ?? 0) < Date.now())
        ) {
          changed = false;
          return;
        }
        const next = update(current);
        if (next) store.put(next);
        else store.delete(requestId);
        changed = true;
      };
      read.onerror = () => reject(read.error);
      transaction.oncomplete = () => resolve(changed);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transactionError(transaction, "Workspace capture update aborted."),
        );
    });
  } finally {
    database.close();
  }
}

async function claim(queue: WorkspaceCaptureQueue, requestId: string) {
  const database = await openWorkspaceCaptureDatabase(queue);
  try {
    return await new Promise<StoredWorkspaceCaptureRecord | null>(
      (resolve, reject) => {
        const transaction = database.transaction(
          WORKSPACE_CAPTURE_STORE_NAME,
          "readwrite",
        );
        const store = transaction.objectStore(WORKSPACE_CAPTURE_STORE_NAME);
        const read = store.get(requestId);
        let claimed: StoredWorkspaceCaptureRecord | null = null;
        read.onsuccess = () => {
          const current = read.result as
            StoredWorkspaceCaptureRecord | undefined;
          if (
            !current ||
            current.status !== "pending" ||
            (current.leaseUntil ?? 0) > Date.now()
          ) {
            return;
          }
          claimed = {
            ...current,
            leaseOwner: requestOwner,
            leaseUntil: Date.now() + LEASE_MS,
          };
          store.put(claimed);
        };
        read.onerror = () => reject(read.error);
        transaction.oncomplete = () => resolve(claimed);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () =>
          reject(
            transactionError(transaction, "Workspace capture claim aborted."),
          );
      },
    );
  } finally {
    database.close();
  }
}

async function send(
  queue: WorkspaceCaptureQueue,
  record: WorkspaceCaptureRecord,
): Promise<SendResult> {
  const endpoint = {
    project: "/api/projects",
    quest: "/api/quest-groups",
    task: "/api/tasks",
  }[record.type];
  const body =
    record.type === "project"
      ? {
          requestId: record.requestId,
          name: record.title,
          description: record.notes,
        }
      : {
          requestId: record.requestId,
          title: record.title,
          notes: record.notes,
          projectId: record.projectId,
          ...(record.addToThisWeek ? { addToThisWeek: true } : {}),
        };
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(record.restoreGeneration
          ? { "X-Momentum-Restore-Generation": record.restoreGeneration }
          : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return {
      status: "deferred",
      message: "Workspace could not be reached. Try again.",
    };
  }
  const payload = (await response.json().catch(() => null)) as
    | (Partial<Record<WorkspaceCaptureType, { id?: unknown }>> & {
        error?: unknown;
        restoreRequired?: unknown;
      })
    | null;
  const entity = payload?.[record.type];
  if (response.ok && entity && typeof entity.id === "string")
    return { status: "saved", entity: { id: entity.id } };
  if (response.ok)
    return {
      status: "deferred",
      message: "Workspace did not confirm this save. Try again.",
    };
  const message =
    typeof payload?.error === "string"
      ? payload.error
      : "Capture could not be saved.";
  if (
    response.status === 409 &&
    (queue === "legacy" || payload?.restoreRequired === true)
  )
    return {
      status: "conflict",
      message,
      restoreRequired: payload?.restoreRequired === true,
    };
  if (
    response.status === 408 ||
    response.status === 429 ||
    response.status >= 500
  )
    return { status: "deferred", message };
  return { status: "rejected", message };
}

async function attempt(
  queue: WorkspaceCaptureQueue,
  requestId: string,
): Promise<SendResult | null> {
  const record = await claim(queue, requestId);
  if (!record) return null;
  const result = await send(queue, withoutLease(record));
  if (result.status === "saved") {
    await updateIfLeased(queue, requestId, () => null, {
      owner: requestOwner,
      required: true,
    }).catch(() => undefined);
  } else if (result.status === "deferred") {
    await updateIfLeased(
      queue,
      requestId,
      (current) => ({
        ...current,
        leaseOwner: undefined,
        leaseUntil: undefined,
      }),
      { owner: requestOwner, required: true },
    ).catch(() => undefined);
  } else if (result.status === "conflict" || result.status === "rejected") {
    const status = result.status;
    await updateIfLeased(
      queue,
      requestId,
      (current) => ({
        ...current,
        status,
        lastError: result.message,
        ...(result.restoreRequired ? { restoreRequired: true } : {}),
        leaseOwner: undefined,
        leaseUntil: undefined,
      }),
      { owner: requestOwner, required: true },
    ).catch(() => undefined);
  }
  return result;
}

function deferredResult(record: WorkspaceCaptureRecord, message: string) {
  return {
    status: "deferred" as const,
    requestId: record.requestId,
    record,
    message,
    durable: true,
  };
}

export async function listWorkspaceCaptureOutbox(
  queue: WorkspaceCaptureQueue = "legacy",
) {
  return (await readAllRecords(queue)).map(withoutLease);
}

/** Refresh the restore fence only after the owner explicitly retries a parked item. */
export async function retryWorkspaceCaptureFromOutbox(
  requestId: string,
  queue: WorkspaceCaptureQueue = "legacy",
) {
  const record = await readRecord(queue, requestId);
  if (!record || record.status !== "conflict") return false;
  const current = await fetchOfflineRestoreGeneration();
  if (!current.available)
    throw new Error("Momentum could not read the current restore boundary.");
  const database = await openWorkspaceCaptureDatabase(queue);
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(
        WORKSPACE_CAPTURE_STORE_NAME,
        "readwrite",
      );
      transaction.objectStore(WORKSPACE_CAPTURE_STORE_NAME).put({
        ...record,
        status: "pending",
        lastError: undefined,
        restoreRequired: undefined,
        restoreGeneration: current.generation,
        leaseOwner: undefined,
        leaseUntil: undefined,
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transactionError(transaction, "Workspace capture retry aborted."),
        );
    });
  } finally {
    database.close();
  }
  return true;
}

export async function submitWorkspaceCapture(
  input: {
    requestId: string;
    originRequestId?: string;
    type: WorkspaceCaptureType;
    title: string;
    notes?: string;
    projectId?: string;
    projectName?: string;
    addToThisWeek?: true;
  },
  queue: WorkspaceCaptureQueue = "legacy",
): Promise<WorkspaceCaptureSubmitResult> {
  const existing = await readRecord(queue, input.requestId).catch(
    () => undefined,
  );
  const restoreGeneration =
    existing && existing.status !== "rejected"
      ? existing.restoreGeneration
      : await readOfflineRestoreGeneration({ refreshServer: true });
  const enqueueResult = await enqueue(queue, {
    requestId: input.requestId,
    originRequestId: input.originRequestId,
    type: input.type,
    title: input.title,
    notes: input.notes ?? "",
    projectId: input.projectId,
    projectName: input.projectName,
    addToThisWeek: input.addToThisWeek,
    ...(restoreGeneration ? { restoreGeneration } : {}),
  });
  if ("conflict" in enqueueResult)
    return {
      status: "conflict",
      requestId: enqueueResult.conflict.requestId,
      record: enqueueResult.conflict,
      message: enqueueResult.message,
      durable: true,
    };
  const record = withoutLease(enqueueResult.record);
  if (!enqueueResult.shouldSend) {
    return {
      status: record.status === "rejected" ? "rejected" : "conflict",
      requestId: record.requestId,
      record,
      message:
        record.lastError ??
        "This workspace draft needs review before it can be sent again.",
      durable: true,
    };
  }
  const result = await attempt(queue, record.requestId);
  if (!result)
    return deferredResult(
      record,
      "Workspace capture is syncing in another tab.",
    );
  if (result.status === "saved")
    return {
      status: "saved",
      requestId: record.requestId,
      record,
      entity: result.entity,
      durable: true,
    };
  if (result.status === "deferred")
    return deferredResult(record, result.message);
  const finalStatus: "conflict" | "rejected" =
    result.status === "conflict" ? "conflict" : "rejected";
  const updated = (await readRecord(queue, record.requestId).catch(
    () => undefined,
  )) ?? {
    ...record,
    status: finalStatus,
    lastError: result.message,
  };
  return {
    status: finalStatus,
    requestId: record.requestId,
    record: withoutLease(updated),
    message: result.message,
    durable: true,
  };
}

export async function syncWorkspaceCaptureOutbox(
  queue: WorkspaceCaptureQueue = "legacy",
): Promise<WorkspaceCaptureSyncResult> {
  const current = syncInFlight.get(queue);
  if (current) return current;
  const sync = (async () => {
    const result: WorkspaceCaptureSyncResult = {
      acknowledged: [],
      conflicts: 0,
      rejected: [],
      deferred: [],
      storageUnavailable: false,
    };
    let records: StoredWorkspaceCaptureRecord[];
    try {
      records = await readAllRecords(queue);
    } catch {
      result.storageUnavailable = true;
      return result;
    }
    for (const record of records.filter((item) => item.status === "pending")) {
      let response: SendResult | null;
      try {
        response = await attempt(queue, record.requestId);
      } catch {
        result.storageUnavailable = true;
        continue;
      }
      if (!response) continue;
      if (response.status === "saved") {
        result.acknowledged.push({
          record: withoutLease(record),
          entity: response.entity,
        });
      } else if (response.status === "conflict") result.conflicts += 1;
      else if (response.status === "rejected")
        result.rejected.push(record.requestId);
      else result.deferred.push(record.requestId);
    }
    return result;
  })().finally(() => {
    syncInFlight.delete(queue);
  });
  syncInFlight.set(queue, sync);
  return sync;
}

/** Remove only a row that is still rejected; never discard pending work. */
export async function discardRejectedWorkspaceCapture(
  requestId: string,
  queue: WorkspaceCaptureQueue = "legacy",
) {
  const database = await openWorkspaceCaptureDatabase(queue);
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(
        WORKSPACE_CAPTURE_STORE_NAME,
        "readwrite",
      );
      const store = transaction.objectStore(WORKSPACE_CAPTURE_STORE_NAME);
      const read = store.get(requestId);
      let removed = false;
      read.onsuccess = () => {
        const record = read.result as StoredWorkspaceCaptureRecord | undefined;
        if (record?.status === "rejected") {
          store.delete(requestId);
          removed = true;
        }
      };
      read.onerror = () => reject(read.error);
      transaction.oncomplete = () => resolve(removed);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transactionError(transaction, "Workspace capture discard aborted."),
        );
    });
  } finally {
    database.close();
  }
}
