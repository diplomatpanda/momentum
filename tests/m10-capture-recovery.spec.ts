import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Page = import("@playwright/test").Page;

async function outboxRecords(page: Page) {
  return page.evaluate(
    () =>
      new Promise<
        Array<{
          requestId: string;
          originRequestId?: string;
          text: string;
          context?: string;
          status: string;
        }>
      >((resolve, reject) => {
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

async function outboxCount(page: Page) {
  return (await outboxRecords(page)).length;
}

async function openCapture(page: Page) {
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  return page.getByRole("dialog", { name: "Quick capture" });
}

async function successfulLibraryResponse(
  route: import("@playwright/test").Route,
  body = "capture draft",
) {
  await route.fulfill({
    status: 201,
    contentType: "application/json",
    body: JSON.stringify({
      item: {
        id: "m10-capture",
        body,
        userComment: null,
        title: body,
        kind: "Note",
        version: 1,
      },
    }),
  });
}

test.describe("M10 capture recovery", () => {
  test("keeps a queued capture after an invalid 2xx replay", async ({
    page,
  }) => {
    let response: "lost" | "invalid" | "valid" = "lost";
    const requestIds: string[] = [];
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      requestIds.push(route.request().postDataJSON().requestId);
      if (response === "lost") return route.abort();
      if (response === "invalid")
        return route.fulfill({
          status: 200,
          json: { item: { id: "only-an-id" } },
        });
      return successfulLibraryResponse(route);
    });

    await page.goto("/?capture=1");
    await page
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await page.locator("#capture-input").fill("draft with an invalid ack");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );

    response = "invalid";
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => requestIds.length).toBe(2);
    expect(await outboxRecords(page)).toMatchObject([
      { text: "draft with an invalid ack", status: "pending" },
    ]);
    await expect(
      page.getByRole("link", { name: "Open saved item" }),
    ).toHaveCount(0);

    response = "valid";
    const dialog = await openCapture(page);
    await dialog.getByText("Queued captures (1)", { exact: true }).click();
    await dialog.getByRole("button", { name: "Retry sync" }).click();
    await expect(
      dialog.getByText("Queued captures", { exact: false }),
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(
      page.getByRole("link", { name: "Open saved item" }),
    ).toBeVisible();
    expect(await outboxCount(page)).toBe(0);
    expect(requestIds).toHaveLength(3);
    expect(new Set(requestIds).size).toBe(1);
  });

  for (const status of [400, 403]) {
    test(`retains a queued draft after confirmed ${status} response`, async ({
      page,
    }) => {
      await page.route("**/api/library**", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        await route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify({ error: `fixture ${status}` }),
        });
      });

      await page.goto("/?capture=1");
      await page
        .getByRole("combobox", { name: "Type", exact: true })
        .selectOption("note");
      await page.locator("#capture-input").fill(`retained ${status}`);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByRole("dialog", { name: "Quick capture" }).getByRole("alert"),
      ).toContainText(`fixture ${status}`);
      expect(await outboxCount(page)).toBe(1);
      await expect(page.locator("#capture-input")).toHaveValue(
        `retained ${status}`,
      );
    });
  }

  test("keeps a permanently rejected draft editable without replaying it after reload", async ({
    page,
  }) => {
    let posts = 0;
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      if (posts === 1)
        return route.fulfill({
          status: 413,
          contentType: "application/json",
          body: JSON.stringify({ error: "Capture text exceeds the limit." }),
        });
      return successfulLibraryResponse(route, "edited after rejection");
    });

    await page.goto("/?capture=1");
    await page
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await page.locator("#capture-input").fill("rejected draft");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await expect(dialog.getByRole("alert")).toContainText("Edit the draft");
    expect(await outboxRecords(page)).toMatchObject([
      { status: "rejected", text: "rejected draft" },
    ]);

    await page.reload();
    await expect(dialog.locator("#capture-input")).toHaveValue(
      "rejected draft",
    );
    await expect(
      dialog.getByRole("combobox", { name: "Type", exact: true }),
    ).toHaveValue("note");
    expect(posts).toBe(1);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Quick capture" }).getByRole("alert"),
    ).toContainText("Edit the draft");
    expect(posts).toBe(1);

    await page.locator("#capture-input").fill("edited after rejection");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Saved to Library");
    expect(posts).toBe(2);
    expect(await outboxCount(page)).toBe(0);
  });

  test("atomically replaces a rejected share before offline replay", async ({
    page,
    context,
  }) => {
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect
      .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
      .toBe(true);
    const shareId = crypto.randomUUID();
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
            const database = request.result;
            const transaction = database.transaction("drafts", "readwrite");
            transaction.objectStore("drafts").put({
              id,
              draft: { title: "Rejected share", text: "Original share" },
            });
            transaction.oncomplete = () => {
              database.close();
              resolve();
            };
            transaction.onerror = () => reject(transaction.error);
          };
        }),
      shareId,
    );

    let posts = 0;
    const requestIds: string[] = [];
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      requestIds.push(route.request().postDataJSON().requestId);
      if (posts === 1)
        return route.fulfill({
          status: 413,
          contentType: "application/json",
          body: JSON.stringify({ error: "Capture text exceeds the limit." }),
        });
      if (posts === 2) return route.abort();
      return successfulLibraryResponse(route, "Corrected share");
    });

    await page.goto(`/share?draft=${shareId}`);
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "Original share",
    );
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Capture was rejected",
    );
    await page.getByLabel("What did you find?").fill("Corrected share");
    await page.getByRole("button", { name: "Retry save" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
    expect(new Set(requestIds).size).toBe(2);
    expect(await outboxRecords(page)).toMatchObject([
      {
        requestId: requestIds[1],
        originRequestId: shareId,
        text: "Corrected share",
      },
    ]);
    expect(new URL(page.url()).searchParams.get("draft")).toBe(shareId);

    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByLabel("What did you find?")).toHaveValue(
        "Corrected share",
      );
      expect(await outboxCount(page)).toBe(1);
    } finally {
      await context.setOffline(false);
    }
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByRole("status")).toContainText(
      "Saved queued captures to Library",
    );
    expect(await outboxCount(page)).toBe(0);
    expect(requestIds[2]).toBe(requestIds[1]);
  });

  test("Quick Capture keeps an editable rejection and replaces it on save", async ({
    page,
  }) => {
    const writes: string[] = [];
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const body = route.request().postDataJSON();
      writes.push(body.requestId);
      if (writes.length === 1)
        return route.fulfill({
          status: 413,
          json: { error: "Capture too large." },
        });
      if (writes.length === 2) return route.abort();
      return successfulLibraryResponse(route, body.text);
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Capture", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await dialog
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    const input = dialog.locator("#capture-input");
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await input.fill("Original draft");
    await save.click();
    await expect(dialog.getByRole("alert")).toContainText("Edit the draft");
    await expect(input).toHaveValue("Original draft");
    await save.click();
    await expect(save).toBeEnabled();
    expect(writes).toHaveLength(1);
    await input.fill("Edited draft");
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
    expect(await outboxRecords(page)).toMatchObject([
      { requestId: writes[1], text: "Edited draft", status: "pending" },
    ]);
    expect(writes[0]).not.toBe(writes[1]);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => outboxCount(page)).toBe(0);
    expect(writes[2]).toBe(writes[1]);
  });

  test("preserves a newer complete draft while replay clears the old key", async ({
    page,
  }) => {
    const requestIds: string[] = [];
    let releaseReplay!: () => void;
    const replayReleased = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    let replayStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      replayStarted = resolve;
    });
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const payload = route.request().postDataJSON();
      requestIds.push(payload.requestId);
      if (requestIds.length === 1) return route.abort();
      if (requestIds.length === 2) {
        replayStarted();
        await replayReleased;
      }
      return successfulLibraryResponse(route, payload.text);
    });

    await page.goto("/?capture=1");
    await page
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await page.locator("#capture-input").fill("old queued draft");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );

    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    try {
      await started;
      await openCapture(page);
      const dialog = page.getByRole("dialog", { name: "Quick capture" });
      await dialog
        .getByRole("combobox", { name: "Type", exact: true })
        .selectOption("note");
      await dialog.locator("#capture-input").fill("newer complete draft");
      await dialog.locator("#capture-context").fill("new context");
    } finally {
      releaseReplay();
    }
    await expect.poll(() => outboxCount(page)).toBe(0);
    await expect(page.locator("#capture-input")).toHaveValue(
      "newer complete draft",
    );
    await expect(page.locator("#capture-context")).toHaveValue("new context");
    await expect(
      page.getByRole("button", { name: "Save", exact: true }),
    ).toBeEnabled();
    expect(await outboxCount(page)).toBe(0);

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Saved to Library");
    expect(requestIds).toHaveLength(3);
    expect(requestIds[0]).toBe(requestIds[1]);
    expect(requestIds[2]).not.toBe(requestIds[0]);
  });

  test("clears a matching Quick Capture form after replay confirms the save", async ({
    page,
  }) => {
    let posts = 0;
    await page.route("**/api/library**", (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      return posts === 1
        ? route.abort()
        : successfulLibraryResponse(route, "Quick Capture draft");
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await dialog
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    const input = dialog.locator("#capture-input");
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await input.fill("Quick Capture draft");
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      page.getByRole("link", { name: "Open saved item" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const freshDialog = page.getByRole("dialog", { name: "Quick capture" });
    await expect(freshDialog.locator("#capture-input")).toHaveValue("");
    await expect(
      freshDialog.getByRole("button", { name: "Save", exact: true }),
    ).toBeDisabled();
    expect(posts).toBe(2);
  });

  test("loads an opaque share draft, queues it offline, and restores it after reload", async ({
    page,
  }) => {
    await page.goto("/?capture=1");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect
      .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
      .toBe(true);
    await page.reload();
    const redirect = await page.evaluate(async () => {
      const response = await fetch("/share", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          title: "Private shared title",
          text: "Private shared body",
          url: "https://example.test/opaque",
        }),
      });
      return {
        status: response.status,
        location: new URL(response.url).pathname + new URL(response.url).search,
      };
    });
    expect(redirect.status).toBe(200);
    expect(redirect.location).toMatch(/^\/share\?draft=[0-9a-f-]+$/);
    expect(redirect.location).not.toContain("opaque");

    await page.goto(redirect.location);
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "Private shared body\nhttps://example.test/opaque",
    );
    await page.context().setOffline(true);
    const reload = await page.reload({ waitUntil: "domcontentloaded" });
    expect(reload?.ok()).toBe(true);
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      /Private shared body/,
    );
    await page.getByRole("button", { name: "Details", exact: true }).click();
    await page.getByLabel("Why it matters").fill("Shared context");
    await page.getByRole("button", { name: "Save to Library" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
    expect(await outboxRecords(page)).toMatchObject([
      {
        requestId: redirect.location.split("=")[1],
        text: "Private shared body\nhttps://example.test/opaque",
        context: "Shared context",
      },
    ]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("Why it matters")).toHaveValue(
      "Shared context",
    );
    await expect(page.getByLabel("What did you find?")).toHaveValue(
      "Private shared body\nhttps://example.test/opaque",
    );
    await expect(page.getByRole("status")).toContainText(
      "A queued draft is ready to retry",
    );
    await page.route("**/api/library**", (route) =>
      route.request().method() === "POST"
        ? successfulLibraryResponse(route, "Private shared body")
        : route.continue(),
    );
    await page.context().setOffline(false);
    await expect(page.getByRole("status")).toContainText(
      "Saved queued captures to Library",
    );
    expect(await outboxCount(page)).toBe(0);
  });

  test("replays an interrupted real write once and supports Undo", async ({
    page,
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL) ||
        !process.env.TEST_DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Use a disposable local database.",
    );
    const draft = `Interrupted fixture ${crypto.randomUUID()}`;
    const requestIds: string[] = [];
    const committed: number[] = [];
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      requestIds.push(route.request().postDataJSON().requestId);
      const response = await route.fetch();
      committed.push(response.status());
      if (requestIds.length === 1) return route.abort();
      return route.fulfill({ response });
    });

    await page.goto("/?capture=1");
    await page
      .getByRole("combobox", { name: "Type", exact: true })
      .selectOption("note");
    await page.locator("#capture-input").fill(draft);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText(
      "Queued on this device",
    );
    expect(committed).toEqual([201]);
    expect(await outboxCount(page)).toBe(1);

    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      page.getByRole("link", { name: "Open saved item" }),
    ).toBeVisible();
    expect(await outboxCount(page)).toBe(0);
    expect(committed).toEqual([201, 200]);
    expect(requestIds[0]).toBe(requestIds[1]);
    const active = await request.get("/api/library", { params: { q: draft } });
    expect((await active.json()).items).toMatchObject([{ body: draft }]);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(
      page.getByRole("link", { name: "Open saved item" }),
    ).toHaveCount(0);
    const archived = await request.get("/api/library", {
      params: { q: draft, status: "archived" },
    });
    expect((await archived.json()).items).toMatchObject([
      { body: draft, status: "archived" },
    ]);
  });
});
