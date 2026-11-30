import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("weekly editor loads choices on demand and refresh failures retain the last week", async ({
  page,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Requires local fixture");
  let choiceReads = 0;
  let fail = false;
  await page.route("**/api/hideout/work?week=current", async (route) => {
    if (fail) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({
      json: {
        weekStart: "2026-11-30",
        weekVersion: 1,
        taskProgress: { total: 0, completed: 0 },
        items: [],
        agents: [],
      },
    });
  });
  await page.route("**/api/hideout/task-choices", (route) => {
    choiceReads++;
    return route.fulfill({ json: { tasks: [] } });
  });
  await page.goto("/");
  await expect(
    page.getByText("No tasks, quests, or reviews planned this week."),
  ).toBeVisible();
  expect(choiceReads).toBe(0);
  await page.getByRole("button", { name: "Edit week" }).click();
  await expect.poll(() => choiceReads).toBeGreaterThan(0);
  fail = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(
    page.getByRole("alert").filter({ hasText: "Last updated" }),
  ).toBeVisible();
  await expect(
    page.getByText("No tasks, quests, or reviews planned this week."),
  ).toBeVisible();
});
