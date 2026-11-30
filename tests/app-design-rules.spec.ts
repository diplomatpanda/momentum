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
    .getByLabel("Text or URL")
    .fill(`Synthetic capture with recovery ${crypto.randomUUID()}`);
  await dialog
    .getByRole("button", {
      name: /^Save to Scratch(?: \(Ctrl\/Cmd\+Enter\))?$/,
    })
    .click();
  const toast = page.locator(".success-toast");
  const receipt = page.getByRole("link", { name: "Open Scratch" });
  await expect(toast).toBeVisible();
  await expect(receipt).toHaveAttribute("href", /^\/scratch#scratch-/);
  await expect(toast).toHaveCount(0);
  await expect(receipt).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(receipt).toHaveCount(0);
});

test("Tasks uses a second bottom rail and keeps planning tools and legacy links", async ({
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
  await page.goto("/tasks?from=fixture");
  await expect(
    page.getByRole("navigation", { name: "Quests views" }),
  ).toHaveCount(0);
  const more = page.getByRole("button", { name: "More", exact: true }).first();
  const rail = page.getByRole("group", { name: "Task actions", exact: true });
  const create = rail.getByRole("button", { name: "Create item", exact: true });
  const hide = rail.getByRole("button", {
    name: "Hide empty parents",
    exact: true,
  });
  const filter = page.getByRole("combobox", { name: "Project filter" });
  const expand = rail.getByRole("button", { name: "Expand all", exact: true });
  const topbar = page.getByRole("banner");
  const main = page.getByRole("main");
  await expect(
    topbar.getByRole("heading", { name: "Tasks", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Momentum · Tasks");
  await expect(main.getByRole("heading", { level: 1 })).toHaveCount(0);
  await expect(
    page.getByRole("group", { name: "Task view", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^(Board|List)$/ }),
  ).toHaveCount(0);
  await expect(create).toBeVisible();
  await more.click();
  const moreMenu = page.getByRole("group", { name: "More destinations" });
  await expect(
    moreMenu.getByRole("link", { name: /^(Tasks|Projects|Quests)$/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Tasks", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");

  for (const width of [320, 393, 768, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(filter).toBeInViewport();
    await expect(rail).toBeInViewport();
    const railBox = (await rail.boundingBox())!;
    const bottomNav = page.getByRole("navigation", { name: "Main navigation" });
    if (width < 1100) {
      const navBox = (await bottomNav.boundingBox())!;
      expect(
        Math.abs(navBox.y - railBox.y - railBox.height),
      ).toBeLessThanOrEqual(1);
    } else {
      await expect(bottomNav).toBeHidden();
      expect(Math.abs(844 - railBox.y - railBox.height)).toBeLessThanOrEqual(1);
    }
    for (const control of [create, expand, hide]) {
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(railBox.y);
      expect(box.y + box.height).toBeLessThanOrEqual(
        railBox.y + railBox.height,
      );
    }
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
        await testInfo.attach(`tasks-rail-${width}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
    }
  }

  expect(planningReads).toEqual([]);
  await create.press("Enter");
  const form = page.getByRole("dialog", { name: "Create item", exact: true });
  await expect(form.getByRole("combobox", { name: "Type" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(create).toBeFocused();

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
  await expect
    .poll(() => planningReads.slice().sort())
    .toEqual(["/api/templates/projects", "/api/templates/quests"]);

  await page.goto("/quests?view=portfolio&from=legacy");
  await expect(page).toHaveURL("/tasks?from=legacy");
  await expect(
    topbar.getByRole("heading", { name: "Tasks", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Quests views" }),
  ).toHaveCount(0);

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
