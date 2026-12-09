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

  test("keeps capture beside assistant at the far right of the header", async ({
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
      const capture = topbar.getByRole("button", {
        name: "Capture",
        exact: true,
      });
      await expect(assistant).toBeVisible();
      await expect(capture).toBeVisible();
      await expect(capture).toHaveAttribute("aria-label", "Capture");
      await expect(capture).toHaveText("");
      await expect(capture.locator("svg")).toHaveCount(1);

      const assistantBox = await assistant.boundingBox();
      const captureBox = await capture.boundingBox();
      const headerBox = await topbar.boundingBox();
      expect(assistantBox).not.toBeNull();
      expect(captureBox).not.toBeNull();
      expect(headerBox).not.toBeNull();
      expect(
        captureBox!.x - (assistantBox!.x + assistantBox!.width),
      ).toBeGreaterThanOrEqual(0);
      expect(
        captureBox!.x - (assistantBox!.x + assistantBox!.width),
      ).toBeLessThan(24);
      expect(
        headerBox!.x + headerBox!.width - captureBox!.x - captureBox!.width,
      ).toBeLessThan(50);

      const nav = page.getByRole("navigation", { name: "Main navigation" });
      if (width < 1100) {
        await expect(nav).toBeVisible();
        const links = nav.locator(".bottom-link");
        await expect(links).toHaveCount(6);
        await expect(nav.getByText("Recurring", { exact: true })).toBeVisible();
        await expect(
          nav.getByText("Recurring Tasks", { exact: true }),
        ).toHaveCount(0);
        await expect(nav.getByText("Capture", { exact: true })).toHaveCount(0);
        const positions = await links.evaluateAll((items) =>
          items.map((item) => item.getBoundingClientRect().y),
        );
        expect(new Set(positions).size).toBe(1);
        const labelHeights = await links
          .locator("span")
          .evaluateAll((items) =>
            items.map((item) => item.getBoundingClientRect().height),
          );
        expect(
          Math.max(...labelHeights) - Math.min(...labelHeights),
        ).toBeLessThan(0.5);
      } else {
        await expect(nav).toBeHidden();
      }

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
