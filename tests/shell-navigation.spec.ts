import { expect, test } from "@playwright/test";

test.describe("workspace shell navigation", () => {
  test("shows the current screen in the compact header", async ({ page }) => {
    const routes = [
      ["/movement", "Movement"],
      ["/movement/review", "Movement / Review"],
      ["/collections", "Collections"],
      ["/library/memories", "Library / Memories"],
      ["/library/vault", "Library / Originals"],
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

  test("keeps workspace and People queries separate and restores keyboard focus", async ({
    page,
  }) => {
    await page.goto("/");
    await page
      .getByRole("button", { name: "More", exact: true })
      .filter({ visible: true })
      .click();
    await page
      .getByRole("button", { name: "Search", exact: true })
      .filter({ visible: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Search" });
    const search = dialog.getByRole("textbox", {
      name: "Search your Library, projects, and quests",
    });
    await search.fill("meeting notes");
    await expect(dialog.locator('a[href*="/library/vault"]')).toHaveCount(0);
    await dialog
      .getByRole("button", { name: "People", exact: true })
      .press("Enter");
    const people = dialog.getByRole("searchbox", {
      name: "Search selected People",
    });
    await expect(people).toBeFocused();
    await expect(people).toHaveValue("");
    await dialog
      .getByRole("button", { name: "Workspace", exact: true })
      .press("Enter");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("meeting notes");
  });
});
