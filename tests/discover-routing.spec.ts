import { expect, test } from "@playwright/test";

test("Discover routes Review captures to Movement Review", async ({ page }) => {
  await page.route("**/api/library/discover", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        item: {
          id: "11111111-1111-4111-8111-111111111111",
          version: 1,
          title: "Review capture",
          kind: "Review",
          body: "Review text",
          originalUrl: null,
          userComment: null,
          previewExcerpt: null,
          reason: "recent",
        },
      }),
    });
  });

  await page.goto("/library?view=discover");
  await expect(page.getByRole("button", { name: "Create quest" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("link", { name: "Open review item" }),
  ).toHaveAttribute(
    "href",
    "/movement/review?item=11111111-1111-4111-8111-111111111111",
  );
});
