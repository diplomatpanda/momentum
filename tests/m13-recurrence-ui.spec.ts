import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const widths = [320, 393, 768, 1024, 1440];

async function openRecurrence(page: Page) {
  await page.goto("/quests/recurrence");
  await expect(page.getByRole("heading", { name: "Recurrence" })).toBeVisible();
}

test.describe("M13 recurrence planning", () => {
  test("shows the recovery-gated unavailable state without fake scheduler claims", async ({
    page,
    request,
  }) => {
    await openRecurrence(page);
    const response = await request.get("/api/recurrences");
    if (response.status() === 503) {
      await expect(
        page.getByRole("heading", { name: "Recurrence unavailable" }),
      ).toBeVisible();
      await expect(
        page.getByText(/No scheduler or provider is running/),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "New recurrence" }),
      ).toBeVisible();
    } else {
      expect(response.ok()).toBeTruthy();
      await expect(
        page.getByRole("heading", { name: "Your routines" }),
      ).toBeVisible();
    }
  });

  test("supports the review-first form and visible device timezone", async ({
    page,
  }) => {
    await openRecurrence(page);
    await page.getByRole("button", { name: "New recurrence" }).click();
    await expect(
      page.getByRole("heading", { name: "Plan a routine" }),
    ).toBeVisible();
    const timezone = page.getByLabel("IANA timezone");
    const deviceTimezone = await page.evaluate(
      () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    await expect(timezone).toBeVisible();
    await expect(timezone).toHaveValue(deviceTimezone);
    await timezone.fill("Pacific/Kiritimati");
    await expect(timezone).toHaveValue("Pacific/Kiritimati");
    await expect(page.getByLabel("Frequency")).toBeVisible();
    await page.getByLabel("Frequency").selectOption("monthly");
    await expect(page.getByLabel("Day of month")).toBeVisible();
    await page.getByLabel("Day of month").selectOption("last");
    await expect(
      page.getByRole("button", { name: "Preview dates" }),
    ).toBeVisible();
  });

  for (const width of widths) {
    test(`fits at ${width}px with touch-sized controls`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
      await openRecurrence(page);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const button = page.getByRole("button", { name: "New recurrence" });
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
      if (width === 393 || width === 1440) {
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze();
        expect(results.violations.map((violation) => violation.id)).toEqual([]);
      }
    });
  }
});
