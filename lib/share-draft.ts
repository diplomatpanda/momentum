"use client";

export type ShareDraft = {
  title?: string;
  text?: string;
  url?: string;
};

const DATABASE_NAME = "momentum-share-drafts";
const DATABASE_VERSION = 1;
const STORE_NAME = "drafts";

function openDatabase() {
  if (typeof window === "undefined" || !window.indexedDB) {
    return Promise.reject(
      new Error("Share drafts are unavailable in this browser."),
    );
  }
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open share draft."));
  });
}

export async function readShareDraft(id: string) {
  const database = await openDatabase();
  const draft = await new Promise<ShareDraft | undefined>((resolve, reject) => {
    const request = database
      .transaction(STORE_NAME, "readonly")
      .objectStore(STORE_NAME)
      .get(id);
    request.onsuccess = () =>
      resolve(request.result?.draft as ShareDraft | undefined);
    request.onerror = () => reject(request.error);
  });
  database.close();
  return draft;
}

export async function removeShareDraft(id: string) {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}
