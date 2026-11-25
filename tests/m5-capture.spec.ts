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

test.describe("M5 durable capture shell", () => {
  test("manifest exposes a stable Android app and POST share target", async ({
    request,
  }) => {
    const response = await request.get("/manifest.webmanifest");
    expect(response.ok()).toBeTruthy();
    const manifest = await response.json();
    expect(manifest).toMatchObject({
      id: "/capture",
      start_url: "/capture",
      scope: "/",
      display: "standalone",
      shortcuts: [
        { name: "Capture", url: "/capture" },
        { name: "Offline work", url: "/offline" },
      ],
    });
    for (const [purpose, size] of [
      ["any", 192],
      ["any", 512],
      ["maskable", 512],
    ] as const) {
      const icon = manifest.icons.find(
        (icon: { purpose: string; sizes: string }) =>
          icon.purpose === purpose && icon.sizes === `${size}x${size}`,
      );
      expect(icon?.type).toBe("image/png");
      const image = await request.get(icon.src);
      expect(image.ok()).toBe(true);
      expect(image.headers()["content-type"]).toContain("image/png");
      const png = await image.body();
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
        size,
        size,
      ]);
    }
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
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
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
      await expect(page.locator(".crumb strong")).toHaveText("Capture");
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
