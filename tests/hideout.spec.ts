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
  test("places the optional Habits disclosure before This Week and remembers its state", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.removeItem("momentum.hideout.habits.open"),
    );
    await page.goto("/");
    const habits = page.locator("details.hideout-habits");
    await expect(habits).toHaveAttribute("open", "");
    await expect(habits.getByRole("heading", { name: "Habits" })).toBeVisible();
    const order = await page.evaluate(() => {
      const tracker = document.querySelector(".hideout-habits");
      const weekly = document.querySelector("#weekly-shortlist");
      return Boolean(
        tracker &&
        weekly &&
        tracker.compareDocumentPosition(weekly) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });
    expect(order).toBe(true);

    await habits.locator("summary").click();
    await expect(habits).not.toHaveAttribute("open");
    await expect
      .poll(() =>
        page.evaluate(() =>
          localStorage.getItem("momentum.hideout.habits.open"),
        ),
      )
      .toBe("false");
    await page.reload();
    await expect(page.locator("details.hideout-habits")).not.toHaveAttribute(
      "open",
    );
  });

  test("creates a habit, toggles today's check-in, and archives it reversibly", async ({
    page,
  }) => {
    const name = `Habit check ${Date.now()}`;
    await page.goto("/");
    await page.getByRole("button", { name: "Add habit" }).click();
    await page.getByLabel("Habit name").fill(name);
    await page.getByRole("button", { name: "Create habit" }).click();

    const group = page.getByRole("group", {
      name: new RegExp(`${name} check-ins for`),
    });
    const today = group.locator(".hideout-habit-day.is-today");
    await expect(today).toBeEnabled();
    await today.click();
    await expect(today).toHaveAttribute("aria-pressed", "true");
    await expect(today).toBeEnabled();
    await today.click();
    await expect(today).toHaveAttribute("aria-pressed", "false");

    await page.getByRole("button", { name: `Archive ${name}` }).click();
    await page.getByText("Archived habits (1)").click();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(group).toBeVisible();
  });

  test("starts with actionable work and keeps Settings directly reachable", async ({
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
    ).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Next task" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("heading", { name: "At camp" })).toHaveCount(0);

    await expect(
      page.getByRole("link", { name: "Settings", exact: true }),
    ).toHaveAttribute("href", "/settings");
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
