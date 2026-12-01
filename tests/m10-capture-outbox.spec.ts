import { expect, test, type Page } from "@playwright/test";
import {
  M10LoopbackFixture,
  OUTBOX_DATABASE,
  type LibraryFixtureRequest,
} from "./fixtures/m10-loopback";

type CaptureOutboxModule = typeof import("../lib/capture-outbox");

test.describe.configure({ mode: "serial" });

let fixture: M10LoopbackFixture;

test.beforeAll(async () => {
  fixture = await M10LoopbackFixture.create();
});

test.beforeEach(() => {
  fixture.reset();
});

test.afterAll(async () => {
  await fixture.close();
});

async function openOutboxFixture(page: Page) {
  await page.goto(fixture.url("/outbox"));
  await page.evaluate(async () => {
    await (window as unknown as { captureOutboxModuleReady: Promise<void> })
      .captureOutboxModuleReady;
  });
  await page.evaluate(
    (databaseName) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(databaseName);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () =>
          reject(new Error("Outbox database delete blocked."));
      }),
    OUTBOX_DATABASE,
  );
}

async function outboxRecords(page: Page) {
  return page.evaluate(async () => {
    const api = (
      window as unknown as {
        captureOutbox: { listCaptureOutbox: () => Promise<unknown[]> };
      }
    ).captureOutbox;
    return api.listCaptureOutbox();
  });
}

async function countOutbox(page: Page) {
  return page.evaluate(
    (databaseName) =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("captures", "readonly");
          const count = transaction.objectStore("captures").count();
          count.onsuccess = () => {
            database.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
      }),
    OUTBOX_DATABASE,
  );
}

function requestIdFrom(request: LibraryFixtureRequest) {
  return (request.json as { requestId?: string } | null)?.requestId;
}

const acknowledgedItem = {
  id: "saved",
  body: "fixture capture",
  userComment: null,
  title: "fixture capture",
  kind: "Note" as const,
  version: 1,
};

test.describe("M10 capture outbox contract", () => {
  test("opens the cached offline workspace when the installed launch hangs", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    const localTitle = "local data visible while Momentum is unreachable";
    await page.evaluate(async (title) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("momentum-offline-workspace", 2);
        request.onupgradeneeded = () => {
          const database = request.result;
          for (const store of [
            "records",
            "pending",
            "archives",
            "attachments",
            "outbox",
            "meta",
            "bootstrap",
          ]) {
            if (!database.objectStoreNames.contains(store))
              database.createObjectStore(store, {
                keyPath: store === "outbox" ? "requestId" : "key",
              });
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("records", "readwrite");
          transaction.objectStore("records").put({
            key: "library:offline-launch-test",
            id: "offline-launch-test",
            kind: "library",
            version: 1,
            payload: {
              title,
              body: "Saved only on this device.",
              tags: ["scratch"],
            },
            localRevision: 0,
          });
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        };
      });
    }, localTitle);
    expect(
      await page.evaluate(
        () =>
          new Promise<unknown[]>((resolve, reject) => {
            const request = indexedDB.open("momentum-offline-workspace", 2);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const database = request.result;
              const transaction = database.transaction("records", "readonly");
              const records = transaction.objectStore("records").getAll();
              records.onsuccess = () => {
                database.close();
                resolve(records.result);
              };
              records.onerror = () => reject(records.error);
            };
          }),
      ),
    ).toContainEqual(
      expect.objectContaining({ id: "offline-launch-test", kind: "library" }),
    );
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise<void>((resolve) =>
          navigator.serviceWorker.addEventListener(
            "controllerchange",
            () => resolve(),
            { once: true },
          ),
        );
    });
    expect(
      await page.evaluate(async () => Boolean(await caches.match("/offline"))),
    ).toBe(true);

    fixture.setHangingPaths(["/", "/offline", "/api/sync/bootstrap"]);
    const started = Date.now();
    try {
      const response = await page.goto(fixture.url("/"), {
        waitUntil: "domcontentloaded",
        timeout: 8_000,
      });
      expect(response?.ok()).toBe(true);
      expect(response?.fromServiceWorker()).toBe(true);
      expect(new URL(page.url()).pathname).toBe("/offline");
      expect(new URL(page.url()).searchParams.get("returnTo")).toBe("/");
      expect(Date.now() - started).toBeLessThan(6_000);
      expect(fixture.hangingRequests()).toContain("/");
      expect(fixture.hangingRequests()).not.toContain("/offline?returnTo=%2F");

      await page.getByRole("button", { name: /^Scratch/ }).click();
      await expect(
        page.getByRole("heading", { name: "Scratch on this device" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: localTitle, exact: true }),
      ).toBeVisible();
      expect(fixture.hangingRequests()).toContain("/api/sync/bootstrap");
    } finally {
      fixture.releaseHangingRequests();
    }
  });

  test("keeps one record for an idempotent same-ID enqueue", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    const payload = {
      requestId: "11111111-1111-4111-8111-111111111111",
      text: "same payload",
      context: "same context",
    };
    await page.evaluate(async (record) => {
      const api = (
        window as unknown as {
          captureOutbox: {
            enqueueCapture: (value: typeof record) => Promise<void>;
          };
        }
      ).captureOutbox;
      await api.enqueueCapture(record);
      await api.enqueueCapture(record);
    }, payload);
    const records = await outboxRecords(page);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ ...payload, status: "pending" });
  });

  test("rejects a changed payload for an existing request ID", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    const requestId = "22222222-2222-4222-8222-222222222222";
    await page.evaluate(
      async (record) => {
        const api = (
          window as unknown as { captureOutbox: CaptureOutboxModule }
        ).captureOutbox;
        await api.enqueueCapture(record);
      },
      { requestId, text: "original", context: "context" },
    );
    const error = await page.evaluate(
      async (record) => {
        const api = (
          window as unknown as { captureOutbox: CaptureOutboxModule }
        ).captureOutbox;
        try {
          await api.enqueueCapture(record);
          return null;
        } catch (caught) {
          return {
            name: caught instanceof Error ? caught.name : "unknown",
            message: String(caught),
          };
        }
      },
      { requestId, text: "changed", context: "context" },
    );
    expect(error).toMatchObject({ name: "CaptureOutboxConflictError" });
    expect(await outboxRecords(page)).toMatchObject([
      { requestId, text: "original", context: "context", status: "pending" },
    ]);
  });

  test("replays pending captures in creation order", async ({ page }) => {
    await openOutboxFixture(page);
    const sentIds: string[] = [];
    fixture.setLibraryHandler(async (request) => {
      const requestId = requestIdFrom(request);
      if (requestId) sentIds.push(requestId);
      return { status: 201, body: { item: acknowledgedItem } };
    });
    const records = [
      "33333333-3333-4333-8333-333333333331",
      "33333333-3333-4333-8333-333333333332",
      "33333333-3333-4333-8333-333333333333",
    ];
    for (const [index, requestId] of records.entries()) {
      await page.evaluate(
        async (record) => {
          const api = (
            window as unknown as { captureOutbox: CaptureOutboxModule }
          ).captureOutbox;
          await api.enqueueCapture(record);
        },
        { requestId, text: `ordered ${index}` },
      );
      await page.waitForTimeout(5);
    }
    const result = await page.evaluate(async () => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      return api.syncCaptureOutbox();
    });
    expect(result).toBeTruthy();
    expect(sentIds).toEqual(records);
    expect(await outboxRecords(page)).toEqual([]);
  });

  test("shares one in-flight sync operation", async ({ page }) => {
    await openOutboxFixture(page);
    let calls = 0;
    fixture.setLibraryHandler(async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { status: 201, body: { item: acknowledgedItem } };
    });
    await page.evaluate(async () => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      await api.enqueueCapture({
        requestId: "44444444-4444-4444-8444-444444444444",
        text: "coalesced",
      });
    });
    const results = await page.evaluate(async () => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      return Promise.all([api.syncCaptureOutbox(), api.syncCaptureOutbox()]);
    });
    expect(calls).toBe(1);
    expect(results[0]).toEqual(results[1]);
  });

  test("retains a 409 conflict until an explicit manual retry", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    let attempts = 0;
    fixture.setLibraryHandler(async () => {
      attempts += 1;
      return attempts === 1
        ? { status: 409, body: { error: "conflict" } }
        : { status: 201, body: { item: acknowledgedItem } };
    });
    const requestId = "55555555-5555-4555-8555-555555555555";
    await page.evaluate(
      async (record) => {
        const api = (
          window as unknown as { captureOutbox: CaptureOutboxModule }
        ).captureOutbox;
        await api.enqueueCapture(record);
      },
      { requestId, text: "conflicted" },
    );
    const conflictResult = await page.evaluate(async () => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      return api.syncCaptureOutbox();
    });
    expect(conflictResult).toBeTruthy();
    expect(await outboxRecords(page)).toMatchObject([
      { requestId, status: "conflict", lastError: expect.any(String) },
    ]);
    await page.evaluate(async (id) => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      await api.retryCaptureFromOutbox(id);
      return api.syncCaptureOutbox();
    }, requestId);
    expect(attempts).toBe(2);
    expect(await outboxRecords(page)).toEqual([]);
  });

  test("parks a restore-required capture until retry refreshes its generation", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    const generation = "77777777-7777-4777-8777-777777777777";
    fixture.setRestoreGeneration(generation);
    let attempts = 0;
    let seenGeneration: string | null = null;
    fixture.setLibraryHandler(async (request) => {
      attempts += 1;
      seenGeneration = request.headers.get("x-momentum-restore-generation");
      return attempts === 1
        ? {
            status: 409,
            body: {
              error: "The workspace was restored.",
              restoreRequired: true,
            },
          }
        : { status: 201, body: { item: acknowledgedItem } };
    });
    const requestId = "77777777-7777-4777-8777-777777777771";
    await page.evaluate(
      async (record) => {
        const api = (
          window as unknown as { captureOutbox: CaptureOutboxModule }
        ).captureOutbox;
        await api.enqueueCapture(record);
      },
      { requestId, text: "pre-restore capture" },
    );
    await page.evaluate(async () => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      return api.syncCaptureOutbox();
    });
    expect(attempts).toBe(1);
    expect(await outboxRecords(page)).toMatchObject([
      { requestId, status: "conflict", restoreRequired: true },
    ]);
    await page.evaluate(async (id) => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      await api.retryCaptureFromOutbox(id);
      return api.syncCaptureOutbox();
    }, requestId);
    expect(attempts).toBe(2);
    expect(seenGeneration).toBe(generation);
    expect(await outboxRecords(page)).toEqual([]);
  });

  test("fresh captures read the current generation without bootstrapping old queues", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    const generation = "88888888-8888-4888-8888-888888888888";
    fixture.setRestoreGeneration(generation);
    let seenGeneration: string | null = null;
    fixture.setLibraryHandler(async (request) => {
      seenGeneration = request.headers.get("x-momentum-restore-generation");
      return { status: 201, body: { item: acknowledgedItem } };
    });
    const result = await page.evaluate(async () => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      return api.submitCapture({
        requestId: "88888888-8888-4888-8888-888888888881",
        text: "fresh post-restore capture",
      });
    });
    expect(result.status).toBe("saved");
    expect(seenGeneration).toBe(generation);
    expect(await outboxRecords(page)).toEqual([]);
  });

  test("legacy task queue parks stale writes and re-stamps only on explicit retry", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    await page.evaluate(async () => {
      const modulePath = "/task-outbox.js";
      (window as unknown as { taskOutbox: unknown }).taskOutbox = await import(
        modulePath
      );
    });
    const generation = "99999999-9999-4999-8999-999999999999";
    fixture.setRestoreGeneration(generation);
    let attempts = 0;
    let seenGeneration: string | null = null;
    await page.route("**/api/tasks", async (route) => {
      attempts += 1;
      seenGeneration =
        route.request().headers()["x-momentum-restore-generation"] ?? null;
      if (attempts === 1) {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: "The workspace was restored.",
            restoreRequired: true,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          task: { id: "task-1", title: "Queued task", notes: "", version: 1 },
        }),
      });
    });
    const requestId = "99999999-9999-4999-8999-999999999991";
    const first = await page.evaluate(async (id) => {
      const api = (
        window as unknown as { taskOutbox: typeof import("../lib/task-outbox") }
      ).taskOutbox;
      return api.submitTaskCapture({ requestId: id, title: "Queued task" });
    }, requestId);
    expect(first.status).toBe("conflict");
    expect(first.restoreRequired).toBe(true);
    await page.evaluate(async (id) => {
      const api = (
        window as unknown as { taskOutbox: typeof import("../lib/task-outbox") }
      ).taskOutbox;
      await api.retryTaskFromOutbox(id);
      return api.syncTaskOutbox();
    }, requestId);
    expect(attempts).toBe(2);
    expect(seenGeneration).toBe(generation);
  });

  test("does not lose a pending record when IndexedDB fails during sync", async ({
    page,
  }) => {
    await openOutboxFixture(page);
    fixture.setLibraryHandler(async () => ({
      status: 201,
      body: { item: { ...acknowledgedItem, id: "should-not-send" } },
    }));
    const requestId = "66666666-6666-4666-8666-666666666666";
    await page.evaluate(
      async (record) => {
        const api = (
          window as unknown as { captureOutbox: CaptureOutboxModule }
        ).captureOutbox;
        await api.enqueueCapture(record);
      },
      { requestId, text: "storage failure" },
    );
    const result = await page.evaluate(async () => {
      const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
        .captureOutbox;
      const database = window.indexedDB;
      const originalOpen = database.open;
      Object.defineProperty(database, "open", {
        configurable: true,
        writable: true,
        value: () => {
          throw new Error("synthetic IndexedDB failure");
        },
      });
      try {
        return await api.syncCaptureOutbox();
      } finally {
        Object.defineProperty(database, "open", {
          configurable: true,
          writable: true,
          value: originalOpen,
        });
      }
    });
    expect(result).toBeTruthy();
    expect(fixture.libraryRequests()).toEqual([]);
    expect(await outboxRecords(page)).toMatchObject([
      { requestId, status: "pending" },
    ]);
  });

  test("opens the offline workspace after a true offline reload", async ({
    page,
    context,
  }) => {
    await page.goto(fixture.url("/"));
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/service-worker.js", {
        scope: "/",
      });
      await navigator.serviceWorker.ready;
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    await page.evaluate(
      (databaseName) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(databaseName);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        }),
      OUTBOX_DATABASE,
    );
    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "Hideout", level: 1 }),
      ).toBeVisible();
      await page.getByRole("button", { name: /^Scratch/ }).click();
      await expect(
        page.getByRole("heading", { name: "Scratch on this device" }),
      ).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });
});

test("service-worker updates preserve the outbox and exclude private API data from caches", async ({
  page,
  context,
}) => {
  await openOutboxFixture(page);
  await page.goto(fixture.url("/capture"));
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/service-worker.js", {
      scope: "/",
    });
    await navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const initial = await page.evaluate(async () => ({
    controller: Boolean(navigator.serviceWorker.controller),
    caches: await caches.keys(),
  }));
  expect(initial.controller).toBeTruthy();
  expect(initial.caches).toContain("momentum-capture-shell-v2");

  await page.goto(fixture.url("/quests"), { waitUntil: "domcontentloaded" });
  await page.goto(fixture.url("/outbox"));
  await page.evaluate(async () => {
    await (window as unknown as { captureOutboxModuleReady: Promise<void> })
      .captureOutboxModuleReady;
    const api = (window as unknown as { captureOutbox: CaptureOutboxModule })
      .captureOutbox;
    await api.enqueueCapture({
      requestId: "77777777-7777-4777-8777-777777777777",
      text: "survive service worker update",
    });
  });
  const privateResponse = await page.evaluate(async () => {
    const response = await fetch("/api/library?private=1");
    return { status: response.status, body: await response.text() };
  });
  expect(privateResponse.status).toBe(200);
  expect(privateResponse.body).toContain("private fixture");
  const beforeUpdate = await page.evaluate(async () => ({
    offline: Boolean(await caches.match("/offline")),
    api: Boolean(await caches.match("/api/library?private=1")),
    quests: Boolean(await caches.match("/quests")),
  }));
  expect(beforeUpdate.offline).toBeTruthy();
  expect(await page.evaluate(() => caches.match("/"))).toBeFalsy();
  expect(await page.evaluate(() => caches.match("/capture"))).toBeFalsy();
  expect(beforeUpdate.api).toBeFalsy();
  expect(beforeUpdate.quests).toBeFalsy();

  fixture.setServiceWorkerRevision(3);
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const previous = navigator.serviceWorker.controller;
    const controllerChanged = new Promise<void>((resolve) =>
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => resolve(),
        {
          once: true,
        },
      ),
    );
    await registration.update();
    await controllerChanged;
    if (navigator.serviceWorker.controller === previous) {
      throw new Error("The previous worker still controls the page.");
    }
  });
  await page.waitForFunction(
    async () =>
      navigator.serviceWorker.controller?.state === "activated" &&
      !!(await caches.match("/offline", {
        cacheName: "momentum-capture-shell-v3",
      })),
  );

  await page.goto(fixture.url("/outbox"));
  await page.evaluate(async () => {
    await (window as unknown as { captureOutboxModuleReady: Promise<void> })
      .captureOutboxModuleReady;
  });
  expect(await outboxRecords(page)).toMatchObject([
    {
      requestId: "77777777-7777-4777-8777-777777777777",
      text: "survive service worker update",
    },
  ]);

  await context.setOffline(true);
  try {
    const offline = await page.goto(fixture.url("/capture"), {
      waitUntil: "domcontentloaded",
    });
    expect(offline?.ok()).toBe(true);
    expect(offline?.fromServiceWorker()).toBe(true);
    await expect(
      page.getByRole("heading", { name: "Scratch", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Scratch on this device" }),
    ).toBeVisible();
    expect(await countOutbox(page)).toBe(1);
  } finally {
    await context.setOffline(false);
  }
});
