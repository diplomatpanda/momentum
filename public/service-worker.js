/* Momentum's offline shell is intentionally narrow: private API responses are
 * never cached. The worker only turns Android's POST share target into a
 * prefilled draft and caches the stateless capture shell. */
const CACHE_PREFIX = "momentum-capture-shell-";
const CACHE_NAME = `${CACHE_PREFIX}v2`;
const SHELL_URLS = [
  "/capture",
  "/share",
  "/manifest.webmanifest",
  "/icons/momentum-192.png",
  "/icons/momentum-512.png",
];
const MAX_TITLE = 2000;
const MAX_TEXT = 10000;
const MAX_URL = 2048;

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

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell());
  self.skipWaiting();
});

async function precacheShell() {
  const cache = await caches.open(CACHE_NAME);
  const assets = new Set(SHELL_URLS);
  for (const shellUrl of ["/capture", "/share"]) {
    try {
      const response = await fetch(shellUrl, { cache: "no-store" });
      if (!response.ok) continue;
      const html = await response.clone().text();
      await cache.put(shellUrl, response);
      addStaticReferences(assets, html);
    } catch {
      // A first launch without network still gets the shell on the next visit.
    }
  }
  await Promise.all(
    Array.from(assets)
      .filter((url) => url !== "/capture" && url !== "/share")
      .map((url) => cache.add(url).catch(() => undefined)),
  );
}

function addStaticReferences(assets, html) {
  const references = html.matchAll(
    /(?:src|href)="([^\"]*\/_next\/static\/[^\"]+)"/g,
  );
  for (const match of references) {
    const reference = new URL(match[1], self.location.origin);
    if (reference.origin === self.location.origin)
      assets.add(reference.pathname + reference.search);
  }
}

async function cacheNavigation(request, response) {
  if (!response.ok) return response;
  const cache = await caches.open(CACHE_NAME);
  const html = await response.clone().text();
  await cache.put(new URL(request.url).pathname, response.clone());
  const assets = new Set();
  addStaticReferences(assets, html);
  await Promise.all(
    Array.from(assets).map((url) => cache.add(url).catch(() => undefined)),
  );
  return response;
}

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
    if (bytes > 180_000) {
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
    title.length > MAX_TITLE ||
    text.length > MAX_TEXT ||
    url.length > MAX_URL ||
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
    (url.pathname === "/capture" || url.pathname === "/share")
  ) {
    event.respondWith(
      fetch(request)
        .then((response) =>
          cacheNavigation(request, response).catch(() => response),
        )
        .catch(
          async () =>
            (await caches.match(url.pathname)) ??
            new Response(
              "Open Momentum capture while connected once before using it offline.",
              { status: 503 },
            ),
        ),
    );
    return;
  }
  // Cache only Next's immutable static assets. API responses and page data are
  // deliberately excluded so the private workspace never becomes a cache.
  if (
    request.method === "GET" &&
    url.origin === self.location.origin &&
    url.pathname.startsWith("/_next/static/") &&
    ["script", "style", "font", "image"].includes(request.destination)
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy));
          }
          return response;
        });
      }),
    );
  }
});
