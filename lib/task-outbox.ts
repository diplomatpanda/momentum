"use client";

import { createBrowserRequestId } from "./browser-request-id";
import { openCaptureDatabase, TASKS_STORE_NAME } from "./capture-storage";

export type TaskOutboxStatus = "pending" | "conflict" | "rejected";

export type TaskOutboxRecord = {
  requestId: string;
  originRequestId?: string;
  title: string;
  notes?: string;
  createdAt: number;
  status: TaskOutboxStatus;
  lastError?: string;
};

export type TaskReceipt = {
  id: string;
  title: string;
  notes: string;
  version: number;
};

export type TaskSubmitResult =
  | { status: "saved"; task: TaskReceipt; durable: boolean; requestId: string }
  | {
      status: "deferred" | "conflict" | "rejected";
      message: string;
      durable: boolean;
      requestId: string;
    };

const STORE_NAME = TASKS_STORE_NAME;
const openDatabase = openCaptureDatabase;
let syncInFlight: Promise<ReturnType<typeof createSyncResult>> | null = null;

function createSyncResult() {
  return {
    acknowledged: [] as { record: TaskOutboxRecord; task: TaskReceipt }[],
    conflicts: 0,
    rejected: [] as string[],
    deferred: [] as string[],
    storageUnavailable: false,
  };
}

async function readAll(): Promise<TaskOutboxRecord[]> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database
        .transaction(STORE_NAME, "readonly")
        .objectStore(STORE_NAME)
        .getAll();
      request.onsuccess = () =>
        resolve(
          (request.result as TaskOutboxRecord[]).sort(
            (a, b) => a.createdAt - b.createdAt,
          ),
        );
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function put(record: TaskOutboxRecord) {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const request = transaction.objectStore(STORE_NAME).put(record);
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Task queue write aborted."));
    });
  } finally {
    database.close();
  }
}

async function remove(requestId: string) {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const request = transaction.objectStore(STORE_NAME).delete(requestId);
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Task queue delete aborted."));
    });
  } finally {
    database.close();
  }
}

async function replaceRejected(
  previousRequestId: string,
  record: TaskOutboxRecord,
) {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      store.put(record);
      store.delete(previousRequestId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transaction.error ?? new Error("Task queue replacement aborted."),
        );
    });
  } finally {
    database.close();
  }
}

async function send(record: TaskOutboxRecord) {
  let response: Response;
  try {
    response = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: record.requestId,
        title: record.title,
        notes: record.notes,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return {
      status: "deferred" as const,
      message: "Tasks could not be reached. Try again.",
    };
  }
  const body = (await response.json().catch(() => null)) as {
    task?: Partial<TaskReceipt>;
    error?: unknown;
  } | null;
  if (
    response.ok &&
    body?.task &&
    typeof body.task.id === "string" &&
    typeof body.task.title === "string" &&
    typeof body.task.notes === "string" &&
    typeof body.task.version === "number"
  ) {
    return { status: "saved" as const, task: body.task as TaskReceipt };
  }
  if (response.ok)
    return {
      status: "deferred" as const,
      message: "Tasks did not confirm this save. Try again.",
    };
  const message =
    typeof body?.error === "string" ? body.error : "Task could not be saved.";
  if (response.status === 409) return { status: "conflict" as const, message };
  return {
    status:
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
        ? ("deferred" as const)
        : ("rejected" as const),
    message,
  };
}

export async function listTaskOutbox() {
  return readAll();
}

export async function submitTaskCapture(input: {
  requestId: string;
  originRequestId?: string;
  title: string;
  notes?: string;
}): Promise<TaskSubmitResult> {
  let request = input;
  let replacedRequestId: string | null = null;
  const existing = (await readAll()).find(
    (item) => item.requestId === input.requestId,
  );
  if (
    existing &&
    (existing.title !== input.title || existing.notes !== input.notes)
  ) {
    if (existing.status === "rejected") {
      request = {
        ...input,
        requestId: createBrowserRequestId(),
        originRequestId: existing.requestId,
      };
      replacedRequestId = existing.requestId;
    } else {
      return {
        status: "conflict",
        message: "This task draft is already queued with different text.",
        durable: true,
        requestId: existing.requestId,
      };
    }
  }
  const record: TaskOutboxRecord = {
    ...request,
    createdAt: existing?.createdAt ?? Date.now(),
    status: "pending",
  };
  if (replacedRequestId) await replaceRejected(replacedRequestId, record);
  else await put(record);
  const response = await send(record);
  if (response.status === "saved") {
    await remove(record.requestId).catch(() => undefined);
    return { ...response, durable: true, requestId: record.requestId };
  }
  if (response.status === "conflict" || response.status === "rejected")
    await put({
      ...record,
      status: response.status,
      lastError: response.message,
    });
  return { ...response, durable: true, requestId: record.requestId };
}

export async function syncTaskOutbox() {
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    const result = createSyncResult();
    let records: TaskOutboxRecord[];
    try {
      records = await readAll();
    } catch {
      result.storageUnavailable = true;
      return result;
    }
    for (const record of records.filter((item) => item.status === "pending")) {
      const response = await send(record);
      if (response.status === "saved") {
        result.acknowledged.push({ record, task: response.task });
        await remove(record.requestId).catch(() => undefined);
      } else if (response.status === "conflict") {
        result.conflicts += 1;
        await put({
          ...record,
          status: "conflict",
          lastError: response.message,
        }).catch(() => undefined);
      } else if (response.status === "rejected") {
        result.rejected.push(record.requestId);
        await put({
          ...record,
          status: "rejected",
          lastError: response.message,
        }).catch(() => undefined);
      } else result.deferred.push(record.requestId);
    }
    return result;
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

export async function retryTaskFromOutbox(requestId: string) {
  const record = (await readAll()).find((item) => item.requestId === requestId);
  if (!record) return false;
  await put({ ...record, status: "pending", lastError: undefined });
  return true;
}
