import { expect, test } from "@playwright/test";

test("retired workflow pages return 404 and old digest settings stay dormant", async ({
  page,
  request,
}) => {
  for (const path of ["/review-digest", "/outcomes", "/source-impact"])
    expect((await request.get(path)).status()).toBe(404);

  await page.addInitScript(() => {
    localStorage.setItem(
      "momentum:review-digest-schedule",
      JSON.stringify({ enabled: true, time: "00:00" }),
    );
  });
  const digestRequests: string[] = [];
  await page.route("**/api/product-workflows/review-digest", (route) => {
    digestRequests.push(route.request().method());
    return route.fulfill({ json: { collected: true } });
  });
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: /today’s review digest/i }),
  ).toHaveCount(0);
  await expect(page.getByText("More", { exact: true })).toHaveCount(0);
  expect(digestRequests).toEqual([]);
});
