"use client";

import {
  isOfflineSnapshotPayload,
  isStoredOfflineSnapshot,
  OFFLINE_SNAPSHOT_MAX_BYTES,
  type OfflineSnapshotKind,
  type OfflineSnapshotPayload,
  type StoredOfflineSnapshot,
} from "./offline-snapshot-contract";

const DATABASE_NAME = "momentum-offline-snapshots";
const DATABASE_VERSION = 1;
const STORE_NAME = "snapshots";
const operationTokens = new Map<string, number>();

export class OfflineSnapshotClientError extends Error {
  readonly name = "OfflineSnapshotClientError";
}

function storageAvailable() {
  return typeof window !== "undefined" && "indexedDB" in window;
}
function key(kind: OfflineSnapshotKind, id: string) {
  return `${kind}:${id}`;
}
function nextOperation(operationKey: string) {
  const token = (operationTokens.get(operationKey) ?? 0) + 1;
  operationTokens.set(operationKey, token);
  return token;
}
function operationIsCurrent(operationKey: string, token: number) {
  return operationTokens.get(operationKey) === token;
}

function openDatabase(): Promise<IDBDatabase> {
  if (!storageAvailable())
    return Promise.reject(
      new OfflineSnapshotClientError(
        "This browser does not support offline project copies.",
      ),
    );
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(
        new OfflineSnapshotClientError(
          "Offline project copies are unavailable on this device.",
        ),
      );
    request.onblocked = () =>
      reject(
        new OfflineSnapshotClientError(
          "Close another Momentum tab before using offline project copies.",
        ),
      );
  });
}

function transaction<T>(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    let request: IDBRequest<T> | void;
    let result: T | undefined;
    const tx = database.transaction(STORE_NAME, mode);
    try {
      request = operation(tx.objectStore(STORE_NAME));
    } catch (error) {
      reject(error);
      return;
    }
    if (request) {
      request.onsuccess = () => (result = request.result);
      request.onerror = () => reject(request.error);
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () =>
      reject(tx.error ?? new Error("Snapshot transaction aborted."));
  });
}

async function readRecord(
  kind: OfflineSnapshotKind,
  id: string,
  observedVersion?: number,
): Promise<StoredOfflineSnapshot | null> {
  const database = await openDatabase();
  try {
    const result = await transaction<unknown>(
      database,
      "readwrite",
      (store) => {
        const request = store.get(key(kind, id));
        request.addEventListener("success", () => {
          const pinned = request.result;
          if (!pinned) return;
          if (!isStoredOfflineSnapshot(pinned)) {
            store.delete(key(kind, id));
            return;
          }
          const saved =
            kind === "quest"
              ? pinned.selectedQuest?.version
              : pinned.project?.version;
          if (
            observedVersion !== undefined &&
            saved !== undefined &&
            observedVersion > Math.max(saved, pinned.knownSourceVersion ?? 0)
          ) {
            pinned.knownSourceVersion = observedVersion;
            store.put({ ...pinned, key: key(kind, id) });
          }
        });
        return request;
      },
    );
    return isStoredOfflineSnapshot(result) ? result : null;
  } finally {
    database.close();
  }
}

export async function getOfflineSnapshot(
  kind: OfflineSnapshotKind,
  id: string,
  observedVersion?: number,
) {
  return readRecord(kind, id, observedVersion);
}

export async function listOfflineSnapshots() {
  const database = await openDatabase();
  try {
    const values =
      (await transaction<unknown[]>(database, "readwrite", (store) => {
        const request = store.getAll();
        request.addEventListener("success", () => {
          for (const value of request.result) {
            if (
              !isStoredOfflineSnapshot(value) &&
              value &&
              typeof value === "object" &&
              "key" in value
            ) {
              const invalidKey = (value as { key?: unknown }).key;
              if (typeof invalidKey === "string") store.delete(invalidKey);
            }
          }
        });
        return request;
      })) ?? [];
    return values
      .filter(isStoredOfflineSnapshot)
      .sort((a, b) => b.capturedAt - a.capturedAt);
  } finally {
    database.close();
  }
}

async function fetchSnapshot(
  kind: OfflineSnapshotKind,
  id: string,
): Promise<OfflineSnapshotPayload> {
  if (typeof navigator !== "undefined" && navigator.onLine === false)
    throw new OfflineSnapshotClientError(
      "Connect to Momentum before pinning or refreshing an offline copy.",
    );
  let response: Response;
  try {
    response = await fetch(`/api/offline-snapshots/${kind}/${id}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new OfflineSnapshotClientError(
      "Momentum could not validate this copy. Connect and try again.",
    );
  }
  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const error =
      body &&
      typeof body === "object" &&
      typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : "Momentum could not validate this copy.";
    throw new OfflineSnapshotClientError(error);
  }
  if (!isOfflineSnapshotPayload(body) || body.kind !== kind || body.id !== id)
    throw new OfflineSnapshotClientError(
      "Momentum returned an incompatible offline copy. The existing copy was kept.",
    );
  return body;
}

async function putFetchedSnapshot(
  kind: OfflineSnapshotKind,
  id: string,
  payload: OfflineSnapshotPayload,
  started: StoredOfflineSnapshot | null,
  operationKey: string,
  token: number,
) {
  if (
    new TextEncoder().encode(JSON.stringify(payload)).byteLength >
    OFFLINE_SNAPSHOT_MAX_BYTES
  )
    throw new OfflineSnapshotClientError(
      "This offline copy is larger than 256 KiB and was not stored.",
    );
  const database = await openDatabase();
  try {
    return await new Promise<StoredOfflineSnapshot | null>(
      (resolve, reject) => {
        const tx = database.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        let result: StoredOfflineSnapshot | null = null;
        let failure: Error | null = null;
        const request = store.get(key(kind, id));
        request.onerror = () => reject(request.error);
        request.addEventListener("success", () => {
          const current = isStoredOfflineSnapshot(request.result)
            ? request.result
            : null;
          if (!operationIsCurrent(operationKey, token)) {
            failure = new OfflineSnapshotClientError(
              "A newer offline-copy action won.",
            );
            tx.abort();
            return;
          }
          if (
            started
              ? !current || current.localRevision !== started.localRevision
              : current
          ) {
            result = current;
            return;
          }
          const count = store.count();
          count.onsuccess = () => {
            if (!current && count.result >= 32) {
              failure = new OfflineSnapshotClientError(
                "This device already has 32 pinned copies. Remove one before pinning another.",
              );
              tx.abort();
              return;
            }
            const now = Date.now();
            result = {
              ...payload,
              capturedAt: current?.capturedAt ?? now,
              localRevision: Math.max(now, (current?.localRevision ?? 0) + 1),
            };
            try {
              store.put({ ...result, key: key(kind, id) });
            } catch (error) {
              failure =
                error instanceof DOMException &&
                error.name === "QuotaExceededError"
                  ? new OfflineSnapshotClientError(
                      "This device has no room for another offline copy. Remove an old copy and try again.",
                    )
                  : error instanceof Error
                    ? error
                    : new Error("Snapshot write failed.");
              tx.abort();
            }
          };
        });
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => {
          if (failure) reject(failure);
          else if (tx.error?.name === "QuotaExceededError")
            reject(
              new OfflineSnapshotClientError(
                "This device has no room for another offline copy. Remove an old copy and try again.",
              ),
            );
          else reject(tx.error ?? new Error("Snapshot write failed."));
        };
        tx.onabort = () => {
          if (failure) reject(failure);
          else reject(tx.error ?? new Error("Snapshot write aborted."));
        };
      },
    );
  } finally {
    database.close();
  }
}

async function markRefreshFailure(
  kind: OfflineSnapshotKind,
  id: string,
  revision: number,
) {
  const database = await openDatabase();
  try {
    await transaction(database, "readwrite", (store) => {
      const request = store.get(key(kind, id));
      request.onsuccess = () => {
        const current = request.result;
        if (
          isStoredOfflineSnapshot(current) &&
          current.localRevision === revision
        )
          store.put({
            ...current,
            lastRefreshFailedAt: Date.now(),
            key: key(kind, id),
          });
      };
      return request;
    });
  } finally {
    database.close();
  }
}

export async function pinOfflineSnapshot(
  kind: OfflineSnapshotKind,
  id: string,
) {
  const operationKey = key(kind, id);
  const token = nextOperation(operationKey);
  const started = await readRecord(kind, id);
  const payload = await fetchSnapshot(kind, id);
  return putFetchedSnapshot(kind, id, payload, started, operationKey, token);
}

export async function refreshOfflineSnapshot(
  kind: OfflineSnapshotKind,
  id: string,
) {
  const operationKey = key(kind, id);
  const token = nextOperation(operationKey);
  const started = await readRecord(kind, id);
  if (!started) return null;
  let payload: OfflineSnapshotPayload;
  try {
    payload = await fetchSnapshot(kind, id);
  } catch (error) {
    await markRefreshFailure(kind, id, started.localRevision).catch(
      () => undefined,
    );
    throw error;
  }
  return putFetchedSnapshot(kind, id, payload, started, operationKey, token);
}

export async function removeOfflineSnapshot(
  kind: OfflineSnapshotKind,
  id: string,
) {
  nextOperation(key(kind, id));
  const database = await openDatabase();
  try {
    await transaction(database, "readwrite", (store) =>
      store.delete(key(kind, id)),
    );
  } finally {
    database.close();
  }
}

export async function removeSelectedOfflineSnapshots(
  records: StoredOfflineSnapshot[],
) {
  const database = await openDatabase();
  let removed = 0;
  try {
    await transaction(database, "readwrite", (store) => {
      for (const record of records) {
        const id = key(record.kind, record.id);
        nextOperation(id);
        const read = store.get(id);
        read.onsuccess = () => {
          if (
            isStoredOfflineSnapshot(read.result) &&
            read.result.localRevision === record.localRevision
          ) {
            store.delete(id);
            removed++;
          }
        };
      }
      return undefined;
    });
    return removed;
  } finally {
    database.close();
  }
}
