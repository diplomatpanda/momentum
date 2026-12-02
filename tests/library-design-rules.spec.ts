import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Library hierarchy checks use the local disposable workspace.",
  );
});

test("Library keeps the primary views compact and accessible", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("momentum:library-cards-mode", "compact");
  });
  await page.route("**/api/movement/review?state=pending", (route) =>
    route.fulfill({ json: { counts: { pending: 2 }, items: [] } }),
  );
  await page.goto("/library?view=review");

  const heading = page.getByRole("heading", { name: "Library", exact: true });
  const tabs = page.getByRole("tablist", { name: "Library views" });
  await expect(heading).toBeAttached();
  await expect(heading).toHaveClass(/(?:^|\s)sr-only(?:\s|$)/);
  await expect(heading).toHaveCSS("width", "1px");
  await expect(heading).toHaveCSS("height", "1px");
  await expect(tabs).toBeVisible();
  await expect(tabs.getByRole("tab")).toHaveCount(4);
  for (const name of ["Browse", "Review items", "Archived", "People"]) {
    await expect(
      tabs.getByRole("tab", { name, exact: true }),
    ).toHaveAccessibleName(name);
  }
  await expect(tabs.getByRole("tab", { name: "Notes" })).toHaveCount(0);
  await expect(tabs.getByRole("tab", { name: "Discover" })).toHaveCount(0);
  await expect(tabs.getByRole("tab", { name: "Review items" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByText("More in Library", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByLabel("Layout", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Start reviewing", exact: true }),
  ).toBeVisible();
  const reviewTab = tabs.getByRole("tab", { name: "Review items" });
  await reviewTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Archived" })).toBeFocused();
  await expect(page).toHaveURL(/\/library\?status=archived$/);

  await expect(page.locator(".library-grid-preview")).toBeVisible();
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
});

test("Library toolbar exposes focused, mutually exclusive icon controls", async ({
  page,
}) => {
  await page.route("**/api/movement/review?state=pending", (route) =>
    route.fulfill({ json: { counts: { pending: 0 }, items: [] } }),
  );
  await page.route("**/api/library/cards**", (route) =>
    route.fulfill({
      json: { items: [], nextCursor: null, total: 0, subtypeCounts: {} },
    }),
  );
  await page.goto("/library");

  const searchTrigger = page.getByRole("button", {
    name: "Search Library",
    exact: true,
  });
  const subtypeTrigger = page.getByRole("button", {
    name: "Subtype",
    exact: true,
  });
  const multiSelectTrigger = page.getByRole("button", {
    name: "Multi-select",
    exact: true,
  });
  const needsFilingTrigger = page.getByRole("button", {
    name: "Needs filing",
    exact: true,
  });

  await expect(searchTrigger).toBeVisible();
  await searchTrigger.hover();
  await expect(searchTrigger.locator(".library-toolbar-tooltip")).toBeVisible();
  await expect(subtypeTrigger).toBeVisible();
  await expect(multiSelectTrigger).toHaveAttribute("aria-pressed", "false");
  await expect(needsFilingTrigger).toHaveAttribute("aria-pressed", "false");

  await searchTrigger.click();
  const search = page.getByRole("searchbox", { name: "Search Library" });
  await expect(search).toBeFocused();
  await expect(page.getByRole("combobox", { name: "Subtype" })).toBeHidden();
  await search.fill("toolbar query");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(search).toBeVisible();
  await expect(page).toHaveURL(/q=toolbar(?:%20|\+)query/);

  await subtypeTrigger.click();
  await expect(search).toBeHidden();
  const subtype = page.getByRole("combobox", { name: "Subtype" });
  await expect(subtype).toBeFocused();
  await subtype.selectOption("resource");
  await expect(subtype).toBeHidden();
  await expect(subtypeTrigger).toBeFocused();
  await expect(page).toHaveURL(/subtype=resource/);

  await multiSelectTrigger.click();
  await expect(multiSelectTrigger).toHaveAttribute("aria-pressed", "true");
  await multiSelectTrigger.click();
  await expect(multiSelectTrigger).toHaveAttribute("aria-pressed", "false");
  const clearAll = page.getByRole("button", { name: "Clear all" });
  await clearAll.click();
  await expect(page).toHaveURL(/\/library$/);
  await needsFilingTrigger.click();
  await expect(page).toHaveURL(/\/library\?unfiled=true$/);
  await expect(needsFilingTrigger).toHaveAttribute("aria-pressed", "true");
  await clearAll.click();
  await expect(page).toHaveURL(/\/library$/);
  await page.goBack();
  await expect(needsFilingTrigger).toHaveAttribute("aria-pressed", "true");
  await page.goForward();
  await expect(needsFilingTrigger).toHaveAttribute("aria-pressed", "false");

  await searchTrigger.click();
  await expect(
    page.getByRole("searchbox", { name: "Search Library" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(searchTrigger).toBeFocused();
  await expect(
    page.getByRole("searchbox", { name: "Search Library" }),
  ).toBeHidden();
});

test("Library controls remain usable at 320px and pass axe", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.route("**/api/movement/review?state=pending", (route) =>
    route.fulfill({ json: { counts: { pending: 0 }, items: [] } }),
  );
  await page.route("**/api/library/cards**", (route) =>
    route.fulfill({
      json: { items: [], nextCursor: null, total: 0, subtypeCounts: {} },
    }),
  );
  await page.goto("/library");

  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  for (const name of [
    "Search Library",
    "Multi-select",
    "Subtype",
    "Needs filing",
  ]) {
    const box = await page
      .getByRole("button", { name, exact: true })
      .boundingBox();
    expect(box, `${name} should have a hit target`).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  for (const tab of await page.getByRole("tab").all()) {
    const box = await tab.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }

  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
});

test("Library offers to resume a pending item and directs an empty queue to Scratch", async ({
  page,
}) => {
  const id = crypto.randomUUID();
  let pending = true;
  await page.addInitScript((itemId) => {
    sessionStorage.setItem("momentum:movement-review-current", itemId);
  }, id);
  await page.route("**/api/movement/review?state=pending", (route) =>
    route.fulfill({
      json: {
        counts: { pending: pending ? 1 : 0 },
        items: pending ? [{ id, state: "pending" }] : [],
      },
    }),
  );
  await page.goto("/library?view=review");
  await expect(
    page.getByRole("link", { name: "Resume review" }),
  ).toHaveAttribute("href", `/movement/review?item=${id}`);
  pending = false;
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Open Scratch" }),
  ).toHaveAttribute("href", "/scratch");
});

test("searches notes and restores a matching archived card from the list", async ({
  page,
  request,
}) => {
  test.skip(
    !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable workspace.",
  );
  const title = `Archive row ${crypto.randomUUID()}`;
  const created = await request.post("/api/library", {
    data: { requestId: crypto.randomUUID(), text: title },
  });
  expect(created.status()).toBe(201);
  const { item } = await created.json();
  await page.goto("/library?view=notes");
  await page
    .getByRole("button", { name: "Search Library", exact: true })
    .click();
  const notesSearch = page.getByRole("searchbox", { name: "Search notes" });
  await expect(notesSearch).toBeFocused();
  await notesSearch.fill(title);
  await notesSearch.press("Enter");
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByLabel("Sort by")).toHaveValue("recent");
  await expect(page.getByText("1 saved item", { exact: true })).toBeVisible();
  const source = `/api/library/${item.id}`;
  const archive = await request.patch(source, {
    data: { version: item.version, status: "archived" },
  });
  expect(archive.ok()).toBe(true);

  await page.goto("/library?status=archived");
  await page
    .getByRole("button", { name: "Search Library", exact: true })
    .click();
  const search = page.getByRole("searchbox", { name: "Search archived items" });
  await expect(search).toBeFocused();
  await search.fill(title);
  await search.press("Enter");
  await page.getByRole("button", { name: `Restore ${title}` }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Restored" }),
  ).toContainText(title);
  await expect(page.getByRole("heading", { name: title })).toBeHidden();
  const latest = (await (await request.get(source)).json()).item;
  expect(latest.status).toBe("active");
  await request.patch(source, {
    data: { version: latest.version, status: "archived" },
  });
});

test("People exposes a direct Follow-ups link", async ({ page }) => {
  await page.goto("/library?view=people");
  await expect(
    page.getByRole("heading", { name: "People", exact: true }),
  ).toBeVisible();
  const followUps = page.getByRole("link", { name: "Follow-ups", exact: true });
  await expect(followUps).toBeVisible();
  await expect(followUps).toHaveAttribute("href", "#next-action-title");
});

test("Library tabs are addressable and record Back restores the active view", async ({
  page,
  request,
}) => {
  test.skip(
    !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Return navigation uses a disposable local database.",
  );
  const created = await request.post("/api/library", {
    data: {
      text: `Addressable Library fixture ${crypto.randomUUID()}`,
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const item = (await created.json()).item as {
    id: string;
    version: number;
  };
  try {
    await page.goto("/library?view=review");
    await page.getByRole("tab", { name: "Browse" }).click();
    await expect(page).toHaveURL(/\/library$/);
    await page.goto("/library?view=notes");
    const notesNav = page.getByRole("navigation", { name: "Library views" });
    await expect(notesNav.getByRole("link")).toHaveCount(4);
    for (const name of ["Browse", "Review items", "Archived", "People"]) {
      await expect(
        notesNav.getByRole("link", { name, exact: true }),
      ).toHaveAccessibleName(name);
    }
    await expect(notesNav.getByRole("link", { name: "Browse" })).toBeVisible();
    await expect(
      page.getByRole("tablist", { name: "Library views" }),
    ).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Notes" })).toBeVisible();
    await page.goto("/library?view=review");
    await page.getByRole("tab", { name: "Review items" }).press("ArrowRight");
    await expect(page).toHaveURL(/\/library\?status=archived$/);
    await expect(page.getByRole("tab", { name: "Archived" })).toBeFocused();
    await page.goBack();
    await expect(
      page.getByRole("tab", { name: "Review items" }),
    ).toHaveAttribute("aria-selected", "true");

    await page.goto("/library?view=notes");
    await page.goto(`/library/${item.id}`);
    await expect(
      page.getByRole("link", { name: /Back to Library/i }),
    ).toHaveAttribute("href", "/library?view=notes");
    await page.getByRole("link", { name: /Back to Library/i }).click();
    await expect(page).toHaveURL(/\/library\?view=notes$/);
    await expect(page.getByRole("region", { name: "Notes" })).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Library views" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Library views" }).getByRole("link"),
    ).toHaveCount(4);
    for (const name of ["Browse", "Review items", "Archived", "People"]) {
      await expect(
        page
          .getByRole("navigation", { name: "Library views" })
          .getByRole("link", { name, exact: true }),
      ).toHaveAccessibleName(name);
    }
  } finally {
    const current = await request.get(`/api/library/${item.id}`);
    if (current.ok()) {
      const latest = (await current.json()).item as { version: number };
      await request.patch(`/api/library/${item.id}`, {
        data: { version: latest.version, status: "archived" },
      });
    }
  }
});

test("Discover stays addressable without joining the primary Library tabs", async ({
  page,
  request,
}) => {
  test.skip(
    !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Discover labels use a disposable local database.",
  );
  const created = await request.post("/api/library", {
    data: {
      text: `Design rule Discover fixture ${crypto.randomUUID()}`,
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const item = (await created.json()).item as {
    id: string;
    version: number;
  };
  try {
    await page.goto("/library?view=discover");
    await expect(
      page.getByRole("navigation", { name: "Library views" }),
    ).toBeVisible();
    await expect(
      page.getByRole("tablist", { name: "Library views" }),
    ).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Discover" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open item" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Keep", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Show again next week" }),
    ).toBeVisible();
    const more = page.getByText("More actions", { exact: true });
    await expect(more).toBeVisible();
    await more.click();
    await expect(
      page.getByRole("button", { name: "Create task" }),
    ).toBeVisible();
  } finally {
    const current = await request.get(`/api/library/${item.id}`);
    if (current.ok()) {
      const latest = (await current.json()).item as { version: number };
      await request.patch(`/api/library/${item.id}`, {
        data: { version: latest.version, status: "archived" },
      });
    }
  }
});
