import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { isLocalTestTarget } from "./local-test-target";
import { M10LoopbackFixture, OUTBOX_DATABASE } from "./fixtures/m10-loopback";

test.describe.configure({ mode: "default" });

let fixture: M10LoopbackFixture;
const createdProjectIds: string[] = [];

test.beforeAll(async () => {
  fixture = await M10LoopbackFixture.create();
});

test.beforeEach(async ({ baseURL, page }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Run offline workspace checks against a local disposable target.",
  );
  fixture.reset();
  await clearOfflineDatabases(page);
});

test.afterEach(async ({ request }) => {
  for (const id of createdProjectIds.splice(0)) {
    const current = await request.get(`/api/projects/${id}`).catch(() => null);
    if (!current?.ok()) continue;
    const body = (await current.json()) as {
      project?: { state?: string; version?: number };
    };
    if (body.project?.state === "archived" || !body.project?.version) continue;
    await request.patch(`/api/projects/${id}`, {
      data: { version: body.project.version, state: "archived" },
    });
  }
});

test.afterAll(async () => {
  await fixture.close();
});

async function clearOfflineDatabases(page: Page) {
  await page.goto(fixture.url("/capture"));
  await page.evaluate(async () => {
    if (!indexedDB.databases) return;
    const databases = await indexedDB.databases();
    await Promise.all(
      databases
        .map(({ name }) => name)
        .filter((name): name is string => /offline|snapshot/i.test(name ?? ""))
        .map(
          (name) =>
            new Promise<void>((resolve, reject) => {
              const request = indexedDB.deleteDatabase(name);
              request.onsuccess = () => resolve();
              request.onerror = () => reject(request.error);
              request.onblocked = () => reject(new Error(`Blocked ${name}`));
            }),
        ),
    );
  });
}

async function createWorkspace(
  request: import("@playwright/test").APIRequestContext,
) {
  const suffix = crypto.randomUUID();
  const projectResponse = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name: `Offline project ${suffix}` },
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as {
    project: { id: string; name: string; version: number };
  };
  createdProjectIds.push(project.id);
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      projectId: project.id,
      title: `Offline quest ${suffix}`,
      notes: "selected quest note",
    },
  });
  expect(questResponse.status()).toBe(201);
  const { quest } = (await questResponse.json()) as {
    quest: { id: string; title: string };
  };
  const siblingResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      projectId: project.id,
      title: `Sibling quest ${suffix}`,
      notes: "sibling private note",
    },
  });
  expect(siblingResponse.status()).toBe(201);
  const unselectedResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Unselected project ${suffix}`,
    },
  });
  expect(unselectedResponse.status()).toBe(201);
  const { project: unselected } = (await unselectedResponse.json()) as {
    project: { id: string; name: string };
  };
  createdProjectIds.push(unselected.id);
  return {
    project,
    quest,
    sibling: (await siblingResponse.json()).quest,
    unselected,
  };
}

async function clickAction(page: Page, pattern: RegExp) {
  const action = page.getByRole("button", { name: pattern }).first();
  await expect(action).toBeVisible();
  await action.click();
}

async function activateAction(page: Page, pattern: RegExp, keyboard = false) {
  const action = page.getByRole("button", { name: pattern }).first();
  await expect(action).toBeVisible();
  await expect(action).toBeEnabled();
  if (keyboard) {
    await action.focus();
    await action.press("Enter");
  } else {
    await action.click();
  }
}

async function expectPinned(page: Page) {
  await expect(page.locator(".offline-snapshot-controls")).toContainText(
    "Pinned on this device",
  );
}

async function waitForWorkerReady(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const worker = navigator.serviceWorker.controller ?? registration.active;
    if (!worker) throw new Error("No active Momentum service worker.");
    return new Promise<unknown>((resolve, reject) => {
      const channel = new MessageChannel();
      const timer = window.setTimeout(
        () => reject(new Error("Offline shell readiness timed out.")),
        5_000,
      );
      channel.port1.onmessage = (event) => {
        window.clearTimeout(timer);
        resolve(event.data);
      };
      worker.postMessage("momentum-offline-shell-ready", [channel.port2]);
    });
  });
}

async function waitForRedundantCandidate(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const candidate = new Promise<string>((resolve) => {
      const timer = window.setTimeout(() => resolve("timeout"), 10_000);
      const watch = (worker: ServiceWorker | null) => {
        if (!worker) return;
        const finish = () => {
          if (worker.state === "redundant" || worker.state === "activated") {
            window.clearTimeout(timer);
            resolve(worker.state);
          }
        };
        worker.addEventListener("statechange", finish);
        finish();
      };
      registration.addEventListener(
        "updatefound",
        () => watch(registration.installing),
        { once: true },
      );
    });
    await registration.update().catch(() => undefined);
    return candidate;
  });
}

async function outboxRecords(page: Page) {
  return page.evaluate(
    (databaseName) =>
      new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("captures", "readonly");
          const read = transaction.objectStore("captures").getAll();
          read.onerror = () => reject(read.error);
          read.onsuccess = () => {
            resolve(read.result);
            database.close();
          };
        };
      }),
    OUTBOX_DATABASE,
  );
}

function offlineCopy(page: Page, title: string) {
  return page
    .getByRole("navigation", { name: "Pinned offline copies" })
    .getByRole("button", { name: new RegExp(`^${title}\\s`) });
}

async function seedIncompatibleSnapshot(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("momentum-offline-snapshots", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("snapshots", "readwrite");
          transaction.objectStore("snapshots").put({
            key: "project:incompatible",
            schemaVersion: 999,
            kind: "project",
            id: "incompatible",
          });
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
  );
}

test("cold-launches Hideout through the cached offline route without caching workspace data", async ({
  page,
  context,
}) => {
  fixture.setServiceWorkerRevision(4);
  await page.goto(fixture.url("/capture"));
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/service-worker.js", {
      scope: "/",
    });
    await navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  expect(await waitForWorkerReady(page)).toBe(true);

  const cachedPaths = await page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys())
        paths.push(new URL(request.url).pathname);
    }
    return paths;
  });
  expect(cachedPaths).toContain("/offline");
  expect(cachedPaths).not.toContain("/");
  expect(cachedPaths).not.toContain("/workspace");
  expect(cachedPaths.some((path) => path.startsWith("/api/"))).toBe(false);

  await context.setOffline(true);
  try {
    const response = await page.goto(fixture.url("/"), {
      waitUntil: "domcontentloaded",
    });
    expect(response?.fromServiceWorker()).toBe(true);
    expect(response?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe("/offline");
    await expect(
      page.getByRole("heading", { name: "Offline copies", level: 1 }),
    ).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

test("retains a live Hideout HTTP error instead of showing the offline route", async ({
  page,
}) => {
  fixture.setServiceWorkerRevision(4);
  await page.goto(fixture.url("/capture"));
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/service-worker.js", {
      scope: "/",
    });
    await navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  expect(await waitForWorkerReady(page)).toBe(true);
  fixture.setServiceWorkerPreparationFailure(true, ["/"]);
  try {
    const response = await page.goto(fixture.url("/"), {
      waitUntil: "domcontentloaded",
    });
    expect(response?.status()).toBe(503);
    expect(new URL(page.url()).pathname).toBe("/");
    await expect(page.getByText("fixture preparation failure")).toBeVisible();
  } finally {
    fixture.setServiceWorkerPreparationFailure(false);
  }
});

test("pins only the selected project and quest, then reads them after offline reload", async ({
  page,
  request,
  context,
}) => {
  const { project, quest, unselected } = await createWorkspace(request);

  await page.goto(`/quests/projects/${project.id}`);
  expect(await waitForWorkerReady(page)).toBe(true);
  await activateAction(page, /\bpin\b/i, true);
  await expectPinned(page);
  await page.goto(`/quests/${quest.id}`);
  await clickAction(page, /\bpin\b/i);
  await expectPinned(page);

  await page.goto("/offline");
  await expect(offlineCopy(page, project.name)).toHaveCount(1);
  await expect(offlineCopy(page, quest.title)).toHaveCount(1);
  await expect(offlineCopy(page, unselected.name)).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Pinned offline copies" }),
  ).toBeVisible();
  const heading = page.getByRole("heading", {
    name: "Offline copies",
    level: 1,
  });
  for (const width of [320, 393, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(
      await heading.evaluate((element) => element.getBoundingClientRect().left),
    ).toBeGreaterThanOrEqual(12);
  }
  const a11y = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(a11y.violations.map((violation) => violation.id)).toEqual([]);
  await seedIncompatibleSnapshot(page);
  await page.reload();
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("No pinned offline copies")).toHaveCount(0);

  await context.setOffline(true);
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(offlineCopy(page, project.name)).toHaveCount(1);
    await expect(offlineCopy(page, quest.title)).toHaveCount(1);
    await expect(offlineCopy(page, unselected.name)).toHaveCount(0);
  } finally {
    await context.setOffline(false);
  }
});

test("serves narrow no-store project and quest projections", async ({
  request,
}) => {
  const { project, quest, sibling } = await createWorkspace(request);
  const projectResponse = await request.get(
    `/api/offline-snapshots/project/${project.id}`,
  );
  expect(projectResponse.status()).toBe(200);
  expect(projectResponse.headers()["cache-control"]).toBe("no-store");
  const projectSnapshot = (await projectResponse.json()) as {
    project: Record<string, unknown>;
    questSummaries: Array<Record<string, unknown>>;
    selectedQuest: unknown;
  };
  expect(projectSnapshot.project).toMatchObject({ id: project.id });
  expect(projectSnapshot.selectedQuest).toBeNull();
  const selectedSummary = projectSnapshot.questSummaries.find(
    (item) => item.id === quest.id,
  );
  expect(selectedSummary).toMatchObject({ title: quest.title });
  expect(selectedSummary).not.toHaveProperty("notes");
  expect(selectedSummary).not.toHaveProperty("activeRunId");
  const siblingSummary = projectSnapshot.questSummaries.find(
    (item) => item.id === sibling.id,
  );
  expect(siblingSummary).not.toHaveProperty("notes");
  expect(JSON.stringify(projectSnapshot)).not.toContain("sibling private note");

  const questResponse = await request.get(
    `/api/offline-snapshots/quest/${quest.id}`,
  );
  expect(questResponse.status()).toBe(200);
  expect(questResponse.headers()["cache-control"]).toBe("no-store");
  const questSnapshot = (await questResponse.json()) as {
    project: unknown;
    milestones: unknown[];
    questSummaries: unknown[];
    selectedQuest: Record<string, unknown>;
  };
  expect(questSnapshot.project).toBeNull();
  expect(questSnapshot.milestones).toEqual([]);
  expect(questSnapshot.questSummaries).toEqual([]);
  expect(questSnapshot.selectedQuest).toMatchObject({
    id: quest.id,
    notes: "selected quest note",
  });
  expect(JSON.stringify(questSnapshot)).not.toContain(project.name);
  expect(JSON.stringify(questSnapshot)).not.toContain("sibling private note");

  const invalid = await request.get(
    "/api/offline-snapshots/project/not-a-uuid",
  );
  expect(invalid.status()).toBe(400);
  expect(invalid.headers()["cache-control"]).toBe("no-store");
  const missing = await request.get(
    `/api/offline-snapshots/project/${crypto.randomUUID()}`,
  );
  expect(missing.status()).toBe(404);
  expect(missing.headers()["cache-control"]).toBe("no-store");
});

test("rejects an oversized project projection before it reaches the device", async ({
  request,
}) => {
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Oversized offline project ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as {
    project: { id: string };
  };
  createdProjectIds.push(project.id);
  const quests = await Promise.all(
    Array.from({ length: 101 }, (_, index) =>
      request.post("/api/quests", {
        data: {
          requestId: crypto.randomUUID(),
          projectId: project.id,
          title: `Oversized quest ${index}`,
        },
      }),
    ),
  );
  expect(quests.every((response) => response.status() === 201)).toBe(true);
  const snapshot = await request.get(
    `/api/offline-snapshots/project/${project.id}`,
  );
  expect(snapshot.status()).toBe(413);
  expect(snapshot.headers()["cache-control"]).toBe("no-store");
  expect((await snapshot.json()).error).toMatch(/more than 100/i);
});

test("refreshes and removes one local snapshot without changing the server record", async ({
  page,
  request,
  context,
}) => {
  const { project, quest } = await createWorkspace(request);
  await page.goto(`/quests/projects/${project.id}`);
  await clickAction(page, /\bpin\b/i);
  await expectPinned(page);
  await page.goto(`/quests/${quest.id}`);
  await clickAction(page, /\bpin\b/i);
  await expectPinned(page);

  const renamed = `${project.name} refreshed`;
  const projectRead = await request.get(`/api/projects/${project.id}`);
  const current = (await projectRead.json()) as {
    project: { version: number };
  };
  const update = await request.patch(`/api/projects/${project.id}`, {
    data: { version: current.project.version, name: renamed },
  });
  expect(update.ok()).toBeTruthy();

  await page.goto(`/quests/projects/${project.id}`);
  const refreshed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/offline-snapshots/project/${project.id}`,
  );
  const refreshButton = page.getByRole("button", { name: "Refresh copy" });
  await refreshButton.click();
  expect((await refreshed).ok()).toBeTruthy();
  await expect(refreshButton).toBeEnabled();
  await expectPinned(page);

  const secondTab = await context.newPage();
  let respondToRefresh!: () => void;
  let refreshStarted = false;
  const holdRefresh = new Promise<void>((resolve) => {
    respondToRefresh = resolve;
  });
  try {
    await secondTab.goto("/offline");
    await expect(offlineCopy(secondTab, renamed)).toBeVisible();
    await page.route(
      `**/api/offline-snapshots/project/${project.id}`,
      async (route) => {
        refreshStarted = true;
        await holdRefresh;
        await route.continue();
      },
      { times: 1 },
    );
    await page.bringToFront();
    await activateAction(page, /^Refresh copy$/, true);
    await expect.poll(() => refreshStarted).toBe(true);
    await offlineCopy(secondTab, renamed).click();
    await clickAction(secondTab, /^Remove copy$/i);
    await expect(offlineCopy(secondTab, renamed)).toHaveCount(0);
  } finally {
    respondToRefresh();
    await secondTab.close();
  }
  await expect(page.getByText("Not pinned on this device.")).toBeVisible();
  await page.goto("/offline");
  await expect(offlineCopy(page, renamed)).toHaveCount(0);
  expect(
    (await (await request.get(`/api/projects/${project.id}`)).json()).project
      .name,
  ).toBe(renamed);

  await context.setOffline(true);
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(offlineCopy(page, renamed)).toHaveCount(0);
    await expect(offlineCopy(page, quest.title)).toBeVisible();
  } finally {
    await context.setOffline(false);
  }

  await page.goto("/offline");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Clear pinned copies" }).click();
  await expect(page.getByText("No pinned offline copies")).toBeVisible();
});

test("keeps captures out of Cache Storage and preserves the outbox across an update", async ({
  page,
  context,
  request,
}) => {
  const { project, quest } = await createWorkspace(request);
  await page.goto(fixture.url("/capture"));
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  expect(await waitForWorkerReady(page)).toBe(true);

  await page.goto(fixture.url(`/quests/projects/${project.id}`));
  await clickAction(page, /\bpin\b/i);
  await expectPinned(page);
  await page.goto(fixture.url(`/quests/${quest.id}`));
  await clickAction(page, /\bpin\b/i);
  await expectPinned(page);

  await page.goto(fixture.url("/outbox"));
  await page.evaluate(async () => {
    await (window as unknown as { captureOutboxModuleReady: Promise<void> })
      .captureOutboxModuleReady;
    const api = (
      window as unknown as {
        captureOutbox: {
          enqueueCapture: (value: {
            requestId: string;
            text: string;
          }) => Promise<void>;
        };
      }
    ).captureOutbox;
    await api.enqueueCapture({
      requestId: "77777777-7777-4777-8777-777777777711",
      text: "preserve exactly once",
    });
  });

  const privateResponse = await page.evaluate(async () => {
    const response = await fetch("/api/library?m11=private");
    return { status: response.status, body: await response.text() };
  });
  expect(privateResponse.status).toBe(200);
  const cachesBefore = await page.evaluate(async () => {
    const entries: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) entries.push(request.url);
    }
    return entries;
  });
  expect(
    cachesBefore.some((url) => new URL(url).pathname.startsWith("/api/")),
  ).toBe(false);

  fixture.setLibraryHandler(async (fixtureRequest) => {
    if (fixtureRequest.method !== "POST")
      return { status: 200, body: { items: [] } };
    if (
      fixture.libraryRequests().filter(({ method }) => method === "POST")
        .length === 1
    )
      return { status: 503, body: { error: "interrupted" } };
    return {
      status: 201,
      body: {
        item: {
          id: "m11-canonical-capture",
          body: "preserve exactly once",
          userComment: null,
          title: "preserve exactly once",
          kind: "Note",
          version: 1,
        },
      },
    };
  });
  await page.evaluate(async () => {
    const api = (
      window as unknown as {
        captureOutbox: { syncCaptureOutbox: () => Promise<unknown> };
      }
    ).captureOutbox;
    await api.syncCaptureOutbox();
  });
  expect(await outboxRecords(page)).toMatchObject([
    { requestId: "77777777-7777-4777-8777-777777777711" },
  ]);

  fixture.setServiceWorkerRevision(3);
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const previous = navigator.serviceWorker.controller;
    const changed = new Promise<void>((resolve) =>
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => resolve(),
        {
          once: true,
        },
      ),
    );
    await registration.update();
    await changed;
    if (navigator.serviceWorker.controller === previous)
      throw new Error("The old service worker still controls the page.");
  });
  expect(await waitForWorkerReady(page)).toBe(true);
  expect(await outboxRecords(page)).toMatchObject([
    { requestId: "77777777-7777-4777-8777-777777777711" },
  ]);
  const replay = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        captureOutbox: { syncCaptureOutbox: () => Promise<unknown> };
      }
    ).captureOutbox;
    return api.syncCaptureOutbox();
  });
  expect(await outboxRecords(page)).toEqual([]);
  expect(replay).toMatchObject({
    acknowledged: [{ item: { id: "m11-canonical-capture" } }],
  });
  const replayedIds = fixture
    .libraryRequests()
    .filter(({ method }) => method === "POST")
    .map(({ json }) => (json as { requestId: string }).requestId);
  expect(replayedIds).toHaveLength(2);
  expect(new Set(replayedIds).size).toBe(1);

  const cachesAfter = await page.evaluate(async () => {
    const entries: Array<{ url: string; body: string }> = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        entries.push({ url: request.url, body: await response!.text() });
      }
    }
    return entries;
  });
  expect(
    cachesAfter.some(({ url }) => new URL(url).pathname.startsWith("/api/")),
  ).toBe(false);
  expect(
    cachesAfter.some(({ body }) => body.includes("preserve exactly once")),
  ).toBe(false);
  expect(
    cachesAfter.some(
      ({ body }) => body.includes(project.name) || body.includes(quest.title),
    ),
  ).toBe(false);
  await context.setOffline(true);
  try {
    await page.goto(fixture.url("/offline"), { waitUntil: "domcontentloaded" });
    await expect(offlineCopy(page, project.name)).toHaveCount(1);
    await expect(offlineCopy(page, quest.title)).toHaveCount(1);
  } finally {
    await context.setOffline(false);
  }
});

test("rejects an interrupted service-worker preparation without replacing the active worker", async ({
  page,
}) => {
  await page.goto(fixture.url("/capture"));
  await page.reload({ waitUntil: "domcontentloaded" });
  expect(await waitForWorkerReady(page)).toBe(true);
  const before = await page.evaluate(async () => ({
    controller: navigator.serviceWorker.controller?.scriptURL,
    caches: await caches.keys(),
  }));
  fixture.setServiceWorkerRevision(3);
  fixture.setServiceWorkerPreparationFailure(true);
  try {
    const candidate = await waitForRedundantCandidate(page);
    const update = await page.evaluate(async () => ({
      controller: navigator.serviceWorker.controller?.scriptURL,
      caches: await caches.keys(),
    }));
    expect(update.controller).toBe(before.controller);
    expect(update.caches).toEqual(before.caches);
    expect(candidate).toBe("redundant");
  } finally {
    fixture.setServiceWorkerPreparationFailure(false);
  }
});

test("preserves the active shell when a same-cache candidate install fails", async ({
  page,
  context,
}) => {
  await page.goto(fixture.url("/capture"));
  await page.reload({ waitUntil: "domcontentloaded" });
  expect(await waitForWorkerReady(page)).toBe(true);
  await page.goto(fixture.url("/outbox"));
  await page.evaluate(async () => {
    await (window as unknown as { captureOutboxModuleReady: Promise<void> })
      .captureOutboxModuleReady;
    const api = (
      window as unknown as {
        captureOutbox: {
          enqueueCapture: (value: {
            requestId: string;
            text: string;
          }) => Promise<void>;
        };
      }
    ).captureOutbox;
    await api.enqueueCapture({
      requestId: "88888888-8888-4888-8888-888888888881",
      text: "same-cache candidate",
    });
  });
  const before = await page.evaluate(async () => ({
    controller: navigator.serviceWorker.controller?.scriptURL,
    capture: Boolean(
      await caches.match("/capture", {
        cacheName: "momentum-capture-shell-v2",
      }),
    ),
  }));
  expect(before.capture).toBe(true);
  fixture.setServiceWorkerRevision(2);
  fixture.setServiceWorkerScriptSuffix("/* same-cache candidate */");
  fixture.setServiceWorkerPreparationFailure(true, ["/offline"]);
  try {
    expect(await waitForRedundantCandidate(page)).toBe("redundant");
    const after = await page.evaluate(async () => ({
      controller: navigator.serviceWorker.controller?.scriptURL,
      capture: Boolean(
        await caches.match("/capture", {
          cacheName: "momentum-capture-shell-v2",
        }),
      ),
    }));
    expect(after.controller).toBe(before.controller);
    expect(after.capture).toBe(true);
    await context.setOffline(true);
    await page.goto(fixture.url("/capture"), {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "same-cache candidate",
    );
    await page.goto(fixture.url("/offline"), {
      waitUntil: "domcontentloaded",
    });
    await expect(
      page.getByRole("heading", { name: "Offline copies", level: 1 }),
    ).toBeVisible();
    expect(await outboxRecords(page)).toMatchObject([
      {
        requestId: "88888888-8888-4888-8888-888888888881",
        text: "same-cache candidate",
      },
    ]);
  } finally {
    await context.setOffline(false);
    fixture.setServiceWorkerPreparationFailure(false);
    fixture.setServiceWorkerScriptSuffix("");
  }
});

test("keeps capture usable online while a first install cannot prepare offline work", async ({
  page,
}) => {
  fixture.setServiceWorkerPreparationFailure(true, ["/offline"]);
  try {
    await page.goto(fixture.url("/capture"));
    await expect(page.getByLabel("What did you find?")).toBeVisible();
    await expect(page.getByRole("link", { name: "Offline work" })).toHaveCount(
      0,
    );
    await page
      .getByLabel("What did you find?")
      .fill("online despite blocked offline");
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to Library");
  } finally {
    fixture.setServiceWorkerPreparationFailure(false);
  }
});

test("reports a truthful storage failure when a snapshot cannot be written", async ({
  page,
  request,
}) => {
  const { project } = await createWorkspace(request);
  await page.goto(`/quests/projects/${project.id}`);
  await page.evaluate(() => {
    const originalPut = IDBObjectStore.prototype.put;
    Object.defineProperty(IDBObjectStore.prototype, "put", {
      configurable: true,
      value: function (
        this: IDBObjectStore,
        ...args: Parameters<IDBObjectStore["put"]>
      ) {
        if (this.name !== "snapshots") return originalPut.apply(this, args);
        throw new DOMException(
          "Synthetic quota exceeded",
          "QuotaExceededError",
        );
      },
    });
    (
      window as unknown as { restoreSnapshotPut: () => void }
    ).restoreSnapshotPut = () => {
      Object.defineProperty(IDBObjectStore.prototype, "put", {
        configurable: true,
        value: originalPut,
      });
    };
  });
  await clickAction(page, /\bpin\b/i);
  await expect(
    page.locator(".offline-snapshot-controls").getByRole("alert"),
  ).toContainText("This device has no room for another offline copy.");
  await page.evaluate(() =>
    (
      window as unknown as { restoreSnapshotPut: () => void }
    ).restoreSnapshotPut(),
  );
});
