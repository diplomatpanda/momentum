import { expect, test, type Page } from "@playwright/test";
import { M10LoopbackFixture } from "./fixtures/m10-loopback";

test.describe.configure({ mode: "serial" });

let fixture: M10LoopbackFixture;

test.beforeAll(async () => {
  fixture = await M10LoopbackFixture.create();
});

test.afterAll(async () => {
  await fixture.close();
});

async function clearOutbox(page: Page) {
  await page.goto(fixture.url("/outbox"));
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase("momentum-capture-outbox");
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () =>
          reject(new Error("Task outbox delete blocked."));
      }),
  );
}

async function openTaskCapture(page: Page) {
  await page.goto(fixture.url("/?capture=task"));
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Type", exact: true }),
  ).toHaveValue("task");
}

async function taskRows(page: Page) {
  return page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open("momentum-capture-outbox", 2);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("tasks", "readonly");
          const read = transaction.objectStore("tasks").getAll();
          read.onsuccess = () => {
            database.close();
            resolve(read.result);
          };
          read.onerror = () => reject(read.error);
        };
      }),
  );
}

async function seedLibraryRow(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("momentum-capture-outbox", 2);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("captures")) {
            const captures = database.createObjectStore("captures", {
              keyPath: "requestId",
            });
            captures.createIndex("status", "status", { unique: false });
            captures.createIndex("createdAt", "createdAt", { unique: false });
          }
          if (!database.objectStoreNames.contains("tasks")) {
            const tasks = database.createObjectStore("tasks", {
              keyPath: "requestId",
            });
            tasks.createIndex("status", "status", { unique: false });
            tasks.createIndex("createdAt", "createdAt", { unique: false });
          }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("captures", "readwrite");
          transaction.objectStore("captures").put({
            requestId: "88888888-8888-4888-8888-888888888888",
            text: "existing library draft",
            context: "keep this row in the Library flow",
            createdAt: Date.now(),
            status: "pending",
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

async function seedLegacyLibraryRow(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("momentum-capture-outbox", 1);
        request.onupgradeneeded = () => {
          const captures = request.result.createObjectStore("captures", {
            keyPath: "requestId",
          });
          captures.createIndex("status", "status", { unique: false });
          captures.createIndex("createdAt", "createdAt", { unique: false });
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction("captures", "readwrite");
          transaction.objectStore("captures").put({
            requestId: "77777777-7777-4777-8777-777777777777",
            text: "legacy library row",
            context: "created before the task store existed",
            createdAt: Date.now(),
            status: "pending",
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

const taskResponse = {
  id: "99999999-9999-4999-8999-999999999999",
  title: "Ship the task capture",
  notes: "Verify the receipt",
  version: 1,
};

test("saves a task and exposes its receipt", async ({ page }) => {
  await clearOutbox(page);
  await page.route("**/api/tasks", async (route) => {
    await route.fulfill({ status: 201, json: { task: taskResponse } });
  });
  await openTaskCapture(page);
  await page.locator("#capture-input").fill(taskResponse.title);
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeEnabled();
  await page.locator("#capture-context").fill(taskResponse.notes);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("link", { name: "Open task" })).toHaveAttribute(
    "href",
    `/tasks/${taskResponse.id}`,
  );
  expect(await taskRows(page)).toEqual([]);
});

test("keeps a task queued when a successful response is malformed", async ({
  page,
}) => {
  await clearOutbox(page);
  let attempts = 0;
  await page.route("**/api/tasks", async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({ status: 201, json: { task: { id: "missing" } } });
      return;
    }
    await route.fulfill({ status: 201, json: { task: taskResponse } });
  });
  await openTaskCapture(page);
  await page.locator("#capture-input").fill(taskResponse.title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Queued on this device" }),
  ).toContainText("Queued on this device");
  expect(await taskRows(page)).toMatchObject([
    { title: taskResponse.title, status: "pending" },
  ]);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("link", { name: "Open task" })).toBeVisible();
  expect(await taskRows(page)).toEqual([]);
});

test("reopens a rejected task draft and replaces it after editing", async ({
  page,
}) => {
  await clearOutbox(page);
  let attempts = 0;
  await page.route("**/api/tasks", async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({
        status: 400,
        json: { error: "Title needs revision." },
      });
      return;
    }
    await route.fulfill({ status: 201, json: { task: taskResponse } });
  });
  await openTaskCapture(page);
  await page.locator("#capture-input").fill("Rejected task draft");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Quick capture" }).getByRole("alert"),
  ).toContainText("Title needs revision.");
  expect(await taskRows(page)).toMatchObject([
    { title: "Rejected task draft", status: "rejected" },
  ]);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#capture-input")).toHaveValue(
    "Rejected task draft",
  );
  await page.locator("#capture-input").fill(taskResponse.title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("link", { name: "Open task" })).toBeVisible();
  expect(await taskRows(page)).toEqual([]);
});

test("replays a task after a lost response and survives an offline reload", async ({
  page,
  context,
}) => {
  await clearOutbox(page);
  let attempts = 0;
  await page.route("**/api/tasks", async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.abort("connectionreset");
      return;
    }
    await route.fulfill({ status: 201, json: { task: taskResponse } });
  });
  await openTaskCapture(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/service-worker.js", {
      scope: "/",
    });
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#capture-input").fill(taskResponse.title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Queued on this device" }),
  ).toContainText("Queued on this device");
  expect(await taskRows(page)).toMatchObject([
    { title: taskResponse.title, status: "pending" },
  ]);

  await context.setOffline(true);
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "Offline copies", level: 1 }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Capture", exact: true }).click();
    await page.getByText("Queued captures (1)", { exact: true }).click();
    await expect(page.getByText("Task · " + taskResponse.title)).toBeVisible();
    expect(await taskRows(page)).toMatchObject([
      { title: taskResponse.title, status: "pending" },
    ]);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    await context.setOffline(false);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("link", { name: "Open task" })).toBeVisible();
  expect(await taskRows(page)).toEqual([]);
  expect(attempts).toBeGreaterThanOrEqual(2);
});

test("syncs a queued task after moving to another screen", async ({ page }) => {
  await clearOutbox(page);
  let attempts = 0;
  await page.route("**/api/tasks", async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.abort("connectionreset");
      return;
    }
    await route.fulfill({ status: 201, json: { task: taskResponse } });
  });
  await openTaskCapture(page);
  await page.locator("#capture-input").fill(taskResponse.title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Queued on this device" }),
  ).toContainText("Queued on this device");
  expect(await taskRows(page)).toMatchObject([
    { title: taskResponse.title, status: "pending" },
  ]);

  await page.goto(fixture.url("/"), { waitUntil: "domcontentloaded" });
  await expect.poll(() => taskRows(page)).toEqual([]);
  expect(attempts).toBeGreaterThanOrEqual(2);
});

test("keeps pre-existing Library outbox rows on the Library path", async ({
  page,
}) => {
  await clearOutbox(page);
  await seedLibraryRow(page);
  const libraryRequests: unknown[] = [];
  const taskRequests: unknown[] = [];
  await page.route("**/api/library", async (route) => {
    libraryRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 201,
      json: {
        item: {
          id: "library-receipt",
          body: "existing library draft",
          userComment: "keep this row in the Library flow",
          title: "existing library draft",
          kind: "Note",
          version: 1,
        },
      },
    });
  });
  await page.route("**/api/tasks", async (route) => {
    taskRequests.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { task: taskResponse } });
  });
  await openTaskCapture(page);
  await page.locator("#capture-input").fill(taskResponse.title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("link", { name: "Open task" })).toBeVisible();
  await expect.poll(() => libraryRequests.length).toBe(1);
  expect(libraryRequests[0]).toMatchObject({
    requestId: "88888888-8888-4888-8888-888888888888",
    text: "existing library draft",
  });
  expect(taskRequests[0]).toMatchObject({
    title: taskResponse.title,
  });
  expect(taskRequests[0]).not.toHaveProperty("text");
});

test("upgrades a legacy v1 Library row while adding a durable Task row", async ({
  page,
}) => {
  await clearOutbox(page);
  await seedLegacyLibraryRow(page);
  await page.route("**/api/library", async (route) => {
    await route.abort("internetdisconnected");
  });
  await page.route("**/api/tasks", async (route) => {
    await route.abort("internetdisconnected");
  });
  await openTaskCapture(page);
  await page.locator("#capture-input").fill(taskResponse.title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Queued on this device" }),
  ).toContainText("Queued on this device");
  const records = await page.evaluate(
    () =>
      new Promise<{ captures: unknown[]; tasks: unknown[] }>(
        (resolve, reject) => {
          const request = indexedDB.open("momentum-capture-outbox", 2);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const database = request.result;
            const transaction = database.transaction(
              ["captures", "tasks"],
              "readonly",
            );
            const captures = transaction.objectStore("captures").getAll();
            const tasks = transaction.objectStore("tasks").getAll();
            transaction.oncomplete = () => {
              database.close();
              resolve({ captures: captures.result, tasks: tasks.result });
            };
            transaction.onerror = () => reject(transaction.error);
          };
        },
      ),
  );
  expect(records.captures).toMatchObject([
    { requestId: "77777777-7777-4777-8777-777777777777" },
  ]);
  expect(records.tasks).toMatchObject([{ title: taskResponse.title }]);
});
