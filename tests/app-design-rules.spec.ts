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
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const toast = page.locator(".success-toast");
  const receipt = page.getByRole("link", { name: "Open Scratch" });
  await expect(toast).toBeVisible();
  await expect(receipt).toHaveAttribute("href", /^\/scratch#scratch-/);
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
  await expect(
    page.getByRole("navigation", { name: "Quests views" }),
  ).toHaveCount(0);
  const more = page.getByRole("button", { name: "More", exact: true }).first();
  const toggle = page.getByRole("group", { name: "Task view", exact: true });
  const filter = page.getByRole("combobox", { name: "Project filter" });
  const expand = page.getByRole("button", { name: "Expand all", exact: true });
  const topbar = page.getByRole("banner");
  const main = page.getByRole("main");
  const newButtons = main.getByRole("button", {
    name: /^New (task|project|quest|area)$/i,
  });
  await expect(
    topbar.getByRole("heading", { name: "Tasks", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Momentum · Tasks");
  await expect(main.getByRole("heading", { level: 1 })).toHaveCount(0);
  await expect(newButtons).toHaveCount(0);
  await more.click();
  const moreMenu = page.getByRole("group", { name: "More destinations" });
  await expect(moreMenu.getByRole("link")).toContainText([
    "Tasks",
    "Quests",
    "Projects",
  ]);
  await expect(moreMenu.getByRole("link", { name: "Tasks" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.keyboard.press("Escape");

  for (const width of [320, 393, 768, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(toggle).toBeInViewport();
    await expect(filter).toBeInViewport();
    await expect(expand).toBeInViewport();
    const bannerBox = await topbar.boundingBox();
    expect(bannerBox).not.toBeNull();
    const boxes = await Promise.all([
      filter.boundingBox(),
      toggle.boundingBox(),
      expand.boundingBox(),
    ]);
    for (const box of boxes) {
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(
        Math.abs(
          box!.y + box!.height / 2 - (boxes[0]!.y + boxes[0]!.height / 2),
        ),
      ).toBeLessThanOrEqual(1);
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
        await testInfo.attach(`quests-board-${width}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
    }
  }

  const board = toggle.getByRole("button", { name: "Board" });
  const list = toggle.getByRole("button", { name: "List" });
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await board.press("Enter");
  await expect(board).toBeFocused();
  await expect(board).toHaveAttribute("aria-pressed", "true");
  await expect(expand).toHaveCount(0);
  expect(planningReads).toEqual([]);
  await more.click();
  await page
    .getByRole("group", { name: "More destinations" })
    .getByRole("link", { name: "Quests" })
    .press("Enter");
  await expect(page).toHaveURL(/\/quests\?view=quests$/);
  await expect(
    topbar.getByRole("heading", { name: "Quests", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Momentum · Quests");
  await expect(newButtons).toHaveCount(0);
  const questPlanning = page.getByText("Planning tools", { exact: true });
  await questPlanning.click();
  await page.getByRole("button", { name: "New quest", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New quest" })).toBeVisible();
  await page.keyboard.press("Escape");
  await questPlanning.click();
  await page.goBack();
  await expect(board).toHaveAttribute("aria-pressed", "true");
  await list.press("Enter");
  await expect(list).toBeFocused();
  await expect(expand).toBeVisible();
  await page.goForward();
  await more.click();
  await expect(
    page
      .getByRole("group", { name: "More destinations" })
      .getByRole("link", { name: "Quests" }),
  ).toHaveAttribute("aria-current", "page");
  await page
    .getByRole("group", { name: "More destinations" })
    .getByRole("link", { name: "Projects" })
    .click();
  await expect(
    topbar.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Momentum · Projects");
  await expect(newButtons).toHaveCount(0);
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
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
  await page.keyboard.press("Escape");
  const newArea = page.getByRole("button", { name: "New area", exact: true });
  await newArea.click();
  await page
    .getByRole("dialog", { name: "New area" })
    .getByRole("button", { name: "Cancel" })
    .click();
  await expect(newArea).toBeFocused();
  await expect
    .poll(() => planningReads.slice().sort())
    .toEqual(["/api/templates/projects", "/api/templates/quests"]);

  await page.goto("/quests?view=portfolio&from=legacy");
  await expect(page).toHaveURL(/view=projects&from=legacy$/);
  await expect(
    topbar.getByRole("heading", { name: "Projects", exact: true }),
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

test("centers Board and List icons in each workspace view", async ({
  baseURL,
  page,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
  const views = [
    ["/quests", "Task view"],
    ["/quests?view=quests", "Quest view"],
    ["/quests?view=projects", "Project view"],
  ];
  for (const [path, group] of views) {
    await page.goto(path);
    const controls = page.getByRole("group", { name: group, exact: true });
    for (const label of ["Board", "List"]) {
      const button = controls.getByRole("button", { name: label, exact: true });
      await expect(button).toBeVisible();
      const target = (await button.boundingBox())!;
      const icon = (await button.locator("svg").boundingBox())!;
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
      expect(
        Math.abs(target.x + target.width / 2 - icon.x - icon.width / 2),
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(target.y + target.height / 2 - icon.y - icon.height / 2),
      ).toBeLessThanOrEqual(1);
    }
  }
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
