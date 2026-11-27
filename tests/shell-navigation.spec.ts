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

  test("keeps People search separate and carries workspace terms to Obsidian originals", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Search" });
    const search = dialog.getByRole("textbox", {
      name: "Search your Library, projects, and quests",
    });
    await search.fill("meeting notes");
    await expect(
      dialog.getByRole("link", { name: "Search Obsidian originals" }),
    ).toHaveAttribute("href", "/library/vault?q=meeting%20notes");

    await dialog.getByRole("button", { name: "People", exact: true }).click();
    await expect(
      dialog.getByRole("link", { name: "Search Obsidian originals" }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("searchbox", { name: "Search selected People" }),
    ).toBeVisible();
  });

  test("focuses the source-copy search after returning from global Search", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Search" });
    await dialog
      .getByRole("textbox", {
        name: "Search your Library, projects, and quests",
      })
      .fill("meeting notes");
    await dialog
      .getByRole("link", { name: "Search Obsidian originals" })
      .click();

    await expect(page).toHaveURL("/library/vault?q=meeting%20notes");
    const sourceSearch = page.getByRole("searchbox", {
      name: "Search source copy",
    });
    await expect(sourceSearch).toHaveValue("meeting notes");
    await expect(sourceSearch).toBeFocused();
  });
});
