import { isLocalTestTarget } from "./local-test-target";
import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

async function createItem(request: APIRequestContext, text: string) {
  const response = await request.post("/api/library", {
    data: { text, requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item;
}

async function archiveItem(
  request: APIRequestContext,
  item: { id: string; version: number },
) {
  const current = (await (await request.get(`/api/library/${item.id}`)).json())
    .item as { version: number; status: string };
  if (current.status === "archived") return;
  const response = await request.patch(`/api/library/${item.id}`, {
    data: { version: current.version, status: "archived" },
  });
  expect(response.ok()).toBeTruthy();
}

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { name, requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as { id: string; version: number };
}

async function archiveProject(
  request: APIRequestContext,
  project: { id: string; version: number },
) {
  const response = await request.patch("/api/projects/" + project.id, {
    data: { version: project.version, state: "archived" },
  });
  expect(response.ok()).toBeTruthy();
}

async function openSearch(page: Page) {
  const more = page
    .locator("button[aria-expanded]:visible")
    .filter({ hasText: "More" });
  await expect(more).toHaveCount(1);
  await more.click();
  await page
    .locator(".more-panel:visible")
    .getByRole("button", { name: "Search", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Search" });
}

async function openSearchFilters(dialog: Locator) {
  const disclosure = dialog.locator("details.search-filters-disclosure");
  if ((await disclosure.getAttribute("open")) === null) {
    await disclosure.locator("summary").click();
  }
  return disclosure;
}

test("search excerpts, filter chips, and keyboard results are usable", async ({
  page,
}) => {
  const id = randomUUID();
  await page.route("**/api/search?*", async (route) => {
    await route.fulfill({
      json: {
        library: [
          {
            id,
            title: "Saved garden notes",
            kind: "Note",
            status: "active",
            tags: ["garden"],
            updatedAt: "2026-11-29T00:00:00.000Z",
            searchSnippet: "Use the volunteer checklist before planting.",
          },
        ],
        projects: [],
        quests: [],
        tasks: [],
      },
    });
  });
  await page.goto("/");
  const search = await openSearch(page);
  await openSearchFilters(search);
  await search.getByLabel("Type", { exact: true }).selectOption("note");
  const input = search.locator("#search-input");
  await input.fill("volunteer");
  const row = search.getByRole("link", { name: /Saved garden notes/ });
  await expect(row.locator("mark")).toHaveText("volunteer");
  const chip = search.getByRole("button", {
    name: "Remove filter Type: Notes",
  });
  await chip.click();
  await expect(chip).toBeHidden();
  await expect(input).toBeFocused();
  await expect(row).toBeVisible();
  await input.press("ArrowDown");
  await expect(row).toBeFocused();
  await row.press("ArrowUp");
  await expect(input).toBeFocused();
  await input.press("ArrowDown");
  await row.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/library/${id}$`));
});

test("restores Library search context after opening a saved item", async ({
  page,
  request,
}) => {
  const title = `Search context ${randomUUID()}`;
  const item = await createItem(request, title);
  try {
    await page.goto("/library");
    const search = await openSearch(page);
    await search.locator("#search-input").fill(title);
    await expect(search.getByRole("link", { name: title })).toBeVisible();
    await search.getByRole("link", { name: title }).click();
    await expect(page).toHaveURL(new RegExp(`/library/${item.id}$`));

    await page.goBack();
    await expect(page).toHaveURL(/\/library$/);
    const reopened = page.getByRole("dialog", { name: "Search" });
    await expect(reopened.locator("#search-input")).toHaveValue(title);
    await expect(reopened.getByRole("link", { name: title })).toHaveAttribute(
      "aria-current",
      "true",
    );

    await reopened.getByRole("button", { name: "Close dialog" }).click();
    const fresh = await openSearch(page);
    await expect(fresh.locator("#search-input")).toHaveValue("");
  } finally {
    await archiveItem(request, item);
  }
});

test("restores filtered search after Hideout-origin item navigation", async ({
  page,
  request,
}) => {
  const title = `https://example.test/hideout-search-${randomUUID()}`;
  const item = await createItem(request, title);
  try {
    await page.goto("/");
    const search = await openSearch(page);
    const filters = await openSearchFilters(search);
    await expect(filters.locator("summary")).toContainText(
      "No filters applied",
    );
    await search.getByLabel("Type", { exact: true }).selectOption("link");
    await search.locator("#search-input").fill(title);
    await search.getByRole("link", { name: title }).click();
    await expect(page).toHaveURL(new RegExp(`/library/${item.id}$`));
    await page.getByRole("link", { name: /Back to Library/i }).click();
    await expect(page).toHaveURL(/\/library$/);

    const reopened = await openSearch(page);
    await expect(reopened.locator("#search-input")).toHaveValue(title);
    await expect(reopened.getByLabel("Type", { exact: true })).toHaveValue(
      "link",
    );
    await expect(reopened.getByRole("link", { name: title })).toHaveAttribute(
      "aria-current",
      "true",
    );
  } finally {
    await archiveItem(request, item);
  }
});

test("restores the Library card after Back and reload", async ({
  context,
  request,
}) => {
  test.setTimeout(60_000);
  const items = await Promise.all(
    Array.from({ length: 30 }, (_, index) =>
      createItem(request, `Scroll continuity ${index} ${randomUUID()}`),
    ),
  );
  try {
    for (const viewport of [
      { width: 393, height: 844 },
      { width: 320, height: 640 },
    ]) {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      await page.goto("/library");
      const cards = page.locator("[data-library-card-id]");
      const more = page.getByRole("button", { name: "Load more", exact: true });
      await expect(cards.first()).toBeVisible();
      while ((await cards.count()) <= 27) {
        const previousCount = await cards.count();
        await more.click();
        await expect.poll(() => cards.count()).toBeGreaterThan(previousCount);
      }
      await expect.poll(() => cards.count()).toBeGreaterThan(27);
      const targetId = await cards.nth(27).getAttribute("data-library-card-id");
      expect(targetId).toBeTruthy();
      const card = page.locator(`[data-library-card-id="${targetId}"]`);
      await expect(card).toBeVisible();
      await card.evaluate((node) =>
        node.scrollIntoView({ behavior: "auto", block: "center" }),
      );
      await page.waitForTimeout(50);
      const before = await card.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(
        viewport.height * 2,
      );
      await card.click();
      await expect(page).toHaveURL(new RegExp(`/library/${targetId}$`));

      await page.goBack();
      await expect(page).toHaveURL(/\/library$/);
      await expect(card).toBeVisible();
      await expect
        .poll(() => card.evaluate((node) => node.getBoundingClientRect().top))
        .toBeGreaterThan(60);
      await expect
        .poll(() => card.evaluate((node) => node.getBoundingClientRect().top))
        .toBeLessThan(viewport.height - 60);
      await expect
        .poll(() => card.evaluate((node) => node.getBoundingClientRect().top))
        .toBeCloseTo(before, -1);

      await page.reload();
      const reloadedCard = page.locator(`[data-library-card-id="${targetId}"]`);
      await expect(reloadedCard).toBeVisible();
      await expect
        .poll(() =>
          reloadedCard.evaluate((node) => node.getBoundingClientRect().top),
        )
        .toBeGreaterThan(60);
      await expect
        .poll(() =>
          reloadedCard.evaluate((node) => node.getBoundingClientRect().top),
        )
        .toBeLessThan(viewport.height - 60);
      await expect
        .poll(() =>
          reloadedCard.evaluate((node) => node.getBoundingClientRect().top),
        )
        .toBeCloseTo(before, -1);
      await reloadedCard.click();
      await expect(page).toHaveURL(new RegExp("/library/" + targetId + "$"));
      await page.close();
    }
  } finally {
    await Promise.all(items.map((item) => archiveItem(request, item)));
  }
});

test("unified search opens saved Library, project, task, and quest results and combines filters", async ({
  page,
  request,
}) => {
  const key = randomUUID().slice(0, 8);
  const title = "Home lab " + key;
  const projectName = title;
  const project = await createProject(request, projectName);
  const projectPath = "/quests/projects/" + project.id;
  const taskTitle = "Video tool comparison " + key;
  const task = await request.post("/api/tasks", {
    data: { title: taskTitle, projectId: project.id, requestId: randomUUID() },
  });
  expect(task.status()).toBe(201);
  const taskPath = "/tasks/" + (await task.json()).task.id;
  const questTitle = "Video research quest " + key;
  const quest = await request.post("/api/quest-groups", {
    data: { title: questTitle, projectId: project.id, requestId: randomUUID() },
  });
  expect(quest.status()).toBe(201);
  const questPath = "/quests/" + (await quest.json()).quest.id;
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
    await box.fill(projectName);
    await expect(search.locator('a[href="' + path + '"]')).toBeVisible();
    await expect(search.locator('a[href="' + taskPath + '"]')).toBeVisible();
    await expect(search.locator('a[href="' + questPath + '"]')).toBeVisible();
    await search.locator('a[href="' + projectPath + '"]').click();
    await expect(page).toHaveURL(new RegExp(projectPath + "$"));
    await expect(
      page.getByRole("heading", { name: projectName, level: 1 }),
    ).toBeVisible();

    await openSearch(page);
    await openSearchFilters(search);
    await box.fill(projectName);
    const type = search.getByLabel("Type", { exact: true });
    await type.selectOption("task");
    await expect(search.locator('a[href="' + taskPath + '"]')).toBeVisible();
    await search.locator('a[href="' + taskPath + '"]').click();
    await expect(page).toHaveURL(new RegExp(taskPath + "$"));
    await expect(
      page.getByRole("heading", { name: taskTitle, level: 1 }),
    ).toBeVisible();

    await openSearch(page);
    await openSearchFilters(search);
    await box.fill(projectName);
    await type.selectOption("quest");
    await search.locator('a[href="' + questPath + '"]').click();
    await expect(page).toHaveURL(new RegExp(questPath + "$"));
    await expect(
      page.getByRole("heading", { name: questTitle, level: 1 }),
    ).toBeVisible();

    await openSearch(page);
    await openSearchFilters(search);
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
    await openSearchFilters(search);
    await tagFilter.fill(tag);
    await expect(
      search.getByText("Nothing matched.", { exact: true }),
    ).toBeVisible();
    await search.getByRole("checkbox", { name: "Include archived" }).check();
    await expect(
      search.locator("details.search-filters-disclosure summary"),
    ).toContainText("2 active");
    const result = search.locator('a[href="' + path + '"]');
    await expect(result).toContainText(/Archived/i);
    await result.click();
    await expect(
      page.getByRole("button", { name: "Restore", exact: true }),
    ).toBeVisible();
  } finally {
    await archiveProject(request, project);
    await request.delete("/api/library/" + item.id);
  }
});

test("search can find a tagged item without a query", async ({
  page,
  request,
}) => {
  const key = "tag-only-" + randomUUID().slice(0, 8);
  const item = await createItem(request, `Tag-only result ${key}`);
  const patched = await request.patch(`/api/library/${item.id}`, {
    data: {
      title: item.title,
      body: item.body,
      context: null,
      tags: [key],
      version: item.version,
    },
  });
  expect(patched.ok()).toBeTruthy();
  try {
    await page.goto("/");
    const search = await openSearch(page);
    await openSearchFilters(search);
    await search.getByLabel("Tag", { exact: true }).fill(key);
    await expect(search.locator("#search-input")).toHaveValue("");
    await expect(search.getByRole("link", { name: item.title })).toBeVisible();
    await expect(
      search.locator("details.search-filters-disclosure summary"),
    ).toContainText("1 active");
  } finally {
    await archiveItem(request, item);
  }
});

test("search keeps project results on a Library failure and retries", async ({
  page,
  request,
}) => {
  const title = "Outage check " + randomUUID();
  const project = await createProject(request, title);
  try {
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
    const opener = page.getByRole("button", { name: "More", exact: true });
    const search = await openSearch(page);
    await search.locator("#search-input").fill(title);
    await expect(
      search.getByText("Library results could not be loaded.", { exact: true }),
    ).toBeVisible();
    await expect(
      search.getByRole("link", { name: new RegExp(title + ".*Project") }),
    ).toBeVisible();
    unavailable = false;
    await search.getByRole("button", { name: /retry/i }).click();
    await expect(
      search.getByText("Library results could not be loaded.", { exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  } finally {
    await archiveProject(request, project);
  }
});

test("a slow response cannot replace results for the current search", async ({
  page,
  request,
}) => {
  const title = "Slow search " + randomUUID();
  const project = await createProject(request, title);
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
    if (term !== title) return route.continue();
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
    await input.fill(title);
    await requested;
    await input.fill("no matching source " + randomUUID());
    await expect(
      search.getByText("Nothing matched.", { exact: true }),
    ).toBeVisible();
    releaseFirst();
    await completed;
    await expect(
      search.getByRole("link", { name: new RegExp(title) }),
    ).toHaveCount(0);
  } finally {
    releaseFirst();
    await archiveProject(request, project);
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
  test("search controls fit at " + width + "px", async ({ page, request }) => {
    const title = "Width check " + randomUUID();
    const project = await createProject(request, title);
    try {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      const search = await openSearch(page);
      await search.locator("#search-input").fill(title);
      await expect(
        search.getByRole("link", { name: new RegExp(title) }),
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
    } finally {
      await archiveProject(request, project);
    }
  });
}
