import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL!).hostname),
    "Use a disposable local database.",
  );
});

async function createItem(request: APIRequestContext, text: string) {
  const response = await request.post("/api/library", {
    data: { text, requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item;
}

async function openSearch(page: Page) {
  await page
    .getByRole("button", { name: "Search", exact: true })
    .first()
    .click();
  return page.getByRole("dialog", { name: "Search" });
}

test("unified search opens real Library and sample results and combines filters", async ({
  page,
  request,
}) => {
  const key = randomUUID().slice(0, 8);
  const title = "Home lab " + key;
  const tag = "test " + key;
  const item = await createItem(request, title);
  const path = "/library/" + item.id;
  const patched = await request.patch("/api/library/" + item.id, {
    data: {
      title,
      body: item.body,
      context: null,
      tags: [tag],
      version: item.version,
    },
  });
  expect(patched.ok()).toBeTruthy();
  try {
    await page.goto("/");
    const search = await openSearch(page);
    const box = search.locator("#search-input");
    await expect(box).toBeFocused();
    await box.fill("home lab");
    await expect(search.locator('a[href="' + path + '"]')).toBeVisible();
    const project = search.getByRole("button", {
      name: /Home lab.*Sample project/i,
    });
    await expect(project).toBeVisible();
    await expect(
      search.getByRole("button", {
        name: /Video tool comparison.*Sample quest/i,
      }),
    ).toBeVisible();
    await project.click();
    await expect(
      page
        .getByRole("dialog", { name: "Details" })
        .getByRole("heading", { name: "Home lab", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await openSearch(page);
    await box.fill("home lab");
    const type = search.getByLabel("Type", { exact: true });
    await type.selectOption("quest");
    await search
      .getByRole("button", { name: /Video tool comparison.*Sample quest/i })
      .click();
    await expect(
      page
        .getByRole("dialog", { name: "Details" })
        .getByRole("heading", { name: "Video tool comparison" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await openSearch(page);
    await type.selectOption("note");
    const tagFilter = search.getByLabel("Tag", { exact: true });
    await tagFilter.fill(tag.toUpperCase());
    await expect(search.locator('a[href="' + path + '"]')).toBeVisible();
    await tagFilter.fill("test");
    await expect(
      search.getByText("Nothing matched.", { exact: true }),
    ).toBeVisible();
    await tagFilter.fill(tag);
    await search.locator('a[href="' + path + '"]').click();
    await expect(page).toHaveURL(new RegExp(path + "$"));

    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Restore", exact: true }),
    ).toBeVisible();
    await openSearch(page);
    await tagFilter.fill(tag);
    await expect(
      search.getByText("Nothing matched.", { exact: true }),
    ).toBeVisible();
    await search.getByRole("checkbox", { name: "Include archived" }).check();
    const result = search.locator('a[href="' + path + '"]');
    await expect(result).toContainText(/Archived/i);
    await result.click();
    await expect(
      page.getByRole("button", { name: "Restore", exact: true }),
    ).toBeVisible();
  } finally {
    await request.delete("/api/library/" + item.id);
  }
});

test("search keeps sample results on a Library failure and retries", async ({
  page,
}) => {
  let unavailable = true;
  await page.route("**/api/search?**", async (route) => {
    if (!unavailable) return route.continue();
    const response = await route.fetch();
    const results = await response.json();
    await route.fulfill({
      response,
      json: { ...results, library: [], libraryUnavailable: true },
    });
  });
  await page.goto("/");
  const opener = page
    .getByRole("button", { name: "Search", exact: true })
    .first();
  const search = await openSearch(page);
  await search.locator("#search-input").fill("home lab");
  await expect(search.getByRole("alert")).toContainText(
    /Library.*unavailable/i,
  );
  await expect(
    search.getByRole("button", { name: /Home lab.*Sample project/i }),
  ).toBeVisible();
  unavailable = false;
  await search.getByRole("button", { name: /retry/i }).click();
  await expect(search.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
});

test("a slow response cannot replace results for the current search", async ({
  page,
}) => {
  let releaseFirst = () => {};
  let firstRequested = () => {};
  let firstCompleted = () => {};
  const release = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const completed = new Promise<void>((resolve) => {
    firstCompleted = resolve;
  });
  const requested = new Promise<void>((resolve) => {
    firstRequested = resolve;
  });
  await page.route("**/api/search?**", async (route) => {
    const term = new URL(route.request().url()).searchParams.get("q");
    if (term !== "home lab") return route.continue();
    try {
      const response = await route.fetch();
      firstRequested();
      await release;
      await route.fulfill({ response });
    } catch {
      // A changed query can cancel the intercepted request.
    } finally {
      firstCompleted();
    }
  });
  try {
    await page.goto("/");
    const search = await openSearch(page);
    const input = search.locator("#search-input");
    await input.fill("home lab");
    await requested;
    await input.fill("no matching source " + randomUUID());
    await expect(
      search.getByText("Nothing matched.", { exact: true }),
    ).toBeVisible();
    releaseFirst();
    await completed;
    await expect(
      search.getByRole("button", { name: /Home lab.*Sample project/i }),
    ).toHaveCount(0);
  } finally {
    releaseFirst();
  }
});

test("tag edits survive reload, older drafts and a concurrent edit", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  const item = await createItem(request, "Tagged note " + randomUUID());
  const path = "/library/" + item.id;
  const other = await browser.newContext({ baseURL });
  const editorTags = page.getByLabel("Tags", { exact: true });
  async function addTag(value: string) {
    await editorTags.fill(value);
    await editorTags.press("Enter");
  }
  try {
    await page.goto(path);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await addTag(" Field    Notes ");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Remove tag field notes" }),
    ).toBeVisible();
    await addTag("FIELD NOTES");
    await expect(
      page.getByRole("button", { name: "Remove tag field notes" }),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    const saved = (await (await request.get("/api/library/" + item.id)).json())
      .item;
    expect(saved.tags).toEqual(["field notes"]);

    const oldBase = {
      title: saved.title,
      body: saved.body,
      context: saved.userComment ?? "",
    };
    await page.evaluate(
      ({ id, version, base }) => {
        sessionStorage.setItem(
          "momentum:library-draft:" + id,
          JSON.stringify({
            version,
            base,
            fields: { ...base, title: "Title from older draft" },
          }),
        );
      },
      { id: item.id, version: saved.version, base: oldBase },
    );
    await page.reload();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
      "Title from older draft",
    );
    const desktop = await other.newPage();
    await desktop.goto(path);
    await desktop.getByRole("button", { name: "Edit", exact: true }).click();
    await desktop.getByLabel("Tags", { exact: true }).fill("desktop");
    await desktop.getByLabel("Tags", { exact: true }).press("Enter");
    await expect(desktop.getByText("Saved", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("button", { name: "Reapply my edits" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Remove tag field notes" }).click();
    await expect
      .poll(
        async () =>
          (await (await request.get("/api/library/" + item.id)).json()).item
            .tags,
      )
      .toEqual(["desktop"]);
    const scan = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(scan.violations.map(({ id }) => id)).toEqual([]);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.reload();
    await expect(
      page.getByRole("heading", {
        name: "Title from older draft",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText("desktop", { exact: true })).toBeVisible();
  } finally {
    await other.close();
    await request.delete("/api/library/" + item.id);
  }
});

for (const width of [320, 393, 768, 1024, 1440]) {
  test("search controls fit at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const search = await openSearch(page);
    await search.locator("#search-input").fill("home lab");
    await expect(
      search.getByRole("button", { name: /Home lab.*Sample project/i }),
    ).toBeVisible();
    expect(
      await search.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width === 393 || width === 1440) {
      const scan = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(scan.violations.map(({ id }) => id)).toEqual([]);
    }
  });
}
