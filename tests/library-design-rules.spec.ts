import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Library hierarchy checks use the local disposable workspace.",
  );
});

async function mockLibrary(page: Page) {
  await page.route("**/api/library/cards**", (route) =>
    route.fulfill({
      json: { items: [], nextCursor: null, total: 0, subtypeCounts: {} },
    }),
  );
}

test("Library keeps the icon toolbar focused and removes retired controls", async ({
  page,
}) => {
  await mockLibrary(page);
  await page.goto("/library");

  const toolbar = page.getByRole("group", { name: "Library toolbar" });
  const views = toolbar.getByRole("navigation", { name: "Library views" });
  await expect(
    views.getByRole("link", { name: "Browse", exact: true }),
  ).toBeVisible();
  await expect(
    views.getByRole("link", { name: "Review items", exact: true }),
  ).toBeVisible();
  await expect(
    views.getByRole("link", { name: "Archived", exact: true }),
  ).toHaveCount(0);
  await expect(
    views.getByRole("link", { name: "People", exact: true }),
  ).toHaveCount(0);

  for (const name of ["Search Library", "Subtype", "Tags", "Needs filing"]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(
    page.getByRole("button", { name: "Multi-select", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Outstanding decision only", { exact: true }),
  ).toHaveCount(0);

  const search = page.getByRole("button", {
    name: "Search Library",
    exact: true,
  });
  await search.click();
  await expect(
    page.getByRole("searchbox", { name: "Search Library" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  const subtype = page.getByRole("button", { name: "Subtype", exact: true });
  await subtype.click();
  await expect(page.getByRole("combobox", { name: "Subtype" })).toBeFocused();

  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
});

test("Library toolbar fits on a 320px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mockLibrary(page);
  await page.goto("/library");

  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);

  const topEdges: number[] = [];
  for (const name of [
    "Browse",
    "Review items",
    "Search Library",
    "Subtype",
    "Tags",
    "Needs filing",
  ]) {
    const control = page.getByRole(
      name === "Browse" || name === "Review items" ? "link" : "button",
      { name, exact: true },
    );
    const box = await control.boundingBox();
    expect(box, `${name} should have a hit target`).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    topEdges.push(box!.y);
  }
  expect(Math.max(...topEdges) - Math.min(...topEdges)).toBeLessThan(1);
  const header = await page.locator(".topbar").boundingBox();
  expect(Math.min(...topEdges)).toBeGreaterThan(header!.y + header!.height);
});

test("Library Review enters the pending reader directly", async ({ page }) => {
  await page.route("**/api/movement/review?**", (route) =>
    route.fulfill({ json: { counts: { pending: 0 }, items: [] } }),
  );
  await page.goto("/library?view=review");
  await expect(page).toHaveURL(/\/library\?view=review$/);
  await expect(page.locator("[data-testid=movement-review]")).toBeVisible();
  await expect(page.getByText("No decisions are waiting.")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Review list status" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Outstanding decision only", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Start reviewing", exact: true }),
  ).toHaveCount(0);
});

test("previous Library Review links retain item and position when redirected", async ({
  request,
}) => {
  const item = crypto.randomUUID();
  const response = await request.get("/movement/review", {
    params: { from: "library", item, position: "4" },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toBe(
    `/library?view=review&item=${item}&position=4`,
  );
});

test("old Archive links redirect to Settings and preserve filters", async ({
  page,
}) => {
  await mockLibrary(page);
  await page.goto("/library?status=archived&q=old%20note&archiveMonth=2026-12");
  await expect(page).toHaveURL(
    /\/settings\/archive\?q=old\+note&archiveMonth=2026-12$/,
  );
  await expect(
    page.getByRole("heading", { name: "Archive", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Archive month")).toHaveValue("2026-12");
});

test("title-only note cards use the compact body treatment", async ({
  page,
}) => {
  await page.route("**/api/library/cards**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "title-only",
            title: "Title only",
            kind: "Note",
            status: "active",
            updatedAt: new Date().toISOString(),
            archivedAt: null,
            version: 1,
            excerpt: "",
            tags: [],
            noteSubtype: "note",
            noteSubtypes: ["note"],
          },
        ],
        nextCursor: null,
        total: 1,
        subtypeCounts: { note: 1 },
      },
    }),
  );
  await page.goto("/library");
  await expect(page.locator(".library-card-title-only")).toBeVisible();
  await expect(
    page.locator(".library-card-title-only .library-card-body"),
  ).toHaveCSS("padding-bottom", "8px");
});
