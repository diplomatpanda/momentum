import { isLocalTestTarget } from "./local-test-target";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

async function createItem(
  request: APIRequestContext,
  text: string,
  context?: string,
) {
  const response = await request.post("/api/library", {
    data: { text, context, requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item;
}

test("autosaved title and context survive archive and restore on the original URL", async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  const source = "https://EXAMPLE.test/reading/" + randomUUID() + "%2f";
  const original = "  " + source + "  ";
  const item = await createItem(request, original, "  Original context  ");
  const title = "Field guide " + item.id;
  const context = "  Compare the first pass with the corrected notes.  ";
  const path = "/library/" + item.id;
  await page.goto(path);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Note text")).toHaveCount(0);
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Context", { exact: true }).fill(context);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  expect(await page.locator(".capture-raw").textContent()).toBe(original);
  expect(await page.locator(".capture-context").textContent()).toBe(context);
  expect(
    await page
      .getByRole("link", { name: /open original url/i })
      .getAttribute("href"),
  ).toBe(source);

  const other = await browser.newContext({
    baseURL,
    viewport: { width: 1366, height: 900 },
  });
  try {
    const desktop = await other.newPage();
    await desktop.goto("/library");
    await desktop.getByRole("button", { name: "More", exact: true }).click();
    await desktop
      .getByRole("group", { name: "More destinations" })
      .getByRole("button", { name: "Search", exact: true })
      .click();
    const search = desktop.getByRole("dialog");
    await search.locator("#search-input").fill(title);
    await search.getByRole("link", { name: new RegExp(title) }).click();
    await expect(desktop).toHaveURL(new RegExp(path + "$"));
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Restore", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Edit", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("link", { name: /back to library/i }).click();
    await expect(page.getByRole("tab", { name: "Archived" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator('main a[href="' + path + '"]')).toContainText(
      title,
    );
    await page.getByRole("tab", { name: "Browse" }).click();
    await expect(page.locator('main a[href="' + path + '"]')).toHaveCount(0);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page
      .getByRole("group", { name: "More destinations" })
      .getByRole("button", { name: "Search", exact: true })
      .click();
    const archiveSearch = page.getByRole("dialog");
    await archiveSearch.locator("#search-input").fill(title);
    await expect(archiveSearch.getByText("Nothing matched.")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Archived" }).click();
    await page.locator('main a[href="' + path + '"]').click();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Edit", exact: true }),
    ).toBeVisible();
    await desktop.reload();
    await expect(
      desktop.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    expect(await desktop.locator(".capture-context").textContent()).toBe(
      context,
    );
  } finally {
    await other.close();
    await request.delete("/api/library/" + item.id);
  }
});

test("editor keeps a draft through a failed request and a reload", async ({
  page,
  request,
}) => {
  const item = await createItem(request, "Editor retry " + randomUUID());
  const path = "/library/" + item.id;
  try {
    await page.route("**/api/library/" + item.id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      await route.fulfill({
        status: 503,
        json: { error: "Library unavailable." },
      });
    });
    await page.goto(path);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const text = "  Edited note\nSecond line  ";
    await page.getByLabel("Note text").fill(text);
    await expect(
      page.getByRole("button", { name: "Retry", exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Note text")).toHaveValue(text);
    await page.reload();
    const edit = page.getByRole("button", { name: "Edit", exact: true });
    if (await edit.isVisible()) await edit.click();
    await expect(page.getByLabel("Note text")).toHaveValue(text);
    await page.unroute("**/api/library/" + item.id);
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    if (await retry.isVisible()) await retry.click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.locator(".capture-raw")).toBeVisible();
    expect(await page.locator(".capture-raw").textContent()).toBe(text);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    for (const width of [320, 393, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  } finally {
    await request.delete("/api/library/" + item.id);
  }
});

test("lost autosave response resolves as saved without a second edit", async ({
  page,
  request,
}) => {
  const item = await createItem(request, "Lost autosave " + randomUUID());
  try {
    await page.route("**/api/library/" + item.id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      const result = await route.fetch();
      expect(result.ok()).toBeTruthy();
      await route.abort();
    });
    await page.goto("/library/" + item.id);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("Autosave delivered");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible();
    await page.unroute("**/api/library/" + item.id);
    await retry.click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    const current = (
      await (await request.get("/api/library/" + item.id)).json()
    ).item;
    expect(current.version).toBe(item.version + 1);
  } finally {
    await request.delete("/api/library/" + item.id);
  }
});

test("stale autosave preserves a local draft across a second browser edit", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  const item = await createItem(request, "Concurrent draft " + randomUUID());
  const path = "/library/" + item.id;
  const other = await browser.newContext({ baseURL });
  try {
    const desktop = await other.newPage();
    await page.goto(path);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await desktop.goto(path);
    await desktop.getByRole("button", { name: "Edit", exact: true }).click();
    const desktopTitle = desktop.getByLabel("Title", { exact: true });
    await desktopTitle.fill("Current desktop title");
    await desktop
      .getByLabel("Context", { exact: true })
      .fill("Independent desktop context");
    await expect(desktop.getByText("Saved", { exact: true })).toBeVisible();
    const title = page.getByLabel("Title", { exact: true });
    const conflict = page.waitForResponse(
      (response) =>
        response.status() === 409 && response.request().method() === "PATCH",
    );
    await title.fill("Phone draft title");
    await conflict;
    await expect(title).toHaveValue("Phone draft title");
    const current = (
      await (await request.get("/api/library/" + item.id)).json()
    ).item;
    expect(current.title).toBe("Current desktop title");
    await page.getByRole("button", { name: /reapply/i }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await desktop.reload();
    await expect(desktop.locator(".capture-context")).toHaveText(
      "Independent desktop context",
    );
    await expect(
      desktop.getByRole("heading", { name: "Phone draft title", exact: true }),
    ).toBeVisible();
  } finally {
    await other.close();
    await request.delete("/api/library/" + item.id);
  }
});
