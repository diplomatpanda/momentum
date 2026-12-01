import { expect, test } from "@playwright/test";

test.describe("retired Obsidian source-copy UI", () => {
  test("legacy source pages redirect to Library", async ({ page }) => {
    await page.goto("/library/vault");
    await expect(page).toHaveURL(/\/library$/);
    await page.goto("/library/vault/legacy-source");
    await expect(page).toHaveURL(/\/library$/);
  });

  test("legacy source APIs return Gone", async ({ request }) => {
    for (const endpoint of [
      "/api/library/vault",
      "/api/library/vault/legacy-source",
      "/api/library/vault/legacy-source/download",
    ]) {
      const response = await request.get(endpoint);
      expect(response.status(), endpoint).toBe(410);
    }
  });
});
