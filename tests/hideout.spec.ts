import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function expectNoOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

test.describe("M2-04 live Hideout", () => {
  test("starts with actionable work and opens Workshop from More with keyboard focus", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Hideout", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Camp navigation" }),
    ).toHaveCount(0);
    await expect(page.getByText("Quick actions", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("heading", { name: "This week", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Edit week", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Next task" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("heading", { name: "At camp" })).toHaveCount(0);

    const more = page.getByRole("button", { name: "More", exact: true });
    await more.press("Enter");
    const destinations = page.getByRole("group", { name: "More destinations" });
    await expect(
      destinations.getByRole("link", { name: /Review queue/ }),
    ).toHaveAttribute("href", "/movement/review");
    if ((page.viewportSize()?.width ?? 0) < 1100) {
      await expect(
        destinations.getByRole("button", { name: "Workshop", exact: true }),
      ).toHaveCount(0);
      await destinations.getByRole("button", { name: "Search" }).press("Enter");
      await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(more).toBeFocused();
      return;
    }
    await destinations
      .getByRole("button", { name: "Workshop", exact: true })
      .press("Enter");
    const dialog = page.getByRole("dialog", { name: "Workshop" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("Provider: Disconnected", { exact: true }).first(),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(more).toBeFocused();
  });

  test("fits every required viewport and keeps bottom navigation clear", async ({
    page,
  }) => {
    for (const width of [320, 393, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
      await page.goto("/");
      await expectNoOverflow(page);
      const navigation = page.getByRole("navigation", {
        name: "Main navigation",
      });
      if (width < 1100) {
        await expect(navigation).toBeVisible();
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
        const navBox = await navigation.boundingBox();
        const lastControl = page
          .locator(
            "main button:visible, main a[href]:visible, main summary:visible, main h1:visible",
          )
          .last();
        const controlBox = await lastControl.boundingBox();
        expect(navBox).not.toBeNull();
        expect(controlBox).not.toBeNull();
        expect(controlBox!.y + controlBox!.height).toBeLessThanOrEqual(
          navBox!.y + 1,
        );
      } else {
        await expect(navigation).toBeHidden();
      }
    }
  });

  test("passes axe on mobile and desktop Hideout", async ({ page }) => {
    for (const width of [393, 1440]) {
      await page.setViewportSize({ width, height: width === 393 ? 844 : 900 });
      await page.goto("/");
      const scan = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(scan.violations.map(({ id }) => id)).toEqual([]);
    }
  });
});
