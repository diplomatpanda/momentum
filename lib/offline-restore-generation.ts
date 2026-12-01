"use client";

const DATABASE_NAME = "momentum-offline-workspace";
const DATABASE_VERSION = 2;
const STORES = [
  "records",
  "pending",
  "archives",
  "attachments",
  "outbox",
  "meta",
  "bootstrap",
] as const;

/** Read the current restore fence without creating a second source of truth. */
export function readOfflineRestoreGeneration(options?: {
  refreshServer?: boolean;
}): Promise<string | undefined> {
  const readLocal = () => readLocalRestoreGeneration();
  if (options?.refreshServer) {
    return fetchOfflineRestoreGeneration().then((result) =>
      result.available ? result.generation : readLocal(),
    );
  }
  return readLocal();
}

type RestoreGenerationFetch = {
  available: boolean;
  generation?: string;
};

/** Fetch only the opaque fence; this does not bootstrap or mutate local state. */
export async function fetchOfflineRestoreGeneration(): Promise<RestoreGenerationFetch> {
  try {
    const response = await fetch("/api/sync/generation", {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) return { available: false };
    const body = (await response.json().catch(() => null)) as {
      restoreGeneration?: unknown;
    } | null;
    return {
      available: true,
      ...(typeof body?.restoreGeneration === "string"
        ? { generation: body.restoreGeneration }
        : {}),
    };
  } catch {
    return { available: false };
  }
}

function readLocalRestoreGeneration(): Promise<string | undefined> {
  if (typeof window === "undefined" || !("indexedDB" in window))
    return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const store of STORES) {
        if (!database.objectStoreNames.contains(store))
          database.createObjectStore(store, {
            keyPath: store === "outbox" ? "requestId" : "key",
          });
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(
        new Error("Close another Momentum tab before reading sync state."),
      );
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("meta", "readonly");
      const read = transaction.objectStore("meta").get("restoreGeneration");
      read.onsuccess = () => {
        database.close();
        resolve(
          typeof read.result?.value === "string"
            ? read.result.value
            : undefined,
        );
      };
      read.onerror = () => {
        database.close();
        reject(read.error);
      };
    };
  });
}
