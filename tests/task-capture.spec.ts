import { expect, test } from "@playwright/test";
import { M10LoopbackFixture } from "./fixtures/m10-loopback";

test("continues replaying a legacy queued Task beside the Library queue", async ({
  page,
}) => {
  const fixture = await M10LoopbackFixture.create();
  const taskId = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const libraryId = crypto.randomUUID();
  const task = {
    id: taskId,
    title: "Legacy offline task",
    notes: "Keep the existing notes",
    version: 1,
  };
  const taskRequests: unknown[] = [];
  const libraryRequests: unknown[] = [];
  try {
    await page.goto(fixture.url("/outbox"));
    await page.evaluate(
      async ({ task, requestId, libraryId }) => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("momentum-capture-outbox", 1);
          request.onupgradeneeded = () => {
            const store = request.result.createObjectStore("captures", {
              keyPath: "requestId",
            });
            store.createIndex("status", "status");
            store.createIndex("createdAt", "createdAt");
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => resolve(request.result);
        });
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction("captures", "readwrite");
          transaction.objectStore("captures").put({
            requestId: libraryId,
            text: "Library capture from the v1 queue",
            status: "pending",
            createdAt: Date.now(),
            quickCapture: true,
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        });
        database.close();
        const modulePath = "/capture-storage";
        const { openCaptureDatabase } = await import(modulePath);
        const upgraded: IDBDatabase = await openCaptureDatabase();
        await new Promise<void>((resolve, reject) => {
          const transaction = upgraded.transaction("tasks", "readwrite");
          transaction.objectStore("tasks").put({
            requestId,
            title: task.title,
            notes: task.notes,
            status: "pending",
            createdAt: Date.now(),
            quickCapture: true,
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        });
        upgraded.close();
      },
      { task, requestId, libraryId },
    );
    await page.route("**/api/tasks", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      taskRequests.push(route.request().postDataJSON());
      if (taskRequests.length === 1) return route.abort("connectionreset");
      await route.fulfill({ status: 200, json: { task } });
    });
    await page.route("**/api/library", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const payload = route.request().postDataJSON();
      libraryRequests.push(payload);
      await route.fulfill({
        status: 201,
        json: {
          item: {
            id: crypto.randomUUID(),
            body: payload.text,
            title: payload.text,
            userComment: null,
            kind: "Note",
            version: 1,
          },
        },
      });
    });
    await page.goto(fixture.url("/"));
    await expect.poll(() => taskRequests.length).toBeGreaterThanOrEqual(1);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByRole("link", { name: "Open task" })).toHaveAttribute(
      "href",
      `/tasks/${taskId}`,
    );
    expect(taskRequests).toEqual([
      { requestId, title: task.title, notes: task.notes },
      { requestId, title: task.title, notes: task.notes },
    ]);
    expect(libraryRequests).toEqual([
      expect.objectContaining({
        requestId: libraryId,
        text: "Library capture from the v1 queue",
      }),
    ]);
  } finally {
    await fixture.close();
  }
});
