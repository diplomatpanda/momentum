"use client";

import { createBrowserRequestId } from "./browser-request-id";
import {
  isRetiredOfflineWorkflow,
  retiredOfflineWorkflowMessage,
} from "./offline-workflow-retirement";

/**
 * The offline workspace is a client-side read model.  It is deliberately not
 * a second server database: the API remains authoritative and every write is
 * replayed through the parent's mutation endpoint.
 */
export const OFFLINE_WORKSPACE_DATABASE = "momentum-offline-workspace";
// Version 3 scrubs retired Library metadata and queued generated-collection
// commands before an upgraded client can replay them.
export const OFFLINE_WORKSPACE_DATABASE_VERSION = 3;
export const OFFLINE_WORKSPACE_STORES = {
  records: "records",
  pending: "pending",
  archives: "archives",
  attachments: "attachments",
  outbox: "outbox",
  meta: "meta",
  bootstrap: "bootstrap",
} as const;

export type OfflineWorkspaceRecord = {
  key: string;
  id: string;
  kind: string;
  version: number;
  status?: string;
  payload: unknown;
  updatedAt?: string;
  localRevision: number;
  optimistic?: boolean;
  requestIds?: string[];
};

export type OfflineWorkspaceAttachment = {
  key: string;
  id: string;
  recordKey?: string;
  version?: number;
  checksum?: string;
  contentType?: string;
  size?: number;
  updatedAt?: string;
  blob: Blob;
};

export type OfflineMutationAction =
  | "create"
  | "update"
  | "archive"
  | "restore"
  | "delete"
  | "convert"
  | "reorder"
  | "start"
  | "add"
  | "remove"
  | "complete";


export type OfflineMutationOperation = {
  requestId: string;
  kind: string;
  id: string;
  action: OfflineMutationAction;
  baseVersion: number;
  base?: unknown;
  changes?: unknown;
  dependencies?: string[];
  /** Opaque restore generation captured when this operation was queued. */
  restoreGeneration?: string;
};

export type OfflineOutboxStatus = "pending" | "conflict" | "blocked" | "retry";

export type OfflineOutboxEntry = OfflineMutationOperation & {
  status: OfflineOutboxStatus;
  createdAt: number;
  attempts: number;
  lastError?: string;
};

export type OfflineMutationResult = {
  requestId: string;
  status: "applied" | "conflict" | "blocked" | "retry";
  record?: unknown;
  message?: string;
};

export type OfflineSyncEnvelope = {
  records?: unknown[];
  pending?: unknown[];
  archives?: unknown[];
  attachments?: unknown[];
  cursor?: string | null;
  hasMore?: boolean;
  serverVersion?: number;
  enrolled?: boolean;
  restoreGeneration?: string | null;
};

export type OfflineWorkspaceClientOptions = {
  baseUrl?: string;
  bootstrapPath?: string;
  feedPath?: string;
  mutationPath?: string;
  enrollmentPath?: string;
  attachmentPath?: string;
  deviceId?: string;
  fetch?: typeof fetch;
  autoDownloadAttachments?: boolean;
  pollIntervalMs?: number;
};

type Listener = (event: OfflineWorkspaceEvent) => void;
export type OfflineWorkspaceEvent =
  | { type: "state"; state: OfflineWorkspaceState }
  | { type: "sync"; result: OfflineSyncResult }
  | { type: "error"; error: Error };

export type OfflineWorkspaceState = {
  online: boolean;
  enrolled: boolean;
  bootstrapped: boolean;
  files?: { total: number; verified: number; bytes: number };
  syncing: boolean;
  paused?: boolean;
  pending: number;
  lastSyncedAt: number | null;
};

export type OfflineSyncResult = {
  applied: string[];
  conflicts: string[];
  blocked: string[];
  retry: string[];
  feedRecords: number;
  downloadedAttachments: number;
  skipped: boolean;
};

export type OfflineClearResult = {
  records: number;
  pending: number;
  archives: number;
  attachments: number;
  attachmentBytes: number;
  legacyRecords: number;
  legacyAttachmentBytes: number;
  legacyDatabasesCleared: string[];
  blockedDatabases: string[];
};

const DEFAULTS = {
  bootstrapPath: "/api/sync/bootstrap",
  feedPath: "/api/sync/changes",
  // The live mutation route is intentionally owned by the server agent. Keep
  // this default in one place so clients never invent a second write path.
  mutationPath: "/api/sync/mutations",
  // Sync routes enroll a device implicitly from its stable header. A custom
  // deployment may provide an explicit enrollment endpoint.
  enrollmentPath: "",
  attachmentPath: "/api/offline-workspace/attachments",
  pollIntervalMs: 60_000,
  autoDownloadAttachments: true,
};

const OPEN_DATABASES = new Map<string, Promise<IDBDatabase>>();
const SYNC_PROMISES = new WeakMap<
  OfflineWorkspaceClient,
  Promise<OfflineSyncResult>
>();
const TAB_ID = createBrowserRequestId();
const LEASE_KEY = "momentum-offline-workspace-sync-lease";
const LEASE_MS = 15_000;

function browserAvailable() {
  return typeof window !== "undefined" && "indexedDB" in window;
}

function recordKey(kind: string, id: string) {
  return `${kind}:${id}`;
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

const RETIRED_LIBRARY_KEYS = new Set([
  "context",
  "userComment",
  "originalUserComment",
  "reviewStage",
  "reviewPriority",
]);

function stripRetiredLibraryKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripRetiredLibraryKeys);
  const row = objectRecord(value);
  if (!row) return value;
  return Object.fromEntries(
    Object.entries(row)
      .filter(([key]) => !RETIRED_LIBRARY_KEYS.has(key))
      .map(([key, nested]) => [key, stripRetiredLibraryKeys(nested)]),
  );
}

function scrubOfflineRow(value: unknown): unknown {
  const row = objectRecord(value);
  if (!row) return value;
  if (row.kind === "library") {
    const scrubbed = stripRetiredLibraryKeys(row) as Record<string, unknown>;
    if (Object.hasOwn(scrubbed, "payload"))
      scrubbed.payload = stripRetiredLibraryKeys(scrubbed.payload);
    if (Object.hasOwn(scrubbed, "base"))
      scrubbed.base = stripRetiredLibraryKeys(scrubbed.base);
    if (Object.hasOwn(scrubbed, "changes"))
      scrubbed.changes = stripRetiredLibraryKeys(scrubbed.changes);
    return scrubbed;
  }
  return value;
}

function numberVersion(value: unknown, fallback = 1) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : fallback;
}

function normalizeRecord(
  value: unknown,
  fallbackKind?: string,
): OfflineWorkspaceRecord | null {
  const row = objectRecord(value);
  if (!row || typeof row.id !== "string" || !row.id) return null;
  const kind =
    typeof row.kind === "string" && row.kind ? row.kind : fallbackKind;
  if (!kind) return null;
  const key = typeof row.key === "string" ? row.key : recordKey(kind, row.id);
  return {
    key,
    id: row.id,
    kind,
    version: numberVersion(row.version),
    status:
      typeof row.status === "string"
        ? row.status
        : row.deleted === true ||
            typeof row.deletedAt === "string" ||
            ("data" in row && row.data === null)
          ? "deleted"
          : undefined,
    // A feed tombstone intentionally carries a nullable `record`; retain it
    // as a real local row so cursor advancement cannot resurrect old data.
    payload:
      "payload" in row
        ? row.payload
        : "data" in row
          ? row.data
          : "record" in row
            ? row.record
            : value,
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : undefined,
    localRevision: numberVersion(row.localRevision, 0),
    optimistic: row.optimistic === true,
    requestIds: Array.isArray(row.requestIds)
      ? row.requestIds.filter((id): id is string => typeof id === "string")
      : undefined,
  };
}

function normalizeAttachment(
  value: unknown,
): Omit<OfflineWorkspaceAttachment, "blob"> | null {
  const row = objectRecord(value);
  if (!row || typeof row.id !== "string" || !row.id) return null;
  return {
    key: typeof row.key === "string" ? row.key : row.id,
    id: row.id,
    recordKey:
      typeof row.recordKey === "string"
        ? row.recordKey
        : typeof row.contentItemId === "string"
          ? row.contentItemId
          : undefined,
    version: typeof row.version === "number" ? row.version : undefined,
    checksum:
      typeof row.checksum === "string"
        ? row.checksum.toLowerCase()
        : typeof row.checksumSha256 === "string"
          ? row.checksumSha256.toLowerCase()
          : undefined,
    contentType:
      typeof row.contentType === "string"
        ? row.contentType
        : typeof row.detectedMediaType === "string"
          ? row.detectedMediaType
          : undefined,
    size:
      typeof row.size === "number"
        ? row.size
        : typeof row.byteSize === "number"
          ? row.byteSize
          : undefined,
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : undefined,
  };
}

function openDatabase(): Promise<IDBDatabase> {
  if (!browserAvailable())
    return Promise.reject(new Error("Offline workspace requires a browser."));
  const existing = OPEN_DATABASES.get(OFFLINE_WORKSPACE_DATABASE);
  if (existing) return existing;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(
      OFFLINE_WORKSPACE_DATABASE,
      OFFLINE_WORKSPACE_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of Object.values(OFFLINE_WORKSPACE_STORES)) {
        if (!db.objectStoreNames.contains(store)) {
          const keyPath = store === "outbox" ? "requestId" : "key";
          db.createObjectStore(store, { keyPath });
        }
      }
      const tx = request.transaction;
      if (!tx) return;
      for (const name of [
        "records",
        "archives",
        "bootstrap",
        "outbox",
        "pending",
      ]) {
        if (!db.objectStoreNames.contains(name)) continue;
        const store = tx.objectStore(name);
        const read = store.getAll();
        read.onsuccess = () => {
          for (const value of read.result as Array<Record<string, unknown>>) {
            if (name === "outbox" || name === "pending") {
              if (
                value.kind === "collection" &&
                value.action === "generated_refresh"
              ) {
                const key = value.requestId ?? value.key;
                if (typeof key === "string" || typeof key === "number")
                  store.delete(key);
                continue;
              }
              if (value.kind !== "library") continue;
            }
            const scrubbed = scrubOfflineRow(value) as Record<string, unknown>;
            if (scrubbed !== value) store.put(scrubbed);
          }
        };
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(
        request.error ?? new Error("Offline workspace storage is unavailable."),
      );
    request.onblocked = () =>
      reject(
        new Error(
          "Close another Momentum tab before updating offline workspace storage.",
        ),
      );
  }).finally(() => OPEN_DATABASES.delete(OFFLINE_WORKSPACE_DATABASE));
  OPEN_DATABASES.set(OFFLINE_WORKSPACE_DATABASE, promise);
  return promise;
}

async function transaction<T>(
  stores: string[],
  mode: IDBTransactionMode,
  operation: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDatabase();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let request: IDBRequest<T> | void;
      try {
        request = operation(tx);
      } catch (error) {
        tx.abort();
        reject(error);
        return;
      }
      let result: T | undefined;
      if (request) {
        request.onsuccess = () => (result = request.result);
        request.onerror = () => reject(request.error);
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () =>
        reject(tx.error ?? new Error("Offline workspace transaction failed."));
      tx.onabort = () =>
        reject(tx.error ?? new Error("Offline workspace transaction aborted."));
    });
  } finally {
    db.close();
  }
}

function mergePayload(base: unknown, changes: unknown) {
  if (changes === undefined) return base;
  if (
    base &&
    typeof base === "object" &&
    !Array.isArray(base) &&
    changes &&
    typeof changes === "object" &&
    !Array.isArray(changes)
  )
    return {
      ...(base as Record<string, unknown>),
      ...(changes as Record<string, unknown>),
    };
  return changes;
}

function optimisticRecord(
  operation: OfflineMutationOperation,
  current: OfflineWorkspaceRecord | null,
): OfflineWorkspaceRecord {
  // `start` is an intent receipt. The server may enqueue work, but it must not
  // replace the task/read-model snapshot with a guessed running state.
  if (operation.action === "start" && current) return current;
  const payload =
    operation.action === "complete" && operation.kind === "recurring_task"
      ? {
          ...(mergePayload(current?.payload ?? operation.base, operation.changes) as Record<string, unknown>),
          state: "waiting_to_schedule",
        }
      : operation.action === "create"
        ? mergePayload(operation.base, operation.changes)
        : mergePayload(current?.payload ?? operation.base, operation.changes);
  const status =
    operation.action === "archive" || operation.action === "delete"
      ? "archived"
      : "active";
  return {
    key: recordKey(operation.kind, operation.id),
    id: operation.id,
    kind: operation.kind,
    version: Math.max(operation.baseVersion, current?.version ?? 0),
    status,
    payload,
    updatedAt: new Date().toISOString(),
    localRevision: Date.now(),
    optimistic: true,
    requestIds: [...(current?.requestIds ?? []), operation.requestId],
  };
}

function isApprovalOperation(operation: OfflineMutationOperation) {
  return (
    operation.kind.toLowerCase().includes("approval") ||
    operation.action === ("approve" as OfflineMutationAction)
  );
}

function wireOperation(entry: OfflineOutboxEntry): OfflineMutationOperation {
  const base =
    entry.base && typeof entry.base === "object" && !Array.isArray(entry.base)
      ? entry.base
      : {};
  const changes =
    entry.changes &&
    typeof entry.changes === "object" &&
    !Array.isArray(entry.changes)
      ? entry.changes
      : {};
  return {
    requestId: entry.requestId,
    kind: entry.kind,
    id: entry.id,
    action: entry.action,
    baseVersion: entry.baseVersion,
    base,
    changes,
    ...(entry.dependencies?.length ? { dependencies: entry.dependencies } : {}),
    ...(entry.restoreGeneration
      ? { restoreGeneration: entry.restoreGeneration }
      : {}),
  };
}

function acquireLease() {
  if (typeof localStorage === "undefined") return true;
  try {
    const now = Date.now();
    const current = JSON.parse(localStorage.getItem(LEASE_KEY) ?? "null") as {
      id?: string;
      expiresAt?: number;
    } | null;
    if (current && current.id !== TAB_ID && Number(current.expiresAt) > now)
      return false;
    localStorage.setItem(
      LEASE_KEY,
      JSON.stringify({ id: TAB_ID, expiresAt: now + LEASE_MS }),
    );
    return true;
  } catch {
    return true;
  }
}

function releaseLease() {
  try {
    const current = JSON.parse(localStorage.getItem(LEASE_KEY) ?? "null") as {
      id?: string;
    } | null;
    if (current?.id === TAB_ID) localStorage.removeItem(LEASE_KEY);
  } catch {
    // Private browsing may deny storage access; IndexedDB remains authoritative.
  }
}

async function readLegacyState() {
  if (!browserAvailable()) return { records: 0, attachmentBytes: 0 };
  let records = 0;
  let attachmentBytes = 0;
  const legacyStores = [
    ["momentum-capture-outbox", ["captures", "tasks"]],
    ["momentum-workspace-capture-outbox", ["captures"]],
    ["momentum-linked-capture-outbox", ["captures"]],
    ["momentum-offline-snapshots", ["snapshots"]],
    ["momentum-attachment-outbox", ["uploads"]],
    ["momentum-share-drafts", ["drafts"]],
  ] as const;

  // Do not call indexedDB.open(name) for an unknown database.  An open with
  // no version creates an empty version-1 database, which can make the real
  // legacy writer's later version-1 upgrade appear to be already applied and
  // leave it without its object stores.  `databases()` is supported by the
  // browsers that expose the offline workspace; the guarded fallback aborts
  // a version-0 open before it can commit an empty database.
  let existingNames: Set<string> | null = null;
  try {
    if (typeof window.indexedDB.databases === "function") {
      existingNames = new Set(
        (await window.indexedDB.databases())
          .map((database) => database.name)
          .filter((name): name is string => typeof name === "string"),
      );
    }
  } catch {
    // Fall back to a guarded open below when the browser denies enumeration.
  }

  for (const [name, stores] of legacyStores) {
    if (existingNames && !existingNames.has(name)) continue;
    try {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = window.indexedDB.open(name);
        request.onupgradeneeded = (event) => {
          // An absent database must not be materialized merely for a count.
          if (event.oldVersion === 0) {
            request.transaction?.abort();
            reject(new Error("Legacy database does not exist."));
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of stores) {
        if (!db.objectStoreNames.contains(store)) continue;
        // Only attachment uploads need row contents for byte accounting.  A
        // count avoids retaining every capture/snapshot body in memory during
        // device cleanup, which is important for large legacy workspaces.
        if (name !== "momentum-attachment-outbox") {
          await new Promise<void>((resolve, reject) => {
            const request = db
              .transaction(store, "readonly")
              .objectStore(store)
              .count();
            request.onsuccess = () => {
              records += request.result;
              resolve();
            };
            request.onerror = () => reject(request.error);
          });
          continue;
        }
        await new Promise<void>((resolve, reject) => {
          const request = db
            .transaction(store, "readonly")
            .objectStore(store)
            .openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
              resolve();
              return;
            }
            records++;
            const row = objectRecord(cursor.value);
            for (const key of ["packedByteSize", "byteSize", "size"]) {
              if (typeof row?.[key] === "number") {
                attachmentBytes += row[key] as number;
                break;
              }
            }
            cursor.continue();
          };
          request.onerror = () => reject(request.error);
        });
      }
      db.close();
    } catch {
      // A legacy store may not have been created on this profile.
    }
  }
  return { records, attachmentBytes };
}

function deleteDatabase(name: string): Promise<"deleted" | "blocked"> {
  if (!browserAvailable()) return Promise.resolve("deleted");
  return new Promise((resolve) => {
    const request = window.indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve("deleted");
    request.onerror = () => resolve("deleted");
    request.onblocked = () => resolve("blocked");
  });
}

export class OfflineWorkspaceClient {
  readonly options: Required<
    Pick<
      OfflineWorkspaceClientOptions,
      | "bootstrapPath"
      | "feedPath"
      | "mutationPath"
      | "enrollmentPath"
      | "attachmentPath"
      | "pollIntervalMs"
    >
  > &
    OfflineWorkspaceClientOptions;
  private listeners = new Set<Listener>();
  private channel: BroadcastChannel | null = null;
  private timer: number | null = null;
  private started = false;
  private state: OfflineWorkspaceState = {
    online: typeof navigator === "undefined" || navigator.onLine !== false,
    enrolled: false,
    bootstrapped: false,
    syncing: false,
    paused: false,
    pending: 0,
    lastSyncedAt: null,
  };

  constructor(options: OfflineWorkspaceClientOptions = {}) {
    this.options = { ...DEFAULTS, ...options };
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    listener({ type: "state", state: this.state });
    return () => this.listeners.delete(listener);
  }

  getState() {
    return this.state;
  }

  private emit(event: OfflineWorkspaceEvent) {
    if (event.type === "state") this.state = event.state;
    for (const listener of this.listeners) listener(event);
  }

  private patchState(next: Partial<OfflineWorkspaceState>) {
    this.emit({ type: "state", state: { ...this.state, ...next } });
  }

  private fetcher() {
    return this.options.fetch ?? fetch;
  }

  private url(path: string) {
    return new URL(
      path,
      this.options.baseUrl ??
        (typeof location !== "undefined"
          ? location.origin
          : "http://localhost"),
    ).toString();
  }

  private headers() {
    return {
      Accept: "application/json",
      "X-Momentum-Device-ID": this.deviceId(),
    };
  }

  private async restoreGeneration() {
    const row = await transaction<{ key: string; value: unknown }>(
      ["meta"],
      "readonly",
      (tx) => tx.objectStore("meta").get("restoreGeneration"),
    );
    return typeof row?.value === "string" ? row.value : undefined;
  }

  deviceId() {
    if (this.options.deviceId) return this.options.deviceId;
    const key = "momentum-offline-device-id";
    try {
      const prior = localStorage.getItem(key);
      if (prior) return prior;
      const next = createBrowserRequestId();
      localStorage.setItem(key, next);
      return next;
    } catch {
      return TAB_ID;
    }
  }

  async start() {
    if (this.started || !browserAvailable()) return;
    this.started = true;
    const paused = await this.isPaused();
    const saved = await transaction<{
      key: string;
      value: OfflineWorkspaceState["files"];
    }>(["meta"], "readonly", (tx) =>
      tx.objectStore("meta").get("verifiedFiles"),
    );
    this.patchState({
      paused,
      bootstrapped: await this.hasBootstrapped(),
      files: saved?.value,
    });
    await transaction(["meta"], "readwrite", (tx) =>
      tx.objectStore("meta").put({ key: "deviceId", value: this.deviceId() }),
    );
    this.channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel("momentum-offline-workspace")
        : null;
    this.channel?.addEventListener("message", (event) => {
      if (event.data?.type === "sync-request" && this.state.online)
        void this.sync();
      if (event.data?.type === "sync-complete") void this.refreshPendingCount();
    });
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    navigator.serviceWorker?.addEventListener(
      "message",
      this.onServiceWorkerMessage,
    );
    await this.recoverInterruptedBootstrap();
    await this.refreshPendingCount();
    if (this.state.online && !paused) {
      void this.enroll()
        .catch((error) => this.report(error))
        .then(() => this.sync())
        .catch((error) => this.report(error));
    }
    this.timer = window.setInterval(() => {
      if (this.state.online)
        void this.sync().catch((error) => this.report(error));
    }, this.options.pollIntervalMs);
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    navigator.serviceWorker?.removeEventListener(
      "message",
      this.onServiceWorkerMessage,
    );
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.channel?.close();
    this.channel = null;
  }

  private onOnline = () => {
    this.patchState({ online: true });
    if (this.state.paused) return;
    void this.enroll()
      .catch((error) => this.report(error))
      .then(() => this.sync().catch((error) => this.report(error)));
  };
  private onOffline = () => this.patchState({ online: false });
  private onServiceWorkerMessage = (event: MessageEvent) => {
    if (event.data?.type === "momentum-offline-sync")
      void this.sync().catch((error) => this.report(error));
  };

  private report(cause: unknown) {
    const error =
      cause instanceof Error
        ? cause
        : new Error("Offline workspace sync failed.");
    this.emit({ type: "error", error });
  }

  private async refreshPendingCount() {
    const entries = await this.listOutbox();
    this.patchState({
      pending: entries.filter(
        (entry) => entry.status === "pending" || entry.status === "retry",
      ).length,
    });
  }

  async pause() {
    await transaction(["meta"], "readwrite", (tx) =>
      tx.objectStore("meta").put({ key: "syncPaused", value: true }),
    );
    this.patchState({ paused: true });
  }

  async resume() {
    await transaction(["meta"], "readwrite", (tx) =>
      tx.objectStore("meta").delete("syncPaused"),
    );
    this.patchState({ paused: false });
    if (this.started && this.state.online) await this.sync();
  }

  /**
   * Explicitly clear local state with accounting. Queues are retained unless
   * the caller opts in; this prevents a routine storage cleanup from silently
   * losing captures or uploads that have not reached the server.
   */
  async clearLocalData(
    options: {
      confirm?: boolean;
      includeLegacyQueues?: boolean;
    } = {},
  ): Promise<OfflineClearResult> {
    if (options.confirm !== true)
      throw new Error(
        "Confirm local-data removal before clearing this device.",
      );
    const rows = await Promise.all(
      [
        "records",
        "pending",
        "archives",
        "attachments",
        "outbox",
        "bootstrap",
      ].map(
        async (store) =>
          [
            store,
            (await transaction<unknown[]>([store], "readonly", (tx) =>
              tx.objectStore(store).getAll(),
            ).catch(() => [])) ?? [],
          ] as const,
      ),
    );
    const values = new Map(rows);
    const records = values.get("records") ?? [];
    const pending = values.get("pending") ?? [];
    const archives = values.get("archives") ?? [];
    const attachmentsRows = values.get("attachments") ?? [];
    const attachments = attachmentsRows.filter((value) => {
      const row = objectRecord(value);
      return Boolean(row && "blob" in row);
    });
    const legacy = options.includeLegacyQueues
      ? await readLegacyState()
      : { records: 0, attachmentBytes: 0 };
    await transaction(
      [
        "records",
        "pending",
        "archives",
        "attachments",
        "outbox",
        "bootstrap",
        "meta",
      ],
      "readwrite",
      (tx) => {
        for (const store of [
          "records",
          "pending",
          "archives",
          "attachments",
          "outbox",
          "bootstrap",
          "meta",
        ])
          tx.objectStore(store).clear();
      },
    );
    const result: OfflineClearResult = {
      records: records.length,
      pending: pending.length,
      archives: archives.length,
      attachments: attachments.length,
      attachmentBytes: attachments.reduce<number>((total, value) => {
        const blob = objectRecord(value)?.blob;
        return total + (blob instanceof Blob ? blob.size : 0);
      }, 0),
      legacyRecords: legacy.records,
      legacyAttachmentBytes: legacy.attachmentBytes,
      legacyDatabasesCleared: [],
      blockedDatabases: [],
    };
    if (options.includeLegacyQueues) {
      for (const name of [
        "momentum-capture-outbox",
        "momentum-workspace-capture-outbox",
        "momentum-linked-capture-outbox",
        "momentum-offline-snapshots",
        "momentum-attachment-outbox",
        "momentum-share-drafts",
      ]) {
        const status = await deleteDatabase(name);
        (status === "blocked"
          ? result.blockedDatabases
          : result.legacyDatabasesCleared
        ).push(name);
      }
    }
    this.patchState({
      pending: 0,
      bootstrapped: false,
      files: undefined,
      lastSyncedAt: null,
    });
    return result;
  }

  private async isPaused() {
    const marker = await transaction<{ key: string; value: unknown }>(
      ["meta"],
      "readonly",
      (tx) => tx.objectStore("meta").get("syncPaused"),
    );
    return marker?.value === true;
  }

  async enroll() {
    if (!this.state.online || !this.options.enrollmentPath) {
      this.patchState({ enrolled: true });
      return false;
    }
    const response = await this.fetcher()(
      this.url(this.options.enrollmentPath),
      {
        method: "POST",
        headers: { ...this.headers(), "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: this.deviceId(),
          capabilities: ["indexeddb", "attachments", "mutations"],
        }),
      },
    );
    if (!response.ok)
      throw new Error(
        `Offline workspace enrollment failed (${response.status}).`,
      );
    await transaction(["meta"], "readwrite", (tx) =>
      tx.objectStore("meta").put({ key: "enrolled", value: true }),
    );
    this.patchState({ enrolled: true });
    return true;
  }

  async bootstrap() {
    if (!this.state.online) return false;
    const priorSession = await transaction<{ key: string; value: unknown }>(
      ["meta"],
      "readonly",
      (tx) => tx.objectStore("meta").get("bootstrapSession"),
    );
    const prior = objectRecord(priorSession?.value);
    let cursor: string | null =
      typeof prior?.cursor === "string" ? prior.cursor : null;
    const startedAt =
      typeof prior?.startedAt === "number" ? prior.startedAt : Date.now();
    if (!prior) {
      await transaction(["bootstrap", "meta"], "readwrite", (tx) => {
        tx.objectStore("bootstrap").clear();
        tx.objectStore("meta").put({
          key: "bootstrapInProgress",
          value: { owner: TAB_ID, startedAt },
        });
        tx.objectStore("meta").put({
          key: "bootstrapSession",
          value: { owner: TAB_ID, startedAt, cursor: null },
        });
      });
    }
    let last: OfflineSyncEnvelope & {
      epoch?: string;
      snapshotSeq?: string;
      nextCursor?: string | null;
    } = {};
    for (;;) {
      const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const response = await this.fetcher()(
        this.url(`${this.options.bootstrapPath}${suffix}`),
        { headers: this.headers(), cache: "no-store" },
      );
      if (!response.ok) {
        if (response.status === 410 && cursor) {
          // A compacted bootstrap is the only safe reason to discard staged
          // pages. Network failures retain them for resume on the next start.
          await transaction(["bootstrap", "meta"], "readwrite", (tx) => {
            tx.objectStore("bootstrap").clear();
            tx.objectStore("meta").put({
              key: "bootstrapSession",
              value: { owner: TAB_ID, startedAt: Date.now(), cursor: null },
            });
          });
          cursor = null;
          continue;
        }
        throw new Error(
          `Offline workspace bootstrap failed (${response.status}).`,
        );
      }
      last = (await response.json()) as typeof last;
      cursor = last.nextCursor ?? null;
      await this.mergeEnvelope(last, true, {
        owner: TAB_ID,
        startedAt,
        cursor,
        epoch: last.epoch,
        snapshotSeq: last.snapshotSeq,
      });
      if (!cursor || !last.hasMore) break;
    }
    await transaction(
      ["bootstrap", "records", "outbox", "meta"],
      "readwrite",
      (tx) => {
        const staging = tx.objectStore("bootstrap");
        const records = tx.objectStore("records");
        const stagedRead = staging.getAll();
        const outboxRead = tx.objectStore("outbox").getAll();
        let stagedRows: OfflineWorkspaceRecord[] | null = null;
        let outboxRows: OfflineOutboxEntry[] | null = null;
        const commit = () => {
          if (!stagedRows || !outboxRows) return;
          const byKey = new Map(
            stagedRows.map((record) => [record.key, record]),
          );
          records.clear();
          for (const value of stagedRows) records.put(value);
          // Reapply local intents after the authoritative snapshot swap. A
          // resync must never make a queued create/edit disappear from the UI.
          for (const entry of outboxRows) {
            if (entry.status === "blocked") continue;
            const key = recordKey(entry.kind, entry.id);
            const projected = optimisticRecord(entry, byKey.get(key) ?? null);
            if (entry.action !== "start" || byKey.has(key)) {
              records.put(projected);
              byKey.set(key, projected);
            }
          }
          staging.clear();
        };
        stagedRead.onsuccess = () => {
          stagedRows = stagedRead.result as OfflineWorkspaceRecord[];
          commit();
        };
        outboxRead.onsuccess = () => {
          outboxRows = outboxRead.result as OfflineOutboxEntry[];
          commit();
        };
        tx.objectStore("meta").delete("verifiedFiles");
        tx.objectStore("meta").put({ key: "bootstrapped", value: true });
        tx.objectStore("meta").delete("bootstrapInProgress");
        tx.objectStore("meta").delete("bootstrapSession");
        if (last.epoch && last.snapshotSeq)
          tx.objectStore("meta").put({
            key: "feedCursor",
            value: `${last.epoch}:${last.snapshotSeq}`,
          });
      },
    );
    this.patchState({ bootstrapped: true, files: undefined });
    return true;
  }

  async enqueueMutation(
    input: Omit<OfflineMutationOperation, "requestId"> & { requestId?: string },
  ) {
    if (isRetiredOfflineWorkflow(input.kind))
      throw new Error(retiredOfflineWorkflowMessage);
    const restoreGeneration = await this.restoreGeneration();
    const libraryInput =
      input.kind === "library"
        ? {
            ...input,
            base: stripRetiredLibraryKeys(input.base),
            changes: stripRetiredLibraryKeys(input.changes),
          }
        : input;
    const operation: OfflineMutationOperation = {
      ...libraryInput,
      requestId: libraryInput.requestId ?? createBrowserRequestId(),
      ...(restoreGeneration ? { restoreGeneration } : {}),
    };
    if (isApprovalOperation(operation))
      throw new Error("Approval changes are not available offline.");
    await transaction(["records", "archives", "outbox"], "readwrite", (tx) => {
      const records = tx.objectStore("records");
      const archives = tx.objectStore("archives");
      const currentRequest = records.get(
        recordKey(operation.kind, operation.id),
      );
      currentRequest.onsuccess = () => {
        const current = normalizeRecord(currentRequest.result, operation.kind);
        const projected = optimisticRecord(operation, current);
        if (operation.action !== "start" || current) {
          records.put(projected);
          if (projected.status === "archived")
            archives.put({ ...projected, key: projected.key });
        }
        tx.objectStore("outbox").put({
          ...operation,
          status: "pending",
          createdAt: Date.now(),
          attempts: 0,
        });
      };
    });
    await this.refreshPendingCount();
    this.channel?.postMessage({ type: "sync-request" });
    if (typeof navigator !== "undefined")
      navigator.serviceWorker?.controller?.postMessage("momentum-offline-sync");
    if (this.state.online) void this.sync();
    return operation;
  }

  /** Replace a conflict only after the caller has shown the server copy and
   * the owner has explicitly chosen the new base/changes. */
  async resolveConflict(
    requestId: string,
    resolution: Pick<
      OfflineMutationOperation,
      "baseVersion" | "base" | "changes" | "action"
    >,
  ) {
    const entries = await this.listOutbox();
    const previous = entries.find(
      (entry) => entry.requestId === requestId && entry.status === "conflict",
    );
    if (!previous)
      throw new Error("That offline conflict is no longer pending.");
    if (isRetiredOfflineWorkflow(previous.kind))
      throw new Error(retiredOfflineWorkflowMessage);
    await transaction(["outbox", "pending"], "readwrite", (tx) => {
      tx.objectStore("outbox").delete(requestId);
      tx.objectStore("pending").delete(requestId);
    });
    return this.enqueueMutation({
      requestId: createBrowserRequestId(),
      kind: previous.kind,
      id: previous.id,
      dependencies: previous.dependencies,
      ...resolution,
    });
  }

  async retryMutation(entry: OfflineOutboxEntry) {
    return this.enqueueMutation({
      requestId: entry.requestId,
      kind: entry.kind,
      id: entry.id,
      action: entry.action,
      baseVersion: entry.baseVersion,
      base: entry.base,
      changes: entry.changes,
      dependencies: entry.dependencies,
    });
  }

  async cancelMutation(requestId: string) {
    await transaction(
      ["outbox", "pending", "archives", "records"],
      "readwrite",
      (tx) => {
        const read = tx.objectStore("outbox").get(requestId);
        read.onsuccess = () => {
          const entry = read.result as OfflineOutboxEntry | undefined;
          if (!entry) return;
          const key = recordKey(entry.kind, entry.id);
          const server = tx.objectStore("archives").get(key);
          server.onsuccess = () => {
            if (server.result) tx.objectStore("records").put(server.result);
            else if (entry.action === "create")
              tx.objectStore("records").delete(key);
            else
              tx.objectStore("records").put({
                key,
                kind: entry.kind,
                id: entry.id,
                version: entry.baseVersion,
                payload: entry.base,
                localRevision: Date.now(),
              });
          };
        };
        tx.objectStore("outbox").delete(requestId);
        tx.objectStore("pending").delete(requestId);
      },
    );
    await this.refreshPendingCount();
  }

  async listOutbox(): Promise<OfflineOutboxEntry[]> {
    return (
      (await transaction<OfflineOutboxEntry[]>(["outbox"], "readonly", (tx) =>
        tx.objectStore("outbox").getAll(),
      )) ?? []
    )
      .map((entry): OfflineOutboxEntry =>
        isRetiredOfflineWorkflow(entry.kind)
          ? {
              ...entry,
              status: "conflict",
              lastError: retiredOfflineWorkflowMessage,
            }
          : entry,
      )
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async listRecords(kind?: string, includeArchived = false) {
    const records = (
      (await transaction<OfflineWorkspaceRecord[]>(
        ["records"],
        "readonly",
        (tx) => tx.objectStore("records").getAll(),
      )) ?? []
    ).filter((record) => !kind || record.kind === kind);
    return includeArchived
      ? records
      : records.filter((record) => record.status !== "archived");
  }

  async getRecord(kind: string, id: string) {
    const value = await transaction<OfflineWorkspaceRecord>(
      ["records"],
      "readonly",
      (tx) => tx.objectStore("records").get(recordKey(kind, id)),
    );
    return value ? normalizeRecord(value, kind) : null;
  }

  async listPending() {
    return this.listOutbox();
  }

  async getConflictRecord(kind: string, id: string) {
    return (
      (await transaction<OfflineWorkspaceRecord>(
        ["archives"],
        "readonly",
        (tx) => tx.objectStore("archives").get(recordKey(kind, id)),
      )) ?? null
    );
  }

  async listArchives() {
    return (
      (await transaction<OfflineWorkspaceRecord[]>(
        ["archives"],
        "readonly",
        (tx) => tx.objectStore("archives").getAll(),
      )) ?? []
    );
  }

  async putAttachment(attachment: OfflineWorkspaceAttachment) {
    if (attachment.checksum) {
      const checksum = await sha256(attachment.blob);
      if (checksum !== attachment.checksum.toLowerCase())
        throw new Error("Attachment verification failed.");
    }
    await transaction(["attachments"], "readwrite", (tx) =>
      tx
        .objectStore("attachments")
        .put({ ...attachment, key: attachment.key || attachment.id }),
    );
  }

  async getAttachment(id: string) {
    const value =
      (await transaction<OfflineWorkspaceAttachment>(
        ["attachments"],
        "readonly",
        (tx) => tx.objectStore("attachments").get(id),
      )) ?? null;
    // Feed/bootstrap rows are metadata-only until the bytes pass checksum
    // verification. They must not masquerade as downloadable local copies.
    return value && value.blob instanceof Blob ? value : null;
  }

  async downloadAttachment(descriptor: unknown) {
    const metadata = normalizeAttachment(descriptor);
    if (!metadata) return false;
    const path =
      metadata.recordKey &&
      this.options.attachmentPath === DEFAULTS.attachmentPath
        ? `/api/library/${encodeURIComponent(metadata.recordKey)}/attachments/${encodeURIComponent(metadata.id)}`
        : `${this.options.attachmentPath}/${encodeURIComponent(metadata.id)}`;
    const response = await this.fetcher()(this.url(path), {
      headers: this.headers(),
      cache: "no-store",
    });
    if (!response.ok || !response.body)
      throw new Error(`Attachment download failed (${response.status}).`);
    const blob = await response.blob();
    if (
      !metadata.checksum ||
      (metadata.size !== undefined && blob.size !== metadata.size)
    )
      throw new Error("The downloaded file did not match its manifest.");
    await this.putAttachment({
      ...metadata,
      blob,
      size: blob.size,
      contentType: metadata.contentType ?? blob.type,
    });
    return true;
  }

  private async mergeEnvelope(
    envelope: OfflineSyncEnvelope,
    bootstrap = false,
    bootstrapProgress?: {
      owner: string;
      startedAt: number;
      cursor: string | null;
      epoch?: string;
      snapshotSeq?: string;
    },
  ): Promise<{ records: number; downloadedAttachments: number }> {
    const records = (envelope.records ?? [])
      .map((value) => normalizeRecord(value))
      .filter((value): value is OfflineWorkspaceRecord => Boolean(value));
    const pending = (envelope.pending ?? [])
      .map((value) => normalizeRecord(value))
      .filter((value): value is OfflineWorkspaceRecord => Boolean(value));
    const archives = (envelope.archives ?? [])
      .map((value) => normalizeRecord(value))
      .filter((value): value is OfflineWorkspaceRecord => Boolean(value));
    const attachments = (envelope.attachments ?? [])
      .map(normalizeAttachment)
      .filter((value): value is Omit<OfflineWorkspaceAttachment, "blob"> =>
        Boolean(value),
      );
    await transaction(
      ["records", "pending", "archives", "attachments", "meta", "bootstrap"],
      "readwrite",
      (tx) => {
        const recordStore = tx.objectStore(bootstrap ? "bootstrap" : "records");
        if (
          !bootstrap &&
          records.some((record) => record.kind === "attachment_manifest")
        )
          tx.objectStore("meta").delete("verifiedFiles");
        const pendingStore = tx.objectStore("pending");
        const archiveStore = tx.objectStore("archives");
        for (const incoming of records) {
          const read = recordStore.get(incoming.key);
          read.onsuccess = () => {
            const current = normalizeRecord(read.result, incoming.kind);
            const hasLocalWrite =
              current?.optimistic || (current?.requestIds?.length ?? 0) > 0;
            if (
              !current ||
              (!hasLocalWrite && incoming.version >= current.version)
            )
              recordStore.put({ ...incoming, localRevision: Date.now() });
            else if (hasLocalWrite && incoming.version >= current.version)
              archiveStore.put({ ...incoming, key: incoming.key });
          };
        }
        for (const value of pending)
          pendingStore.put({ ...value, key: value.key });
        for (const value of archives)
          archiveStore.put({ ...value, key: value.key });
        for (const value of attachments) {
          const existing = tx.objectStore("attachments").get(value.key);
          existing.onsuccess = () => {
            if (
              !existing.result ||
              Number(existing.result.version ?? 0) < Number(value.version ?? 0)
            )
              tx.objectStore("attachments").put(value);
          };
        }
        const nextCursor = (
          envelope as OfflineSyncEnvelope & { nextCursor?: string | null }
        ).nextCursor;
        if (
          !bootstrap &&
          (envelope.cursor !== undefined || nextCursor !== undefined)
        )
          tx.objectStore("meta").put({
            key: "feedCursor",
            value: nextCursor ?? envelope.cursor,
          });
        if (bootstrap && bootstrapProgress)
          tx.objectStore("meta").put({
            key: "bootstrapSession",
            value: bootstrapProgress,
          });
        if (envelope.serverVersion !== undefined)
          tx.objectStore("meta").put({
            key: "serverVersion",
            value: envelope.serverVersion,
          });
        if (envelope.restoreGeneration)
          tx.objectStore("meta").put({
            key: "restoreGeneration",
            value: envelope.restoreGeneration,
          });
        else if (envelope.restoreGeneration === null)
          tx.objectStore("meta").delete("restoreGeneration");
      },
    );
    if (records.some((record) => record.kind === "attachment_manifest"))
      this.patchState({ files: undefined });
    return { records: records.length, downloadedAttachments: 0 };
  }

  private async verifyDeviceFiles() {
    if (!this.options.autoDownloadAttachments) return 0;
    const saved = await transaction<{
      key: string;
      value: NonNullable<OfflineWorkspaceState["files"]>;
    }>(["meta"], "readonly", (tx) =>
      tx.objectStore("meta").get("verifiedFiles"),
    );
    if (saved && saved.value.total === saved.value.verified) {
      this.patchState({ files: saved.value });
      return 0;
    }
    const manifests =
      (await transaction<OfflineWorkspaceRecord[]>(
        ["records"],
        "readonly",
        (tx) =>
          tx
            .objectStore("records")
            .getAll(
              IDBKeyRange.bound(
                "attachment_manifest:",
                "attachment_manifest:\uffff",
              ),
            ),
      )) ?? [];
    const active = manifests.filter((r) => r.status !== "deleted" && r.payload);
    const ids = new Set(active.map((r) => r.id));
    const keys =
      (await transaction<IDBValidKey[]>(["attachments"], "readonly", (tx) =>
        tx.objectStore("attachments").getAllKeys(),
      )) ?? [];
    const obsolete = keys.filter((key) => !ids.has(String(key)));
    if (obsolete.length)
      await transaction(["attachments"], "readwrite", (tx) => {
        for (const key of obsolete) tx.objectStore("attachments").delete(key);
      });
    const files = { total: active.length, verified: 0, bytes: 0 };
    let downloaded = 0;
    this.patchState({ files: { ...files } });
    for (const record of active) {
      if (this.state.paused || !this.state.online) break;
      const metadata = normalizeAttachment({
        ...objectRecord(record.payload),
        id: record.id,
        version: record.version,
      });
      if (!metadata?.checksum || metadata.size === undefined) continue;
      const local = await this.getAttachment(record.id);
      if (
        local?.checksum !== metadata.checksum ||
        local.blob.size !== metadata.size
      ) {
        try {
          if (!(await this.downloadAttachment(metadata))) continue;
          downloaded++;
        } catch (error) {
          this.report(error);
          continue;
        }
      }
      files.verified++;
      files.bytes += metadata.size;
      if (files.verified % 10 === 0) this.patchState({ files: { ...files } });
    }
    await transaction(["meta"], "readwrite", (tx) =>
      tx.objectStore("meta").put({ key: "verifiedFiles", value: files }),
    );
    this.patchState({ files });
    return downloaded;
  }

  async sync(): Promise<OfflineSyncResult> {
    const existing = SYNC_PROMISES.get(this);
    if (existing) return existing;
    const promise = this.performSync().finally(() =>
      SYNC_PROMISES.delete(this),
    );
    SYNC_PROMISES.set(this, promise);
    return promise;
  }

  private async performSync(resynced = false): Promise<OfflineSyncResult> {
    const empty: OfflineSyncResult = {
      applied: [],
      conflicts: [],
      blocked: [],
      retry: [],
      feedRecords: 0,
      downloadedAttachments: 0,
      skipped: false,
    };
    if (!this.state.online || this.state.paused || !acquireLease())
      return { ...empty, skipped: true };
    this.patchState({ syncing: true });
    try {
      let metaRows =
        (await transaction<{ key: string; value: unknown }[]>(
          ["meta"],
          "readonly",
          (tx) => tx.objectStore("meta").getAll(),
        )) ?? [];
      let feedCursor = metaRows.find((row) => row.key === "feedCursor")?.value;
      let epoch =
        typeof feedCursor === "string" ? feedCursor.split(":", 1)[0] : "";
      if (!epoch) {
        await this.bootstrap();
        metaRows =
          (await transaction<{ key: string; value: unknown }[]>(
            ["meta"],
            "readonly",
            (tx) => tx.objectStore("meta").getAll(),
          )) ?? [];
        feedCursor = metaRows.find((row) => row.key === "feedCursor")?.value;
        epoch =
          typeof feedCursor === "string" ? feedCursor.split(":", 1)[0] : "";
      }
      if (!epoch) return { ...empty, skipped: true };
      const appliedIds = new Set(
        metaRows
          .filter((row) => row.key.startsWith("applied:"))
          .map((row) => row.key.slice("applied:".length)),
      );
      for (;;) {
        const outbox = (await this.listOutbox()).filter(
          (entry) => entry.status === "pending" || entry.status === "retry",
        );
        // A dependency is a receipt barrier, not merely an ordering hint.
        const candidates = outbox.filter((entry) =>
          (entry.dependencies ?? []).every((dependency) =>
            appliedIds.has(dependency),
          ),
        );
        const eligible: OfflineOutboxEntry[] = [];
        let encodedBytes = 32;
        for (const entry of candidates) {
          if (eligible.length >= 64) break;
          const operation = wireOperation(entry);
          const operationBytes = new TextEncoder().encode(
            JSON.stringify(operation),
          ).byteLength;
          if (
            eligible.length &&
            encodedBytes + operationBytes > 7 * 1024 * 1024
          )
            break;
          eligible.push(entry);
          encodedBytes += operationBytes;
        }
        if (!eligible.length) break;
        const response = await this.fetcher()(
          this.url(this.options.mutationPath),
          {
            method: "POST",
            headers: { ...this.headers(), "Content-Type": "application/json" },
            body: JSON.stringify({
              epoch,
              operations: eligible.map(wireOperation),
            }),
          },
        );
        if (!response.ok) {
          const errorBody = (await response.json().catch(() => null)) as {
            bootstrapRequired?: unknown;
            restoreRequired?: unknown;
          } | null;
          if (errorBody?.restoreRequired === true) {
            const ids = await this.markRestoreRequired(
              "The workspace was restored. Review this queued change before retrying it.",
            );
            await this.bootstrap();
            empty.blocked.push(...ids);
            return empty;
          }
          if (
            !resynced &&
            (response.status === 409 || response.status === 410) &&
            errorBody?.bootstrapRequired === true
          ) {
            await this.bootstrap();
            return this.performSync(true);
          }
          throw new Error(
            `Offline workspace mutations failed (${response.status}).`,
          );
        }
        const body = (await response.json()) as {
          results?: OfflineMutationResult[];
        };
        for (const result of body.results ?? []) {
          await this.applyMutationResult(result);
          if (result.status === "applied") appliedIds.add(result.requestId);
        }
        empty.applied.push(
          ...(body.results ?? [])
            .filter((r) => r.status === "applied")
            .map((r) => r.requestId),
        );
        empty.conflicts.push(
          ...(body.results ?? [])
            .filter((r) => r.status === "conflict")
            .map((r) => r.requestId),
        );
        empty.blocked.push(
          ...(body.results ?? [])
            .filter((r) => r.status === "blocked")
            .map((r) => r.requestId),
        );
        empty.retry.push(
          ...(body.results ?? [])
            .filter((r) => r.status === "retry")
            .map((r) => r.requestId),
        );
        if (!(body.results ?? []).some((result) => result.status === "applied"))
          break;
      }
      const meta = await transaction<{ key: string; value: unknown }[]>(
        ["meta"],
        "readonly",
        (tx) => tx.objectStore("meta").getAll(),
      );
      const cursor = meta?.find((row) => row.key === "feedCursor")?.value;
      if (!(await this.hasBootstrapped())) await this.bootstrap();
      else {
        let nextCursor = cursor ? String(cursor) : null;
        do {
          const query = nextCursor
            ? `?cursor=${encodeURIComponent(nextCursor)}`
            : "";
          const response = await this.fetcher()(
            this.url(`${this.options.feedPath}${query}`),
            { headers: this.headers(), cache: "no-store" },
          );
          if (!response.ok) {
            // A compacted/expired change cursor requires a fresh, atomic
            // bootstrap; do not discard the previous local read model.
            if (response.status === 410) {
              await this.bootstrap();
              break;
            }
            throw new Error(
              `Offline workspace feed failed (${response.status}).`,
            );
          }
          const page = (await response.json()) as OfflineSyncEnvelope & {
            nextCursor?: string | null;
          };
          const merged = await this.mergeEnvelope(page);
          empty.feedRecords += merged.records;
          empty.downloadedAttachments += merged.downloadedAttachments;
          nextCursor = page.nextCursor ?? null;
          if (!page.hasMore) break;
        } while (nextCursor);
      }
      empty.downloadedAttachments += await this.verifyDeviceFiles();
      this.patchState({ lastSyncedAt: Date.now() });
      await this.refreshPendingCount();
      this.emit({ type: "sync", result: empty });
      this.channel?.postMessage({ type: "sync-complete" });
      return empty;
    } finally {
      releaseLease();
      this.patchState({ syncing: false });
    }
  }

  private async markRestoreRequired(message: string) {
    const entries = await this.listOutbox();
    const ids = entries
      .filter((entry) => entry.status === "pending" || entry.status === "retry")
      .map((entry) => entry.requestId);
    if (!ids.length) return ids;
    await transaction(["outbox", "pending"], "readwrite", (tx) => {
      const outbox = tx.objectStore("outbox");
      const pending = tx.objectStore("pending");
      for (const requestId of ids) {
        const read = outbox.get(requestId);
        read.onsuccess = () => {
          const entry = read.result as OfflineOutboxEntry | undefined;
          if (!entry) return;
          const blocked = {
            ...entry,
            status: "blocked" as const,
            attempts: entry.attempts + 1,
            lastError: message,
          };
          outbox.put(blocked);
          pending.put({ ...blocked, key: requestId });
        };
      }
    });
    await this.refreshPendingCount();
    return ids;
  }

  private async hasBootstrapped() {
    const value = await transaction<{ key: string; value: unknown }>(
      ["meta"],
      "readonly",
      (tx) => tx.objectStore("meta").get("bootstrapped"),
    );
    return value?.value === true;
  }

  private async recoverInterruptedBootstrap() {
    const marker = await transaction<{ key: string; value: unknown }>(
      ["meta"],
      "readonly",
      (tx) => tx.objectStore("meta").get("bootstrapInProgress"),
    );
    const markerValue = marker?.value;
    // Staging is intentionally retained. bootstrap() resumes from the
    // persisted cursor, and only a server-issued 410 discards it. This also
    // avoids one tab clearing another tab's active bootstrap.
    if (markerValue === undefined) return;
  }

  private async applyMutationResult(result: OfflineMutationResult) {
    await transaction(
      ["records", "pending", "archives", "outbox", "meta"],
      "readwrite",
      (tx) => {
        const outbox = tx.objectStore("outbox");
        const read = outbox.get(result.requestId);
        read.onsuccess = () => {
          const entry = read.result as OfflineOutboxEntry | undefined;
          if (!entry) return;
          if (result.status === "applied") {
            outbox.delete(result.requestId);
            tx.objectStore("meta").put({
              key: `applied:${result.requestId}`,
              value: Date.now(),
            });
            const record = normalizeRecord(result.record, entry.kind);
            if (record)
              tx.objectStore("records").put({
                ...record,
                optimistic: false,
                requestIds: (record.requestIds ?? []).filter(
                  (id) => id !== result.requestId,
                ),
              });
            return;
          }
          outbox.put({
            ...entry,
            status: result.status,
            attempts: entry.attempts + 1,
            lastError: result.message,
          });
          if (result.status === "conflict" && result.record) {
            const serverRecord = normalizeRecord(result.record, entry.kind);
            if (serverRecord)
              tx.objectStore("archives").put({
                ...serverRecord,
                key: serverRecord.key,
              });
          }
          if (result.status === "blocked" || result.status === "conflict")
            tx.objectStore("pending").put({ ...entry, key: entry.requestId });
        };
      },
    );
  }
}

async function sha256(blob: Blob) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await blob.arrayBuffer(),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

let defaultClient: OfflineWorkspaceClient | null = null;
export function createOfflineWorkspaceClient(
  options?: OfflineWorkspaceClientOptions,
) {
  return new OfflineWorkspaceClient(options);
}

export function getOfflineWorkspaceClient(
  options?: OfflineWorkspaceClientOptions,
) {
  if (!defaultClient) defaultClient = new OfflineWorkspaceClient(options);
  return defaultClient;
}

export async function syncOfflineWorkspace(
  options?: OfflineWorkspaceClientOptions,
) {
  return getOfflineWorkspaceClient(options).sync();
}

export async function enqueueOfflineMutation(
  input: Omit<OfflineMutationOperation, "requestId"> & { requestId?: string },
  options?: OfflineWorkspaceClientOptions,
) {
  return getOfflineWorkspaceClient(options).enqueueMutation(input);
}

export function startOfflineWorkspaceClient(
  options?: OfflineWorkspaceClientOptions,
) {
  const client = getOfflineWorkspaceClient(options);
  void client.start();
  return client;
}
