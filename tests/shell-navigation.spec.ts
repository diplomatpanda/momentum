import { expect, test } from "@playwright/test";

test.describe("workspace shell navigation", () => {
  test("shows the current screen in the compact header", async ({ page }) => {
    const routes = [
      ["/movement", "Movement"],
      ["/movement/review", "Movement / Review"],
      ["/collections", "Collections"],
      ["/library/memories", "Library / Memories"],
      ["/library/vault", "Library"],
      ["/runs", "Runs"],
    ] as const;

    for (const [path, breadcrumb] of routes) {
      await page.goto(path);
      await expect(page.locator("header.topbar .crumb strong")).toHaveText(
        breadcrumb,
      );
      await expect(page.locator("header.topbar").getByRole("link")).toHaveCount(
        0,
      );
      await expect(
        page.locator("header.topbar").getByRole("button"),
      ).toHaveCount(0);
      await expect(page).toHaveTitle(/^Momentum · (?!.*[0-9a-f]{8}-)/);
    }
  });
});
