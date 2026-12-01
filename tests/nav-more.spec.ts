import { expect, test } from "@playwright/test";

async function visibleMoreButton(page: import("@playwright/test").Page) {
  return page
    .locator("button[aria-expanded]:visible")
    .filter({ hasText: "More" });
}

test.describe("production More navigation", () => {
  test("opens independent Settings sections from deep links", async ({
    page,
  }) => {
    await page.goto("/settings#sync");
    const sync = page.getByRole("button", { name: /Sync/ }).first();
    const backups = page.getByRole("button", { name: /Backups/ }).first();
    await expect(sync).toHaveAttribute("aria-expanded", "true");
    await expect(backups).toHaveAttribute("aria-expanded", "false");
    await backups.click();
    await expect(sync).toHaveAttribute("aria-expanded", "true");
    await expect(backups).toHaveAttribute("aria-expanded", "true");
  });

  test("shows the flat Review, Crew, and Settings destination list", async ({
    page,
  }) => {
    await page.route("**/api/navigation-counts", (route) =>
      route.fulfill({ json: { pendingReview: 4 } }),
    );
    await page.goto("/");
    const more = await visibleMoreButton(page);
    await expect(more).toHaveCount(1);
    await more.click();

    const panel = page.locator(".more-panel:visible");
    await expect(panel).toBeVisible();
    await expect(panel.locator("h3")).toHaveCount(0);
    await expect(panel.getByRole("button")).toHaveCount(0);
    for (const path of [
      "/scratch",
      "/review-digest",
      "/outcomes",
      "/source-impact",
      "/runs",
      "/activity",
      "/handoff",
      "/work-session",
      "/weekly-closeout",
    ])
      await expect(panel.locator(`a[href="${path}"]`)).toHaveCount(0);
    const review = panel.getByRole("link", { name: /Review queue/ });
    await expect(review).toHaveAttribute("href", "/movement/review");
    await expect(review).toContainText("4");
    await expect(
      panel.getByRole("link", { name: "Settings", exact: true }),
    ).toBeVisible();
    await expect(panel.getByRole("link")).toHaveCount(3);
    await expect(
      panel.getByRole("button", { name: "Workshop", exact: true }),
    ).toHaveCount(0);
  });

  test("supports keyboard open, close, and focus on More", async ({ page }) => {
    await page.goto("/");
    const more = await visibleMoreButton(page);
    await more.focus();
    await expect(more).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".more-panel:visible")).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(
      page.locator(".more-panel:visible").getByRole("link").first(),
    ).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".more-panel:visible")).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test("opens Crew from More and keeps Scratch in primary navigation", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.getByRole("link", { name: "Crew", exact: true }),
    ).toHaveCount(0);
    const scratch = page.getByRole("link", { name: "Scratch", exact: true });
    await expect(scratch).toHaveAttribute("href", "/scratch");
    await scratch.click();
    await expect(scratch).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { name: "Scratch", exact: true }),
    ).toBeVisible();

    const more = await visibleMoreButton(page);
    await more.press("Enter");
    const panel = page.locator(".more-panel:visible");
    await panel.getByRole("link", { name: "Crew", exact: true }).press("Enter");
    await expect(page).toHaveURL(/\/crew$/);
    await expect(panel).toHaveCount(0);
    await expect(page.locator("header.topbar")).toContainText("Crew");
    await more.press("Enter");
    await expect(
      panel.getByRole("link", { name: "Crew", exact: true }),
    ).toHaveAttribute("aria-current", "page");
  });

  test("keeps the flat More destinations reachable on mobile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 844 });
    await page.goto("/");
    await page.getByRole("button", { name: "More", exact: true }).click();
    const panel = page.locator(".more-mobile .more-panel:visible");
    await expect(
      panel.getByRole("link", { name: /Review queue/ }),
    ).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Settings", exact: true }),
    ).toBeVisible();
    await expect(panel.getByRole("link", { name: "Crew" })).toBeVisible();
    await expect(
      panel.getByRole("link", { name: /^(Tasks|Quests|Projects)$/ }),
    ).toHaveCount(0);
    await expect(panel.locator("h3")).toHaveCount(0);
    await expect(panel.getByRole("button")).toHaveCount(0);
    await expect(panel.getByRole("link")).toHaveCount(3);
    const tasks = page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Tasks", exact: true });
    await expect(tasks).toHaveAttribute("href", "/tasks");
    await tasks.click();
    await expect(page).toHaveURL("/tasks");
    await expect(tasks).toHaveAttribute("aria-current", "page");
  });

  for (const width of [320, 393, 768, 1440]) {
    test(`keeps the compact screen header and home actions clear at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
      await page.goto("/");

      const headerHeight = await page
        .locator("header.topbar")
        .evaluate((element) => element.getBoundingClientRect().height);
      expect(headerHeight).toBeLessThanOrEqual(width < 700 ? 36 : 40);
      await expect(page.locator('[aria-label="Camp navigation"]')).toHaveCount(
        0,
      );
      await expect(
        page.getByText("Quick actions", { exact: true }),
      ).toHaveCount(0);
      await expect(page.locator("header.topbar .top-actions")).toHaveCount(0);

      if (width < 1100) {
        const nav = page.getByRole("navigation", { name: "Main navigation" });
        const items = nav.locator(".bottom-link");
        await expect(items).toHaveCount(6);
        const positions = await items.evaluateAll((elements) =>
          elements.map((element) => {
            const item = element.getBoundingClientRect();
            const icon = element.querySelector("svg")!.getBoundingClientRect();
            return {
              width: item.width,
              center: item.x + item.width / 2,
              iconCenter: icon.x + icon.width / 2,
            };
          }),
        );
        const step = positions[1].center - positions[0].center;
        for (const [index, position] of positions.entries()) {
          expect(position.width).toBeGreaterThanOrEqual(44);
          expect(Math.abs(position.width - positions[0].width)).toBeLessThan(1);
          expect(Math.abs(position.iconCenter - position.center)).toBeLessThan(
            1,
          );
          expect(
            Math.abs(position.center - (positions[0].center + index * step)),
          ).toBeLessThan(1);
        }

        await nav.getByRole("button", { name: "More", exact: true }).click();
        const panel = await nav.locator(".more-panel").boundingBox();
        expect(panel).not.toBeNull();
        expect(panel!.x).toBeGreaterThanOrEqual(0);
        expect(panel!.x + panel!.width).toBeLessThanOrEqual(width);
      }
    });
  }
});
