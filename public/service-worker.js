/* Only the stateless offline documents and their assets belong in this cache.
 * Android's POST share target stores an opaque draft in IndexedDB. */
const CACHE_PREFIX = "momentum-capture-shell-";
const CACHE_NAME = `${CACHE_PREFIX}v13`;
const NAVIGATION_TIMEOUT_MS = 3000;
const OFFLINE_SYNC_TAG = "momentum-offline-workspace";
const WORKSPACE_DATABASE = "momentum-offline-workspace";
const WORKSPACE_DATABASE_VERSION = 2;
const WORKSPACE_STORES = [
  "records",
  "pending",
  "archives",
  "attachments",
  "outbox",
  "meta",
  "bootstrap",
];
const SHELL_DOCUMENTS = ["/share", "/offline"];
// Restrict the private device fallback to owner-facing pages. Retired routes,
// fixture, health, and API URLs must never redirect into the owner workspace.
const WORKSPACE_ROUTES = new Set([
  "capture",
  "collections",
  "library",
  "movement",
  "prompts",
  "quests",
  "recovery",
  "scratch",
  "tasks",
]);

function hasOfflineDocument(pathname) {
  const route = pathname.split("/")[1];
  return (
    pathname === "/" ||
    SHELL_DOCUMENTS.includes(pathname) ||
    WORKSPACE_ROUTES.has(route) ||
    (route === "runs" && pathname !== "/runs") // Keep run details available offline.
  );
}

const SHELL_ASSETS = [
  "/manifest.webmanifest",
  "/icons/momentum-192.png",
  "/icons/momentum-512.png",
];
const MAX_TITLE_BYTES = 8 * 1024;
const MAX_TEXT_BYTES = 64 * 1024;
const MAX_URL_BYTES = 8 * 1024;
// URL-encoded form fields can expand multi-byte text to three bytes per byte.
const MAX_SHARE_REQUEST_BYTES = 256 * 1024;

function utf8ByteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}

function openShareDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("momentum-share-drafts", 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("drafts")) {
        request.result.createObjectStore("drafts", { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openWorkspaceDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(
      WORKSPACE_DATABASE,
      WORKSPACE_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const store of WORKSPACE_STORES) {
        if (!database.objectStoreNames.contains(store))
          database.createObjectStore(store, {
            keyPath: store === "outbox" ? "requestId" : "key",
          });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readWorkspaceStore(database, storeName) {
  return new Promise((resolve, reject) => {
    const request = database
      .transaction(storeName, "readonly")
      .objectStore(storeName)
      .getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function readWorkspaceMeta(database) {
  return readWorkspaceStore(database, "meta").then(
    (rows) => new Map(rows.map((row) => [row.key, row.value])),
  );
}

function wireWorkspaceOperation(entry) {
  return {
    requestId: entry.requestId,
    kind: entry.kind,
    id: entry.id,
    action: entry.action,
    baseVersion: entry.baseVersion,
    base: entry.base && typeof entry.base === "object" ? entry.base : {},
    changes:
      entry.changes && typeof entry.changes === "object" ? entry.changes : {},
    ...(entry.dependencies?.length ? { dependencies: entry.dependencies } : {}),
    ...(typeof entry.restoreGeneration === "string" && entry.restoreGeneration
      ? { restoreGeneration: entry.restoreGeneration }
      : {}),
  };
}

async function replayWorkspaceOutbox() {
  let database;
  try {
    database = await openWorkspaceDatabase();
    const meta = await readWorkspaceMeta(database);
    if (meta.get("syncPaused") === true) return;
    const feedCursor = meta.get("feedCursor");
    const epoch =
      typeof feedCursor === "string" ? feedCursor.split(":", 1)[0] : "";
    // A closed worker cannot safely perform a bootstrap. Leave the durable
    // queue untouched; the next controlled page will bootstrap and replay.
    if (!epoch) return;
    const applied = new Set(
      (await readWorkspaceStore(database, "meta"))
        .filter((row) => row.key.startsWith("applied:"))
        .map((row) => row.key.slice("applied:".length)),
    );
    let entries = (await readWorkspaceStore(database, "outbox"))
      .filter((entry) => entry.status === "pending" || entry.status === "retry")
      .filter(
        (entry) =>
          entry.kind !== "workflow" && entry.kind !== "product_workflow",
      )
      .filter((entry) =>
        (entry.dependencies || []).every((id) => applied.has(id)),
      );
    while (entries.length) {
      // The server caps a mutation request at 64 operations. Re-read after
      // each receipt batch so dependency chains can advance while the worker
      // remains headless.
      const batch = entries.slice(0, 64);
      const response = await fetch("/api/sync/mutations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(meta.get("deviceId")
            ? { "X-Momentum-Device-ID": meta.get("deviceId") }
            : {}),
        },
        body: JSON.stringify({
          epoch,
          operations: batch.map(wireWorkspaceOperation),
        }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        if (error?.restoreRequired === true) {
          await new Promise((resolve, reject) => {
            const tx = database.transaction(["outbox", "pending"], "readwrite");
            const outbox = tx.objectStore("outbox");
            const pending = tx.objectStore("pending");
            for (const entry of batch) {
              const read = outbox.get(entry.requestId);
              read.onsuccess = () => {
                const current = read.result;
                if (!current) return;
                const blocked = {
                  ...current,
                  status: "blocked",
                  attempts: (current.attempts || 0) + 1,
                  lastError:
                    "The workspace was restored. Review this queued change before retrying it.",
                };
                outbox.put(blocked);
                pending.put({ ...blocked, key: current.requestId });
              };
            }
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
          });
          return;
        }
        throw new Error(
          `workspace mutation replay failed (${response.status})`,
        );
      }
      const body = await response.json();
      for (const result of body.results || [])
        if (result.status === "applied") applied.add(result.requestId);
      await new Promise((resolve, reject) => {
        const tx = database.transaction(
          ["outbox", "records", "pending", "archives", "meta"],
          "readwrite",
        );
        const outbox = tx.objectStore("outbox");
        for (const result of body.results || []) {
          const read = outbox.get(result.requestId);
          read.onsuccess = () => {
            const entry = read.result;
            if (!entry) return;
            if (result.status === "applied") {
              outbox.delete(result.requestId);
              tx.objectStore("meta").put({
                key: `applied:${result.requestId}`,
                value: Date.now(),
              });
              if (result.record && typeof result.record.id === "string") {
                const record = result.record;
                tx.objectStore("records").put({
                  key: `${record.kind}:${record.id}`,
                  id: record.id,
                  kind: record.kind,
                  version: record.version,
                  payload: record.data ?? record.payload ?? null,
                  localRevision: Date.now(),
                  optimistic: false,
                });
              }
            } else {
              outbox.put({
                ...entry,
                status: result.status,
                attempts: (entry.attempts || 0) + 1,
                lastError: result.message,
              });
              if (result.status === "conflict" && result.record)
                tx.objectStore("archives").put({
                  ...result.record,
                  key: `${result.record.kind}:${result.record.id}`,
                  payload: result.record.data ?? result.record.payload ?? null,
                });
              if (result.status === "blocked" || result.status === "conflict")
                tx.objectStore("pending").put({
                  ...entry,
                  key: entry.requestId,
                });
            }
          };
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      entries = (await readWorkspaceStore(database, "outbox"))
        .filter(
          (entry) => entry.status === "pending" || entry.status === "retry",
        )
        .filter(
          (entry) =>
            entry.kind !== "workflow" && entry.kind !== "product_workflow",
        )
        .filter((entry) =>
          (entry.dependencies || []).every((id) => applied.has(id)),
        );
      if (
        entries.length &&
        entries.length === batch.length &&
        entries.every(
          (entry, index) => entry.requestId === batch[index].requestId,
        )
      )
        break;
    }
  } finally {
    database?.close();
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

async function precacheShell() {
  const existed = await caches.has(CACHE_NAME);
  const cache = await caches.open(CACHE_NAME);
  try {
    const assets = new Set(SHELL_ASSETS);
    const documents = [];
    for (const path of SHELL_DOCUMENTS) {
      const response = await fetch(path, {
        cache: "no-store",
        redirect: "error",
      });
      if (!isShellDocument(response)) {
        throw new Error("An offline shell document is unavailable.");
      }
      collectStaticReferences(assets, await response.clone().text());
      documents.push([path, response]);
    }
    await cache.addAll([...assets]);
    for (const [path, response] of documents) await cache.put(path, response);
  } catch (error) {
    // A worker rebuilt with the same cache revision may still share its
    // existing fallback documents with the active worker.
    if (!existed) await caches.delete(CACHE_NAME);
    throw error;
  }
}

function isShellDocument(response) {
  return (
    response.ok &&
    !response.redirected &&
    response.headers.get("content-type")?.startsWith("text/html")
  );
}

function collectStaticReferences(assets, html) {
  const references = html.matchAll(
    /(?:src|href)="([^"]*\/_next\/static\/[^"]+)"/g,
  );
  for (const match of references) {
    const reference = new URL(match[1], self.location.origin);
    if (
      reference.origin === self.location.origin &&
      reference.pathname.startsWith("/_next/static/")
    )
      assets.add(reference.pathname + reference.search);
  }
}

async function refreshDocument(cache, path, response) {
  if (!isShellDocument(response)) return;
  const refs = new Set();
  collectStaticReferences(refs, await response.clone().text());
  const missing = await Promise.all(
    [...refs].map(async (ref) => ((await cache.match(ref)) ? null : ref)),
  );
  await cache.addAll(missing.filter(Boolean));
  await cache.put(path, response);
}

self.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (event.data === "momentum-offline-sync") {
    event.waitUntil(
      Promise.all([
        self.registration.sync
          ? self.registration.sync.register(OFFLINE_SYNC_TAG)
          : Promise.resolve(),
        replayWorkspaceOutbox().catch(() => undefined),
      ]),
    );
    return;
  }
  if (event.data !== "momentum-offline-shell-ready" || !port) return;
  event.waitUntil(
    caches
      .match("/offline", { cacheName: CACHE_NAME })
      .then((response) => port.postMessage(Boolean(response))),
  );
});

// Background Sync is a delivery hint only. The page owns IndexedDB and
// performs the authenticated/idempotent mutation replay; the worker merely
// wakes controlled clients after connectivity returns.
self.addEventListener("sync", (event) => {
  if (event.tag !== OFFLINE_SYNC_TAG) return;
  event.waitUntil(
    replayWorkspaceOutbox()
      .catch(() => undefined)
      .then(() =>
        self.clients
          .matchAll({ type: "window", includeUncontrolled: true })
          .then((clients) =>
            clients.forEach((client) =>
              client.postMessage({ type: "momentum-offline-sync" }),
            ),
          ),
      ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function handleShare(request) {
  const id = crypto.randomUUID();
  const invalid = () =>
    new Response(
      "The share could not be opened. Use Momentum capture to paste it directly.",
      { status: 400 },
    );
  if (
    request.headers.get("sec-fetch-site") === "cross-site" ||
    request.headers.get("content-type")?.split(";")[0] !==
      "application/x-www-form-urlencoded"
  )
    return invalid();
  const reader = request.body?.getReader();
  if (!reader) return invalid();
  const decoder = new TextDecoder();
  let bytes = 0;
  let encoded = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_SHARE_REQUEST_BYTES) {
      await reader.cancel();
      return invalid();
    }
    encoded += decoder.decode(value, { stream: true });
  }
  const form = new URLSearchParams(encoded + decoder.decode());
  const title = form.get("title") ?? "";
  const text = form.get("text") ?? "";
  const url = form.get("url") ?? "";
  if (
    utf8ByteLength(title) > MAX_TITLE_BYTES ||
    utf8ByteLength(text) > MAX_TEXT_BYTES ||
    utf8ByteLength(url) > MAX_URL_BYTES ||
    !(title.trim() || text.trim() || url.trim()) ||
    [title, text, url].some((field) => field.includes("\0"))
  )
    return invalid();
  const database = await openShareDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction("drafts", "readwrite");
    transaction.objectStore("drafts").put({ id, draft: { title, text, url } });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
  const destination = new URL(
    `/share?draft=${encodeURIComponent(id)}`,
    self.location.origin,
  );
  return Response.redirect(destination.href, 303);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method === "POST" &&
    url.origin === self.location.origin &&
    url.pathname === "/share"
  ) {
    event.respondWith(
      handleShare(request).catch(
        () =>
          new Response(
            "Momentum could not keep this draft on this device. Open capture to paste it directly.",
            { status: 503 },
          ),
      ),
    );
    return;
  }
  if (
    request.method === "GET" &&
    request.mode === "navigate" &&
    url.origin === self.location.origin &&
    hasOfflineDocument(url.pathname)
  ) {
    const redirectedToOfflineShell =
      url.pathname === "/offline" && url.searchParams.has("returnTo");
    const network = redirectedToOfflineShell
      ? caches
          .match("/offline", {
            cacheName: CACHE_NAME,
            ignoreSearch: true,
          })
          .then((cached) => cached ?? fetchNavigation(request))
      : fetchNavigation(request);
    if (SHELL_DOCUMENTS.includes(url.pathname) && !url.search) {
      // Keep the last usable document if an app build changes static assets
      // without changing worker code. Use this cache handle through activation.
      const copy = network.then((response) => response.clone());
      event.waitUntil(
        Promise.all([caches.open(CACHE_NAME), copy])
          .then(([cache, response]) =>
            refreshDocument(cache, url.pathname, response),
          )
          .catch(() => undefined),
      );
    }
    event.respondWith(
      network.catch(async () => {
        if (SHELL_DOCUMENTS.includes(url.pathname))
          return (
            (await caches.match(url.pathname, {
              cacheName: CACHE_NAME,
              ignoreSearch: true,
            })) ??
            new Response(
              "Open Momentum while connected once before using it offline.",
              {
                status: 503,
              },
            )
          );
        const legacyType =
          url.pathname === "/capture" ? url.searchParams.get("type") : null;
        const capture =
          url.searchParams.get("capture") ??
          (legacyType === "task" || legacyType === "review"
            ? legacyType
            : null);
        const offlineQuery = new URLSearchParams();
        if (capture === "1" || capture === "task" || capture === "review")
          offlineQuery.set("capture", capture);
        // Keep the requested same-origin destination visible to the offline
        // reader. Workspace documents are never cached by this worker.
        offlineQuery.set("returnTo", `${url.pathname}${url.search}`);
        const query = offlineQuery.toString() ? `?${offlineQuery}` : "";
        return Response.redirect(
          new URL(`/offline${query}`, self.location.origin),
          307,
        );
      }),
    );
    return;
  }
  // Serve assets collected with the offline documents. Workspace requests may
  // use them online, but browsing the workspace cannot fill this cache.
  if (
    request.method === "GET" &&
    url.origin === self.location.origin &&
    url.pathname.startsWith("/_next/static/") &&
    ["script", "style", "font", "image"].includes(request.destination)
  ) {
    event.respondWith(
      caches.match(request, { cacheName: CACHE_NAME }).then(async (cached) => {
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      }),
    );
  }
});

function fetchNavigation(request) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  return fetch(request, { signal: controller.signal }).finally(() =>
    clearTimeout(timeout),
  );
}
