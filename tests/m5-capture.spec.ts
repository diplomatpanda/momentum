import { expect, test } from "@playwright/test";

async function outboxCount(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open("momentum-capture-outbox", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const transaction = request.result.transaction(
            "captures",
            "readonly",
          );
          const count = transaction.objectStore("captures").count();
          count.onsuccess = () => resolve(count.result);
          count.onerror = () => reject(count.error);
        };
      }),
  );
}

async function outboxRecords(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      new Promise<
        { requestId: string; text: string; context?: string; status: string }[]
      >((resolve, reject) => {
        const request = indexedDB.open("momentum-capture-outbox", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const transaction = request.result.transaction(
            "captures",
            "readonly",
          );
          const cursor = transaction.objectStore("captures").getAll();
          cursor.onsuccess = () => resolve(cursor.result);
          cursor.onerror = () => reject(cursor.error);
        };
      }),
  );
}

test.describe("M5 durable capture shell", () => {
  test("manifest exposes an Android POST share target", async ({ request }) => {
    const response = await request.get("/manifest.webmanifest");
    expect(response.ok()).toBeTruthy();
    const manifest = await response.json();
    expect(manifest.start_url).toBe("/capture");
    expect(manifest.share_target).toMatchObject({
      action: "/share",
      method: "POST",
      enctype: "application/x-www-form-urlencoded",
    });
    expect(manifest.share_target.params).toEqual({
      title: "title",
      text: "text",
      url: "url",
    });
    const worker = await (await request.get("/service-worker.js")).text();
    expect(worker).toContain('indexedDB.open("momentum-share-drafts"');
    expect(worker).toContain("/share?draft=");
    expect(worker).not.toContain('params.set("text"');
  });

  test("keeps an exact draft in IndexedDB when the API is unavailable", async ({
    page,
  }) => {
    await page.goto("/capture");
    await page.route("**/api/library", (route) => route.abort());
    const draft =
      "https://example.test/a?one=1&two=2\nremember this exact line";
    await page.getByLabel("What did you find?").fill(draft);
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(
      page.locator(".standalone-capture").getByRole("status"),
    ).toContainText("Queued on this device");
    expect(await outboxCount(page)).toBe(1);
    await page.reload();
    expect(await outboxCount(page)).toBe(1);
    await expect(page.getByLabel("What did you find?")).toHaveValue(draft);
  });

  test("removes a queued request only after the Library acknowledges it", async ({
    page,
  }) => {
    await page.goto("/capture");
    await page.route("**/api/library**", (route) => {
      if (route.request().method() === "PATCH") {
        return route.fulfill({ status: 200, body: "{}" });
      }
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          item: {
            id: "capture-test",
            body: "a queued draft",
            userComment: null,
            title: "a queued draft",
            kind: "Note",
            version: 1,
          },
        }),
      });
    });
    await page.getByLabel("What did you find?").fill("a queued draft");
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(page.getByRole("status")).toContainText("Saved to Library");
    expect(await outboxCount(page)).toBe(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("status")).toContainText("Capture archived");
  });

  test("keeps the standalone draft when a success response lacks the saved item", async ({
    page,
  }) => {
    await page.goto("/capture");
    await page.route("**/api/library", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({}),
      }),
    );
    const draft = "Malformed acknowledgement " + crypto.randomUUID();
    await page.getByLabel("What did you find?").fill(draft);
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(
      page.locator(".standalone-capture").getByRole("alert"),
    ).toBeVisible();
    await expect(page.getByLabel("What did you find?")).toHaveValue(draft);
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect(await outboxRecords(page)).toHaveLength(1);
    await page.reload();
    await expect(page.getByLabel("What did you find?")).toHaveValue(draft);
    expect(await outboxRecords(page)).toHaveLength(1);
  });

  test("does not auto-replay a permanently rejected queued capture", async ({
    page,
  }) => {
    await page.goto("/capture");
    let posts = 0;
    await page.route("**/api/library", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      return route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ error: "Source needs correction." }),
      });
    });
    const draft = "Rejected queued capture " + crypto.randomUUID();
    await page.getByLabel("What did you find?").fill(draft);
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(
      page.locator(".standalone-capture").getByRole("alert"),
    ).toContainText("Source needs correction");
    expect(await outboxRecords(page)).toHaveLength(1);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(250);
    expect(posts).toBe(1);
    expect(await outboxRecords(page)).toHaveLength(1);
  });

  test("the in-app capture also retains a malformed acknowledgement", async ({
    page,
  }) => {
    await page.goto("/");
    await page.route("**/api/library", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({}),
      }),
    );
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    const draft = "Camp malformed acknowledgement " + crypto.randomUUID();
    await dialog.getByLabel("What did you find?").fill(draft);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByLabel("What did you find?")).toHaveValue(draft);
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect(await outboxRecords(page)).toHaveLength(1);
  });

  test("background sync keeps a queued draft after a malformed acknowledgement", async ({
    page,
  }) => {
    await page.goto("/capture");
    await page.route("**/api/library", (route) => route.abort());
    const draft = "Background malformed acknowledgement " + crypto.randomUUID();
    await page.getByLabel("What did you find?").fill(draft);
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(
      page.locator(".standalone-capture").getByRole("status"),
    ).toContainText("Queued on this device");
    await page.unroute("**/api/library");
    let replayStarted = false;
    await page.route(
      "**/api/library",
      (route) => (
        (replayStarted = true),
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({}),
        })
      ),
    );
    const replay = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/library",
    );
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await replay;
    await page.waitForTimeout(250);
    expect(replayStarted).toBe(true);
    expect(await outboxRecords(page)).toHaveLength(1);
    await expect(page.getByLabel("What did you find?")).toHaveValue(draft);
  });

  test("a definitive rejection is corrected with a new request ID", async ({
    page,
  }) => {
    await page.goto("/capture");
    const requestIds: string[] = [];
    await page.route("**/api/library", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const requestId = route.request().postDataJSON().requestId as string;
      requestIds.push(requestId);
      if (requestIds.length === 1)
        return route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: "Source needs correction." }),
        });
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          item: {
            id: "corrected-capture",
            version: 1,
            body: "Corrected capture",
            userComment: null,
            title: "Corrected capture",
            kind: "Note",
          },
        }),
      });
    });
    await page.getByLabel("What did you find?").fill("Rejected source");
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(
      page.locator(".standalone-capture").getByRole("alert"),
    ).toContainText("Source needs correction");
    await page.getByLabel("What did you find?").fill("Corrected capture");
    await page
      .getByRole("button", { name: /^(Retry save|Save to Library)$/ })
      .click();
    await expect(
      page.locator(".standalone-capture").getByRole("status"),
    ).toContainText("Saved");
    expect(requestIds).toHaveLength(2);
    expect(requestIds[0]).not.toBe(requestIds[1]);
    expect(await outboxRecords(page)).toHaveLength(0);
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  });

  test("retains a request conflict for the same-request retry flow", async ({
    page,
  }) => {
    await page.goto("/capture");
    const requestIds: string[] = [];
    await page.route("**/api/library", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      requestIds.push(route.request().postDataJSON().requestId as string);
      if (requestIds.length === 1)
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: "Request already used." }),
        });
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          item: {
            id: "conflict-retried-capture",
            version: 1,
            body: "Conflict retried capture",
            userComment: null,
            title: "Conflict retried capture",
            kind: "Note",
          },
        }),
      });
    });
    await page
      .getByLabel("What did you find?")
      .fill("Conflict retried capture");
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(
      page.getByRole("button", { name: "Retry sync" }),
    ).toBeVisible();
    expect(await outboxRecords(page)).toHaveLength(1);
    await page.getByRole("button", { name: "Retry sync" }).click();
    await expect(
      page.locator(".standalone-capture").getByRole("status"),
    ).toContainText("saved");
    expect(requestIds).toHaveLength(2);
    expect(requestIds[0]).toBe(requestIds[1]);
    expect(await outboxRecords(page)).toHaveLength(0);
  });

  for (const responseStatus of [408, 429, 500]) {
    test(`retains a transient ${responseStatus} capture for retry`, async ({
      page,
    }) => {
      await page.goto("/capture");
      let posts = 0;
      await page.route("**/api/library", (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts += 1;
        return route.fulfill({
          status: responseStatus,
          contentType: "application/json",
          body: JSON.stringify({ error: `Temporary ${responseStatus}` }),
        });
      });
      const draft = `Transient capture ${responseStatus} ${crypto.randomUUID()}`;
      await page.getByLabel("What did you find?").fill(draft);
      await page.getByRole("button", { name: "Save to Library" }).click();
      await expect(
        page.locator(".standalone-capture").getByRole("status"),
      ).toContainText("Queued on this device");
      expect(posts).toBe(1);
      expect(await outboxRecords(page)).toHaveLength(1);
      await page.reload();
      expect(await outboxRecords(page)).toHaveLength(1);
      await expect(page.getByLabel("What did you find?")).toHaveValue(draft);
    });
  }

  test("prefills a share draft without saving it", async ({ page }) => {
    await page.goto(
      "/share?title=Read%20later&text=Exact%20shared%20text&url=https%3A%2F%2Fexample.test%2Farticle",
    );
    await expect(
      page.getByRole("heading", { name: "Save something for later" }),
    ).toBeVisible();
    await expect(page.getByLabel("What did you find?")).toHaveValue("");
    await expect(page.getByLabel("What did you find?")).not.toHaveValue(
      "example.test",
    );
    expect(await outboxCount(page)).toBe(0);
  });

  test("offline Android share queues and reloads from its stable handoff ID", async ({
    page,
  }) => {
    await page.goto("/capture");
    await page.evaluate(() => navigator.serviceWorker?.ready);
    const draftId = crypto.randomUUID();
    await page.evaluate(
      (id) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open("momentum-share-drafts", 1);
          request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains("drafts"))
              request.result.createObjectStore("drafts", { keyPath: "id" });
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const transaction = request.result.transaction(
              "drafts",
              "readwrite",
            );
            transaction.objectStore("drafts").put({
              id,
              draft: {
                title: "Offline shared note",
                text: "Exact shared note",
                url: "https://example.test/shared",
              },
            });
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
          };
        }),
      draftId,
    );
    await page.goto(`/share?draft=${draftId}`);
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "Exact shared note\nhttps://example.test/shared",
    );
    await page.route("**/api/library", (route) => route.abort());
    await page
      .getByRole("button", { name: /^(Retry save|Save to Library)$/ })
      .click();
    await expect(
      page.locator(".standalone-capture").getByRole("status"),
    ).toContainText("Queued on this device");
    expect((await outboxRecords(page))[0].requestId).toBe(draftId);
    await page.context().setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "Exact shared note\nhttps://example.test/shared",
    );
    expect((await outboxRecords(page))[0].requestId).toBe(draftId);
    await page.context().setOffline(false);
  });

  test("browser share protocol stores the body behind an opaque draft id", async ({
    page,
  }) => {
    await page.goto("/capture");
    await page.evaluate(() => navigator.serviceWorker?.ready);
    await page.reload();
    const redirect = await page.evaluate(async () => {
      const response = await fetch("/share", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          title: "A private title",
          text: "An exact private body",
          url: "https://example.test/private",
        }),
      });
      return {
        status: response.status,
        location: new URL(response.url).pathname + new URL(response.url).search,
      };
    });
    expect(redirect.status).toBe(200);
    expect(redirect.location).toMatch(/^\/share\?draft=[0-9a-f-]+$/);
    expect(redirect.location).not.toContain("private");
    await page.goto(redirect.location!);
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "An exact private body\nhttps://example.test/private",
    );
    await page.reload();
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "An exact private body\nhttps://example.test/private",
    );
    await page.context().setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "An exact private body\nhttps://example.test/private",
    );
  });

  test("capture shell stays usable without horizontal overflow on phone and desktop", async ({
    page,
  }) => {
    for (const viewport of [
      { width: 393, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/capture");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(viewport.width);
      await expect(
        page.getByRole("button", { name: "Save to Library" }),
      ).toBeVisible();
    }
  });

  test("offline reload keeps the capture form interactive", async ({
    page,
  }) => {
    await page.goto("/capture");
    await page.getByLabel("What did you find?").fill("warmup");
    await expect(
      page.getByRole("button", { name: "Save to Library" }),
    ).toBeEnabled();
    await page.evaluate(() => navigator.serviceWorker?.ready);
    await page.context().setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("What did you find?")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save to Library" }),
    ).toBeVisible();
    await page.getByLabel("What did you find?").fill("typed while offline");
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
    expect(await outboxCount(page)).toBe(1);
    await page.context().setOffline(false);
  });
});
