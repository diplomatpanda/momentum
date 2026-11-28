import { expect, test } from "@playwright/test";

async function outboxCount(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open("momentum-capture-outbox");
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
      new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open("momentum-capture-outbox");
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
  );
}

test.describe("M5 durable capture shell", () => {
  test("manifest exposes an Android POST share target", async ({ request }) => {
    const response = await request.get("/manifest.webmanifest");
    expect(response.ok()).toBeTruthy();
    const manifest = await response.json();
    expect(manifest.start_url).toBe("/");
    expect(manifest.id).toBe("/capture");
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
    expect(worker).toContain('const SHELL_DOCUMENTS = ["/share", "/offline"]');
    expect(worker).not.toContain("const TASK_CAPTURE_DOCUMENT");
    expect(worker).not.toContain('params.set("text"');
  });

  test("keeps an exact draft in IndexedDB when the API is unavailable", async ({
    page,
  }) => {
    await page.goto("/?capture=1");
    await page.route("**/api/library", (route) => route.abort());
    const draft =
      "https://example.test/a?one=1&two=2\nremember this exact line";
    await page
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await page.locator("#capture-input").fill(draft);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("Queued on this device", { exact: false }).first(),
    ).toBeVisible();
    expect(await outboxCount(page)).toBe(1);
    await page.reload();
    expect(await outboxRecords(page)).toMatchObject([
      { text: draft, status: "pending" },
    ]);
  });

  test("removes a queued request only after the Library acknowledges it", async ({
    page,
  }) => {
    await page.goto("/");
    let attempts = 0;
    await page.route("**/api/library**", (route) => {
      if (route.request().method() === "PATCH") {
        return route.fulfill({ status: 200, body: "{}" });
      }
      attempts += 1;
      if (attempts === 1) return route.abort();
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
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await dialog
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await dialog.locator("#capture-input").fill("a queued draft");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("Queued on this device", { exact: false }).first(),
    ).toBeVisible();
    expect(await outboxRecords(page)).toMatchObject([
      { text: "a queued draft", status: "pending" },
    ]);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      page.getByText("Saved to Library", { exact: true }).first(),
    ).toBeVisible();
    expect(await outboxCount(page)).toBe(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  });

  test("prefills a share draft without saving it", async ({ page }) => {
    await page.goto(
      "/share?title=Read%20later&text=Exact%20shared%20text&url=https%3A%2F%2Fexample.test%2Farticle",
    );
    await expect(
      page.getByRole("heading", { name: "Save something for later" }),
    ).toBeVisible();
    await expect(page.locator(".crumb strong")).toHaveText("Capture");
    await expect(page.getByLabel("What did you find?")).toHaveValue("");
    await expect(page.getByLabel("What did you find?")).not.toHaveValue(
      "example.test",
    );
    expect(await outboxCount(page)).toBe(0);
  });

  test("browser share protocol stores the body behind an opaque draft id", async ({
    page,
  }) => {
    await page.goto("/");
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
      await page.goto("/");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(viewport.width);
      await expect(
        page.getByRole("button", { name: "Capture", exact: true }).first(),
      ).toBeVisible();
    }
  });

  test("offline reload keeps the capture form interactive", async ({
    page,
  }) => {
    await page.goto("/");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await dialog
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await dialog.locator("#capture-input").fill("warmup");
    await expect(
      dialog.getByRole("button", { name: "Save", exact: true }),
    ).toBeEnabled();
    await page.evaluate(() => navigator.serviceWorker?.ready);
    await page.context().setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "Offline copies", level: 1 }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Capture", exact: true }).click();
    const offlineDialog = page.getByRole("dialog", { name: "Quick capture" });
    await expect(offlineDialog.locator("#capture-input")).toBeVisible();
    await expect(
      offlineDialog.getByRole("button", { name: "Save", exact: true }),
    ).toBeVisible();
    await offlineDialog
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await offlineDialog.locator("#capture-input").fill("typed while offline");
    await offlineDialog
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
    expect(await outboxCount(page)).toBe(1);
    await page.context().setOffline(false);
  });

  test("offline legacy capture launch falls back to the cached dashboard shell", async ({
    page,
    context,
  }) => {
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker?.ready);
    await context.setOffline(true);
    try {
      const response = await page.goto("/capture?type=task", {
        waitUntil: "domcontentloaded",
      });
      expect(response?.ok()).toBe(true);
      expect(response?.fromServiceWorker()).toBe(true);
      await expect(page).toHaveURL(/\/offline$/);
      await expect(
        page.getByRole("dialog", { name: "Quick capture" }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("dialog", { name: "Quick capture" })
          .getByRole("combobox", { name: "Type", exact: true }),
      ).toHaveValue("task");
    } finally {
      await context.setOffline(false);
    }
  });
});
