import { expect, test } from "@playwright/test";

test.describe("primary navigation", () => {
  test("exposes Settings directly and retires More/Crew navigation", async ({
    page,
  }) => {
    await page.goto("/");
    const primary = page
      .getByRole("complementary", { name: "Primary navigation" })
      .or(page.getByRole("navigation", { name: "Main navigation" }));
    const settings = primary.getByRole("link", {
      name: "Settings",
      exact: true,
    });
    await expect(settings).toBeVisible();
    await expect(page.getByText("More", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Crew", exact: true }),
    ).toHaveCount(0);
    await expect(settings).toHaveAttribute("href", "/settings");
    await settings.press("Enter");
    await expect(settings).toHaveAttribute("aria-current", "page");
  });

  test("keeps capture at the right edge on desktop and phone", async ({
    page,
  }) => {
    for (const width of [1440, 393]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      if (width > 1099) {
        const topbar = page.locator("header.topbar");
        const captureBox = await topbar
          .getByRole("button", { name: "Capture" })
          .boundingBox();
        const headerBox = await topbar.boundingBox();
        expect(captureBox).not.toBeNull();
        expect(headerBox).not.toBeNull();
        expect(
          headerBox!.x + headerBox!.width - captureBox!.x - captureBox!.width,
        ).toBeLessThan(50);
      } else {
        const nav = page.getByRole("navigation", { name: "Main navigation" });
        const items = nav.locator(".bottom-link");
        await expect(items).toHaveCount(6);
        await expect(items.last()).toContainText("Capture");
        const capture = items.last();
        const settings = nav.getByRole("link", {
          name: "Settings",
          exact: true,
        });
        await expect(settings).toBeVisible();
        const captureBox = await capture.boundingBox();
        const settingsBox = await settings.boundingBox();
        expect(captureBox).not.toBeNull();
        expect(settingsBox).not.toBeNull();
        expect(captureBox!.x).toBeGreaterThan(settingsBox!.x);
      }
      const trigger = page.getByRole("button", {
        name: "Capture",
        exact: true,
      });
      await trigger.press("Enter");
      await expect(
        page.getByRole("dialog", { name: "Quick capture" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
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
