import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the local workspace UI.");
});

const dueTask = {
  id: "00000000-0000-4000-8000-000000000001",
  title: "Water the seedlings",
  projectId: null,
  questGroupId: null,
  schedule: {
    timezone: "UTC",
    startDate: "2026-12-08",
    endDate: null,
    frequency: "daily",
    interval: 1,
    dueOffsetDays: 0,
  },
  state: "needs_doing",
  version: 2,
  currentOccurrence: {
    id: "00000000-0000-4000-8000-000000000002",
    scheduledOn: "2026-12-08",
    dueOn: "2026-12-08",
    state: "needs_doing",
    version: 1,
  },
  history: [],
  legacyHistory: [],
};
const waitingTask = {
  ...dueTask,
  id: "00000000-0000-4000-8000-000000000003",
  title: "Replace the filter next month",
  state: "waiting_to_schedule" as const,
  currentOccurrence: null,
};

async function expectNoOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

test("Home keeps due recurring work in its own toggle and completes without leaving the page", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.removeItem("momentum.hideout.recurring-tasks.open"),
  );
  let completeRequests = 0;
  let weeklyReads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/hideout/work?week=current"))
      weeklyReads += 1;
  });
  await page.route("**/api/recurring-tasks", (route) =>
    route.fulfill({ json: { recurringTasks: [dueTask, waitingTask] } }),
  );
  await page.route("**/api/recurring-tasks/*/complete", async (route) => {
    completeRequests += 1;
    await route.fulfill({
      json: {
        completed: true,
        recurringTask: {
          ...dueTask,
          state: "waiting_to_schedule",
          currentOccurrence: null,
        },
      },
    });
  });

  await page.goto("/");
  const panel = page.locator(".hideout-recurring-tasks");
  const toggle = panel.getByRole("button", { name: /Recurring Tasks/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByText("Water the seedlings")).toBeVisible();
  await expect(panel.getByText("Replace the filter next month")).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByText("Water the seedlings")).toHaveCount(0);
  await toggle.click();
  await expect(panel.getByText("Water the seedlings")).toBeVisible();

  const weeklyReadsBeforeComplete = weeklyReads;
  await panel.getByRole("button", { name: /Complete/ }).click();
  await expect(panel.getByText("Water the seedlings")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Hideout" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(weeklyReads).toBe(weeklyReadsBeforeComplete);
  expect(completeRequests).toBe(1);
});

test("Home reconciles a waiting recurring task when its schedule date starts", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-12-08T23:59:50.000Z") });
  let reads = 0;
  await page.route("**/api/recurring-tasks", (route) => {
    reads += 1;
    return route.fulfill({
      json: { recurringTasks: [reads === 1 ? waitingTask : dueTask] },
    });
  });
  await page.goto("/");
  const panel = page.locator(".hideout-recurring-tasks");
  await expect(panel.getByText("Water the seedlings")).toHaveCount(0);
  await page.clock.fastForward(11_000);
  await expect(panel.getByText("Water the seedlings")).toBeVisible();
  expect(reads).toBeGreaterThanOrEqual(2);
});

test("Recurring Tasks stays usable, overflow-free and accessible on phone and desktop", async ({
  page,
}) => {
  await page.route("**/api/recurring-tasks", (route) =>
    route.fulfill({ json: { recurringTasks: [dueTask] } }),
  );
  await page.route("**/api/projects", (route) =>
    route.fulfill({ json: { projects: [] } }),
  );
  await page.route("**/api/quest-groups", (route) =>
    route.fulfill({ json: { quests: [] } }),
  );

  for (const width of [393, 1440]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await page.goto("/recurring-tasks");
    await expect(
      page.getByRole("heading", { name: "Recurring Tasks", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /New recurring task/ }).click();
    const dialog = page.getByRole("dialog", { name: "New recurring task" });
    await expect(dialog.getByLabel("Task name")).toBeVisible();
    await expect(dialog.getByLabel("Task name")).toBeFocused();
    await expect(dialog.getByLabel("Project")).toBeVisible();
    await expect(dialog.getByLabel("Quest")).toBeVisible();
    await expectNoOverflow(page);
    const scan = await new AxeBuilder({ page })
      .include("dialog.dialog")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(scan.violations.map(({ id }) => id)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /New recurring task/ }),
    ).toBeFocused();
  }
});

test("editing a recurring task preserves its stored schedule timezone", async ({
  page,
}) => {
  const savedBodies: Record<string, unknown>[] = [];
  await page.route("**/api/recurring-tasks", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { recurringTasks: [dueTask] } });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/recurring-tasks/*", async (route) => {
    if (route.request().method() === "PATCH") {
      savedBodies.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { recurringTask: dueTask } });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/projects", (route) =>
    route.fulfill({ json: { projects: [] } }),
  );
  await page.route("**/api/quest-groups", (route) =>
    route.fulfill({ json: { quests: [] } }),
  );

  await page.goto("/recurring-tasks");
  await page.getByRole("button", { name: /Edit/ }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => savedBodies.length).toBe(1);
  expect((savedBodies[0].schedule as Record<string, unknown>)?.timezone).toBe(
    "UTC",
  );
});
