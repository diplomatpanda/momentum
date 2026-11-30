import { expect, test } from "@playwright/test";

async function visibleMoreButton(page: import("@playwright/test").Page) {
  return page
    .locator("button[aria-expanded]:visible")
    .filter({ hasText: "More" });
}

test.describe("production More navigation", () => {
  test("opens Review, Search, and Workshop from More", async ({ page }) => {
    await page.route("**/api/navigation-counts", (route) =>
      route.fulfill({ json: { pendingReview: 4, runsAwaitingReview: 2 } }),
    );
    await page.goto("/");
    const more = await visibleMoreButton(page);
    await expect(more).toHaveCount(1);
    await more.click();

    const panel = page.locator(".more-panel:visible");
    await expect(panel).toBeVisible();
    const review = panel.getByRole("link", { name: /Review queue/ });
    await expect(review).toHaveAttribute("href", "/movement/review");
    await expect(review).toContainText("4");
    const runs = panel.getByRole("link", { name: /Runs/ });
    await expect(runs).toHaveAttribute("href", "/runs");
    await expect(runs).toContainText("2");
    await expect(
      panel.getByRole("button", { name: "Search", exact: true }),
    ).toBeVisible();
    const workshop = panel.getByRole("button", {
      name: "Workshop",
      exact: true,
    });
    await expect(workshop).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Sync & storage" }),
    ).toHaveAttribute("href", "/offline?view=device");
    await panel.getByRole("button", { name: "Search", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Search", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await more.click();
    await workshop.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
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
      page.locator(".more-panel:visible").getByRole("searchbox"),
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

  test("keeps full More destinations reachable in mobile navigation", async ({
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
      panel.getByRole("button", { name: "Search", exact: true }),
    ).toBeVisible();
    await expect(panel.getByRole("link", { name: "Crew" })).toBeVisible();
    await expect(
      panel.getByRole("link", { name: /^(Tasks|Quests|Projects)$/ }),
    ).toHaveCount(0);
    await expect(
      panel.getByRole("button", { name: "Workshop", exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Sync & storage", exact: true }),
    ).toHaveAttribute("href", "/offline?view=device");
    const tasks = page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Tasks", exact: true });
    await expect(tasks).toHaveAttribute("href", "/tasks");
    await tasks.click();
    await expect(page).toHaveURL("/tasks");
    await expect(tasks).toHaveAttribute("aria-current", "page");
  });

  test("returns focus to More after closing Search", async ({ page }) => {
    await page.goto("/");
    const more = await visibleMoreButton(page);
    await more.click();
    await page
      .locator(".more-panel:visible")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Search", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await expect(more).toBeFocused();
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
