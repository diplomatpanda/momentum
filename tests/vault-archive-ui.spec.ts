import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const note = {
  id: "note-opaque-1",
  path: "notes/Research.md",
  name: "Research.md",
  size: 88,
  family: "notes",
  detailUrl: "/library/vault/note-opaque-1",
  downloadUrl: "/api/library/vault/note-opaque-1/download",
  previewAvailable: true,
  libraryId: "11111111-1111-4111-8111-111111111111",
  libraryUrl: "/library/11111111-1111-4111-8111-111111111111",
};

const attachment = {
  id: "attachment-opaque-1",
  path: "attachments/image.bin",
  name: "image.bin",
  size: 3,
  family: "attachments",
  detailUrl: "/library/vault/attachment-opaque-1",
  downloadUrl: "/api/library/vault/attachment-opaque-1/download",
  previewAvailable: false,
};

async function mockVault(page: Page) {
  await page.route(/\/api\/library\/vault(?:\?.*)?$/, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        available: true,
        items: [note, attachment],
        page: 1,
        pageSize: 24,
        hasNext: false,
        total: 2,
        families: ["attachments", "notes"],
      }),
    });
  });
  await page.route(/\/api\/library\/vault\/note-opaque-1$/, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        item: {
          ...note,
          preview: {
            kind: "text",
            text: "A safe note with https://example.invalid kept inert.",
            truncated: false,
          },
        },
      }),
    });
  });
}

test.describe("Obsidian originals UI", () => {
  test("lists search results, links canonical Library records, and stays within mobile width", async ({
    page,
  }) => {
    await mockVault(page);
    await page.setViewportSize({ width: 393, height: 844 });
    await page.goto("/library/vault");
    await expect(
      page.getByRole("heading", { name: "Obsidian originals" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open Library item" }),
    ).toHaveAttribute("href", /\/library\//);
    await expect(page.getByRole("link", { name: "Research.md" })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(393);
    await page
      .getByRole("searchbox", { name: "Search source copy" })
      .fill("Research");
    await page
      .locator('form[role="search"]')
      .getByRole("button", { name: "Search" })
      .click();
    await expect(page).toHaveURL(/library\/vault/);
  });

  test("renders bounded text as inert escaped content and preserves attachment download affordance", async ({
    page,
  }) => {
    await mockVault(page);
    await page.goto("/library/vault/note-opaque-1");
    await expect(
      page.getByRole("heading", { name: "Plain-text preview" }),
    ).toBeVisible();
    await expect(page.locator("pre")).toContainText("https://example.invalid");
    await expect(page.locator("pre a")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Download original bytes" }),
    ).toHaveAttribute("download", "");
  });

  test("has no critical accessibility findings on desktop", async ({
    page,
  }) => {
    await mockVault(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/library/vault");
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
});
