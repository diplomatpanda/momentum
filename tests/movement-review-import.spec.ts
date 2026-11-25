import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.MOMENTUM_REVIEW_SOURCE_FIXTURE,
    "Run with the disposable integration archive.",
  );
});

test("copies an exact Obsidian list in order and leaves its source bytes intact", async ({
  page,
  request,
}, testInfo) => {
  const project = testInfo.project.name;
  const name = `Ordered Review Fixture ${project}`;
  const path = `Notes/${name}.md`;
  const id = createHash("sha256").update(path).digest("hex");
  const originalPath = `/api/library/vault/${id}/download`;
  const before = await request.get(originalPath);
  expect(before.ok()).toBe(true);
  const original = await before.body();

  await page.goto("/");
  const quickActions = page
    .locator("details")
    .filter({ hasText: "Quick actions" });
  await expect(quickActions).not.toHaveAttribute("open", "");
  await quickActions.getByText("Quick actions", { exact: true }).click();
  await quickActions.getByRole("link", { name: "Start reviewing" }).click();
  await page.getByText("Copy an Obsidian list", { exact: true }).click();
  await page.getByLabel("Obsidian note name").fill(name);
  await page.getByRole("button", { name: "Find note" }).click();
  await page.getByRole("button", { name: path, exact: true }).click();
  const entries = page.getByRole("list", { name: "Entries in original order" });
  const items = entries.getByRole("listitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("First " + project + " review");
  await expect(items.nth(1)).toContainText("Resolved");
  await expect(items.nth(2)).toContainText("Reference needs review");

  const violations = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.violations.map(({ id }) => id)).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  await page.setViewportSize({ width: 320, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Copy this list" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "with 3 entries" }),
  ).toBeVisible();

  const pathname = "/api/movement/review";
  const payload = {
    requestId: randomUUID(),
    sourceId: id,
    sourceVersion: 1,
    sourceChecksum: createHash("sha256").update(original).digest("hex"),
  };
  const rejected = await request.post(pathname, {
    data: { ...payload, sourceChecksum: "f".repeat(64) },
  });
  expect(rejected.status()).toBe(409);
  const replay = await request.post(pathname, { data: payload });
  expect(replay.ok()).toBe(true);
  const exactReplay = await request.post(pathname, { data: payload });
  expect(await exactReplay.json()).toEqual(await replay.json());

  const after = await request.get(originalPath);
  expect(await after.body()).toEqual(original);
});
