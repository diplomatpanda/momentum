import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("Quick Capture keeps recovery actions after success feedback", async ({
  baseURL,
  page,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
  await page.goto("/");
  await page
    .getByRole("button", { name: "Capture", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await dialog
    .getByRole("textbox", { name: "What did you find?" })
    .fill(`Synthetic capture with recovery ${crypto.randomUUID()}`);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const toast = page.locator(".success-toast");
  const receipt = page.getByRole("link", { name: "Open saved item" });
  await expect(toast).toBeVisible();
  await expect(receipt).toHaveAttribute("href", /^\/library\//);
  await expect(toast).toHaveCount(0);
  await expect(receipt).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(receipt).toHaveCount(0);
});

test("Quests opens on the task controls and keeps each view addressable", async ({
  baseURL,
  page,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
  test.skip(
    testInfo.project.name !== "desktop",
    "This test sets its own widths.",
  );

  const planningReads: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (
      request.method() === "GET" &&
      [
        "/api/portfolio",
        "/api/templates/projects",
        "/api/templates/quests",
      ].includes(pathname)
    )
      planningReads.push(pathname);
  });
  await page.goto("/quests?from=fixture");
  const views = page.getByRole("navigation", { name: "Quests views" });
  const toggle = page.getByRole("group", { name: "Task view", exact: true });
  const filter = page.getByRole("combobox", { name: "Project filter" });
  await expect(views.getByRole("link", { name: "Tasks" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  for (const width of [320, 393, 768, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(toggle).toBeInViewport();
    await expect(filter).toBeInViewport();
    expect(
      await page.evaluate(() => {
        const root = document.documentElement;
        return root.scrollWidth <= root.clientWidth + 1;
      }),
    ).toBe(true);
    if (width === 393 || width === 1366) {
      const scan = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(scan.violations.map(({ id }) => id)).toEqual([]);
      if (process.env.MOMENTUM_SCREENSHOTS === "1")
        await testInfo.attach(`quests-board-${width}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
    }
  }

  await toggle.getByRole("button", { name: "List" }).press("Enter");
  expect(planningReads).toEqual([]);
  await expect(toggle.getByRole("button", { name: "List" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await views.getByRole("link", { name: "Portfolio" }).press("Enter");
  await expect(page).toHaveURL(/from=fixture&view=portfolio$/);
  await expect(
    page.getByRole("heading", { name: "Portfolio planning" }),
  ).toBeVisible();
  await expect.poll(() => planningReads).toEqual(["/api/portfolio"]);
  await page.goBack();
  await expect(toggle).toBeVisible();
  await expect(toggle.getByRole("button", { name: "List" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.goForward();
  await expect(views.getByRole("link", { name: "Portfolio" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await views.getByRole("link", { name: "Projects" }).click();
  await expect(
    page.getByRole("region", { name: "Active projects" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Recurrence", exact: true }),
  ).toBeHidden();
  await page.getByText("Planning tools", { exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Recurrence", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New project template" }),
  ).toBeEnabled();
  expect(planningReads.slice().sort()).toEqual([
    "/api/portfolio",
    "/api/templates/projects",
    "/api/templates/quests",
  ]);

  await page.goto("/quests#weekly-shortlist");
  await expect(page).toHaveURL(/\/#weekly-shortlist$/);
  await expect(
    page.getByRole("region", { name: "Weekly list", exact: true }),
  ).toBeVisible();
});

test("Hideout leads with actionable weekly work", async ({ baseURL, page }) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "This week", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edit week", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Next task" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "At camp" })).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Local briefing" }),
  ).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Milestones" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("heading", { name: "Crew" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edit week", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Edit week", exact: true }).click();
  await expect(page.getByRole("region", { name: "Weekly list" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edit week", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save list", exact: true }),
  ).toBeVisible();
});
