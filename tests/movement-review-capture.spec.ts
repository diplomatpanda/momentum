import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

test("a queued Review capture keeps its type, opens in Review, and can be undone", async ({
  page,
  request,
}) => {
  const title = `Review capture ${randomUUID()}`;
  await page.goto("/?capture=review");
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await expect(dialog).toBeVisible();
  await page.getByRole("radio", { name: "Review", exact: true }).check();
  await page.getByLabel("Text or URL").fill(title);
  const blockSave = "**/api/library";
  await page.route(blockSave, (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /Queued on this device/ }),
  ).toBeVisible();
  await page.unroute(blockSave);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(
    page.getByRole("link", { name: "Open review item" }),
  ).toBeVisible();
  const response = await request.get(
    "/api/search?" + new URLSearchParams({ q: title, type: "review" }),
  );
  expect(response.ok()).toBeTruthy();
  const { library } = await response.json();
  expect(library).toHaveLength(1);
  expect(library[0].kind).toBe("Review");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Open review item" }),
  ).toHaveCount(0);
  const item = await request.get("/api/library/" + library[0].id);
  expect((await item.json()).item.status).toBe("archived");

  await page.goto("/library?status=archived");
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
});
