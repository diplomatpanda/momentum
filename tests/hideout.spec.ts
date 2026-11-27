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
  test("renders four camp buttons and opens Workshop with keyboard focus", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Hideout", exact: true }),
    ).toBeVisible();
    const camp = page.getByRole("region", { name: "Camp navigation" });
    await expect(camp.getByRole("button")).toHaveCount(4);
    for (const name of ["Quests", "Crew", "Library", "Workshop"]) {
      await expect(
        camp.getByRole("button", { name: new RegExp(`^${name}`) }),
      ).toBeVisible();
    }

    const guide = page.getByRole("link", { name: "Open guide" });
    await expect(guide).toBeHidden();
    const quickActions = page.getByText("Quick actions", { exact: true });
    await quickActions.focus();
    await page.keyboard.press("Enter");
    for (const name of ["Open guide", "Start reviewing", "Capture for review"])
      await expect(page.getByRole("link", { name })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(guide).toBeHidden();

    const workshop = camp.getByRole("button", { name: /^Workshop/ });
    await workshop.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Workshop" });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("Provider: Disconnected", { exact: true }).first(),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(workshop).toBeFocused();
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
