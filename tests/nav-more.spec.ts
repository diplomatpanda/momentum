import { expect, test } from "@playwright/test";

test.describe("primary navigation", () => {
  test("keeps Settings in the header and retires More/Crew navigation", async ({
    page,
  }) => {
    await page.goto("/");
    const primary = page
      .getByRole("complementary", { name: "Primary navigation" })
      .or(page.getByRole("navigation", { name: "Main navigation" }));
    const settings = page.locator("header.topbar").getByRole("link", {
      name: "Settings",
      exact: true,
    });
    await expect(settings).toBeVisible();
    await expect(
      primary.getByRole("link", { name: "Settings", exact: true }),
    ).toHaveCount(0);
    await expect(
      primary.getByRole("button", { name: "Capture", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("More", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Crew", exact: true }),
    ).toHaveCount(0);
    await expect(settings).toHaveAttribute("href", "/settings");
    await settings.press("Enter");
    await expect(page).toHaveURL(/\/settings$/);
    await expect(settings).toHaveAttribute("aria-current", "page");
  });

  test("keeps Settings beside Assistant and Capture in the six nav slots", async ({
    page,
  }) => {
    for (const width of [1440, 1024, 768, 393, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");

      const topbar = page.locator("header.topbar");
      const assistant = topbar.getByRole("button", {
        name: "Ask assistant",
        exact: true,
      });
      const settings = topbar.getByRole("link", {
        name: "Settings",
        exact: true,
      });
      await expect(assistant).toBeVisible();
      await expect(settings).toBeVisible();
      await expect(
        topbar.getByRole("button", { name: "Capture", exact: true }),
      ).toHaveCount(0);

      const assistantBox = await assistant.boundingBox();
      const settingsBox = await settings.boundingBox();
      const headerBox = await topbar.boundingBox();
      expect(assistantBox).not.toBeNull();
      expect(settingsBox).not.toBeNull();
      expect(headerBox).not.toBeNull();
      expect(
        settingsBox!.x - (assistantBox!.x + assistantBox!.width),
      ).toBeGreaterThanOrEqual(0);
      expect(
        settingsBox!.x - (assistantBox!.x + assistantBox!.width),
      ).toBeLessThan(24);
      expect(
        headerBox!.x + headerBox!.width - settingsBox!.x - settingsBox!.width,
      ).toBeLessThan(50);

      const nav = page.getByRole("navigation", { name: "Main navigation" });
      const capture =
        width < 1100
          ? nav.getByRole("button", { name: "Capture", exact: true })
          : page
              .getByRole("complementary", { name: "Primary navigation" })
              .getByRole("button", { name: "Capture", exact: true });

      if (width < 1100) {
        await expect(nav).toBeVisible();
        const items = nav.locator(".bottom-link");
        await expect(items).toHaveCount(6);
        await expect(items.last()).toHaveClass(/capture-nav-button/);
        await expect(nav.getByText("Recurring", { exact: true })).toBeVisible();
        await expect(
          nav.getByText("Recurring Tasks", { exact: true }),
        ).toHaveCount(0);
        await expect(nav.getByText("Capture", { exact: true })).toHaveCount(0);
        await expect(nav.getByRole("link", { name: "Settings" })).toHaveCount(
          0,
        );
        const positions = await items.evaluateAll((items) =>
          items.map((item) => item.getBoundingClientRect().y),
        );
        expect(new Set(positions).size).toBe(1);
        const labelHeights = await items
          .locator("span")
          .evaluateAll((items) =>
            items.map((item) => item.getBoundingClientRect().height),
          );
        expect(
          Math.max(...labelHeights) - Math.min(...labelHeights),
        ).toBeLessThan(0.5);
      } else {
        await expect(nav).toBeHidden();
        const sidebar = page.getByRole("complementary", {
          name: "Primary navigation",
        });
        await expect(sidebar.locator(".nav-link").last()).toHaveClass(
          /capture-nav-button/,
        );
      }

      await expect(capture).toBeVisible();
      await expect(capture).toHaveAttribute("aria-label", "Capture");
      await expect(capture).toHaveText("");
      await expect(capture.locator("svg")).toHaveCount(1);
      await capture.press("Enter");
      await expect(
        page.getByRole("dialog", { name: "Quick capture" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(capture).toBeFocused();
    }
  });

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
    await expect(
      page.getByRole("link", { name: "Task delegation", exact: true }),
    ).toHaveAttribute("href", "/prompts");
  });
});
