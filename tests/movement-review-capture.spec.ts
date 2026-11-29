import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

test("a Scratch item can be moved to Review", async ({ page, request }) => {
  const title = `Review capture ${randomUUID()}`;
  const created = await request.post("/api/library", {
    data: { requestId: randomUUID(), text: title, kind: "Scratch" },
  });
  expect(created.status()).toBe(201);
  const { item } = await created.json();
  await page.goto("/scratch");
  const row = page.getByRole("listitem").filter({ hasText: title });
  await row.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Moved to Review");
  await expect(page.getByRole("link", { name: "Open Review" })).toBeVisible();
  await expect(row).toHaveCount(0);
  const response = await request.get(`/api/library/${item.id}`);
  expect(response.ok()).toBeTruthy();
  const { item: reviewed } = await response.json();
  expect(reviewed.id).toBe(item.id);
  expect(reviewed.kind).toBe("Note");
  expect(reviewed.tags ?? []).not.toContain("scratch");
});
