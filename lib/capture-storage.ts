"use client";

export const CAPTURE_DATABASE_NAME = "momentum-capture-outbox";
// Version 3 removes the retired Library context field from queued captures.
// Existing rows are scrubbed during the upgrade before they can be replayed.
export const CAPTURE_DATABASE_VERSION = 3;
export const CAPTURES_STORE_NAME = "captures";
export const TASKS_STORE_NAME = "tasks";

function ensureStore(
  database: IDBDatabase,
  name: string,
): IDBObjectStore | undefined {
  if (!database.objectStoreNames.contains(name)) {
    const store = database.createObjectStore(name, { keyPath: "requestId" });
    store.createIndex("status", "status", { unique: false });
    store.createIndex("createdAt", "createdAt", { unique: false });
    return store;
  }
  return undefined;
}

export function openCaptureDatabase(): Promise<IDBDatabase> {
  if (typeof window === "undefined" || !("indexedDB" in window))
    return Promise.reject(
      new Error("This browser does not support durable offline capture."),
    );
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(
      CAPTURE_DATABASE_NAME,
      CAPTURE_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const database = request.result;
      const captures =
        ensureStore(database, CAPTURES_STORE_NAME) ??
        (database.objectStoreNames.contains(CAPTURES_STORE_NAME)
          ? request.transaction?.objectStore(CAPTURES_STORE_NAME)
          : undefined);
      if (captures && request.transaction) {
        const read = captures.getAll();
        read.onsuccess = () => {
          for (const value of read.result as Array<Record<string, unknown>>) {
            if (!Object.hasOwn(value, "context")) continue;
            const current = { ...value };
            delete current.context;
            captures.put(current);
          }
        };
      }
      ensureStore(database, TASKS_STORE_NAME);
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open capture queue."));
    request.onblocked = () => {
      reject(new Error("Capture queue upgrade is blocked by another tab."));
    };
  });
}
