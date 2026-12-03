import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
});

async function create(request: APIRequestContext, url: string, data: object) {
  const response = await request.post(url, {
    data: { requestId: crypto.randomUUID(), ...data },
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

test("filters project paths as you type and restores the scope from a task", async ({
  page,
  request,
}) => {
  const tag = crypto.randomUUID().slice(0, 8);
  const { area } = await create(request, "/api/areas", { name: "Area " + tag });
  const { project: parent } = await create(request, "/api/projects", {
    name: "Parent " + tag,
    areaId: area.id,
  });
  const { project: first } = await create(request, "/api/projects", {
    name: `${tag} Build shelves`,
    parentProjectId: parent.id,
  });
  const { project: second } = await create(request, "/api/projects", {
    name: `${tag} Build drawers`,
    parentProjectId: parent.id,
  });
  const taskTitle = "Measure shelves " + tag;
  const { task } = await create(request, "/api/tasks", {
    title: taskTitle,
    projectId: first.id,
  });
  await create(request, "/api/tasks", {
    title: "Find drawer rails " + tag,
    projectId: second.id,
  });
  await create(request, "/api/tasks", { title: "Loose work " + tag });

  await page.goto("/tasks");
  const tree = page.getByRole("region", { name: "Tasks hierarchy" });
  const filter = page.getByRole("combobox", { name: "Project filter" });
  const suggestions = page.getByRole("listbox", { name: "Project matches" });
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await filter.fill(tag.toUpperCase() + " BUILD");
  await expect(
    suggestions.getByRole("option", { name: /Build shelves/ }),
  ).toBeVisible();
  await expect(
    suggestions.getByRole("option", { name: /Build drawers/ }),
  ).toBeVisible();
  await expect(
    tree.getByRole("link", { name: parent.name, exact: true }),
  ).toBeVisible();
  await expect(
    tree.getByRole("link", { name: first.name, exact: true }),
  ).toBeVisible();
  await expect(
    tree.getByRole("link", { name: second.name, exact: true }),
  ).toBeVisible();

  await filter.fill(tag + " Build she");
  await expect(
    tree.getByRole("link", { name: second.name, exact: true }),
  ).toHaveCount(0);
  await filter.press("ArrowDown");
  await expect(
    suggestions.getByRole("option", { name: /Build shelves/ }),
  ).toHaveAttribute("aria-selected", "true");
  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .include(".task-project-picker")
    .analyze();
  expect(scan.violations.map(({ id }) => id)).toEqual([]);
  await filter.press("Enter");
  await expect(filter).toHaveValue(
    `${area.name} / ${parent.name} / ${first.name}`,
  );
  await expect(suggestions).toBeHidden();

  await tree
    .getByRole("button", { name: `Collapse ${first.name}`, exact: true })
    .click();
  await expect(tree.locator(`[data-task-row="${task.id}"]`)).toHaveCount(0);
  await tree
    .getByRole("button", { name: `Expand ${first.name}`, exact: true })
    .click();
  await expect(tree.locator(`[data-task-row="${task.id}"]`)).toBeVisible();
  await page.getByRole("searchbox", { name: "Search tasks" }).fill(taskTitle);
  await tree.locator(`[data-task-row="${task.id}"]`).click();
  await tree.getByRole("link", { name: "Open task", exact: true }).click();
  await page.getByRole("link", { name: "Back to task search" }).click();
  await expect(filter).toHaveValue(
    `${area.name} / ${parent.name} / ${first.name}`,
  );
  const restored = new URL(page.url());
  expect(restored.searchParams.get("project")).toBe(first.id);
  expect(restored.searchParams.get("taskQuery")).toBe(taskTitle);

  await page.getByRole("searchbox", { name: "Search tasks" }).fill("");
  await filter.fill("missing project " + tag);
  await expect(
    tree.getByRole("heading", { name: "No matching projects" }),
  ).toBeVisible();
  await suggestions
    .getByRole("option", { name: "No project", exact: true })
    .click();
  await expect(
    tree.getByRole("button", { name: "Loose work " + tag, exact: true }),
  ).toBeVisible();
  await filter.click();
  await suggestions
    .getByRole("option", { name: "All projects", exact: true })
    .click();
  await expect(filter).toHaveValue("");
});

test("scoped creation keeps the selected parent and fits phone and desktop layouts", async ({
  page,
  request,
}, testInfo) => {
  const tag = crypto.randomUUID().slice(0, 8);
  const areaName = "Create area " + tag;
  const { area } = await create(request, "/api/areas", { name: areaName });
  if (testInfo.project.name === "phone")
    await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/tasks");
  const tree = page.getByRole("region", { name: "Tasks hierarchy" });
  await page.getByRole("button", { name: "Hide empty parents" }).click();

  async function createInRow(
    action: string,
    kind: "project" | "quest" | "task",
    title: string,
  ) {
    const button = tree.getByRole("button", { name: action, exact: true });
    await expect(button).toBeVisible();
    const bounds = (await button.boundingBox())!;
    expect(bounds.width).toBeGreaterThanOrEqual(44);
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );

    await button.click();
    const dialog = page.getByRole("dialog", {
      name: `New ${kind}`,
      exact: true,
    });
    await expect(dialog.getByRole("combobox", { name: /parent/i })).toHaveCount(
      0,
    );
    await dialog
      .getByRole("textbox", {
        name:
          kind === "project"
            ? "Name"
            : kind === "quest"
              ? "Quest title"
              : "Task title",
        exact: true,
      })
      .fill(title);
    const endpoint = kind === "quest" ? "/api/quest-groups" : `/api/${kind}s`;
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === endpoint &&
        response.request().method() === "POST",
    );
    await dialog
      .getByRole("button", { name: `Create ${kind}`, exact: true })
      .click();
    const response = await saved;
    expect(response.status(), await response.text()).toBe(201);
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
    return (await response.json())[kind];
  }

  const projectName = "Created project " + tag;
  const project = await createInRow(
    `Add project to ${areaName}`,
    "project",
    projectName,
  );
  expect(project.directAreaId).toBe(area.id);
  await tree
    .getByRole("button", { name: `Expand ${projectName}`, exact: true })
    .click();
  const subproject = await createInRow(
    `Add subproject to ${projectName}`,
    "project",
    "Created child " + tag,
  );
  expect(subproject.parentProjectId).toBe(project.id);
  const questTitle = "Created quest " + tag;
  const quest = await createInRow(
    `Add quest to ${projectName}`,
    "quest",
    questTitle,
  );
  const savedQuest = await request.get(`/api/quest-groups/${quest.id}`);
  expect(savedQuest.ok()).toBe(true);
  expect((await savedQuest.json()).quest.projectId).toBe(project.id);
  const direct = await createInRow(
    `Add task to ${projectName}`,
    "task",
    "Created direct task " + tag,
  );
  expect(direct).toMatchObject({ projectId: project.id, questGroupId: null });
  const nested = await createInRow(
    `Add task to ${questTitle}`,
    "task",
    "Created nested task " + tag,
  );
  expect(nested).toMatchObject({
    projectId: project.id,
    questGroupId: quest.id,
  });
  await expect(tree.locator(`[data-task-row="${nested.id}"]`)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
});

test("task hierarchy wraps titles and keeps a capped sticky ancestor stack", async ({
  page,
  request,
}, testInfo) => {
  const tag = crypto.randomUUID().slice(0, 8);
  const { area } = await create(request, "/api/areas", {
    name: "Layout " + tag,
  });
  const { project: root } = await create(request, "/api/projects", {
    name: "Root " + tag,
    areaId: area.id,
  });
  const { project: child } = await create(request, "/api/projects", {
    name: "Child " + tag,
    parentProjectId: root.id,
  });
  const { project: grandchild } = await create(request, "/api/projects", {
    name: "Grandchild with a long project name that wraps on a phone " + tag,
    parentProjectId: child.id,
  });
  for (let index = 0; index < 18; index += 1) {
    await create(request, "/api/tasks", {
      title:
        "Task with a title that should remain accessible when truncated " +
        tag +
        " " +
        index,
      projectId: grandchild.id,
    });
  }

  if (testInfo.project.name === "phone")
    await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/tasks");
  const tree = page.getByRole("region", { name: "Tasks hierarchy" });
  const expandAll = page.getByRole("button", {
    name: "Expand all",
    exact: true,
  });
  await expandAll.click();
  await expect(
    page.getByRole("button", { name: "Collapse all", exact: true }),
  ).toBeVisible();
  const childRow = tree.locator(`[data-tree-branch-key="project:${child.id}"]`);
  await childRow.evaluate((row) => {
    row.style.minHeight = "72px";
  });
  const grandchildRow = tree.locator(
    `[data-tree-branch-key="project:${grandchild.id}"]`,
  );
  await expect(tree.locator(".task-tree-count")).toHaveCount(0);
  await expect(
    grandchildRow.getByText("18 tasks", { exact: true }),
  ).toHaveCount(0);
  const grandchildTop = await grandchildRow.evaluate(
    (row) => row.getBoundingClientRect().top + window.scrollY,
  );
  const headerHeight = await page
    .locator(".topbar")
    .evaluate((header) => header.getBoundingClientRect().height);
  const earlyScroll = Math.max(0, grandchildTop - headerHeight - 24);
  await page.evaluate((top) => window.scrollTo(0, top), earlyScroll);
  await expect(grandchildRow).toHaveAttribute("data-sticky-rank", /[12]/);
  expect(
    grandchildTop - (await page.evaluate(() => window.scrollY)),
  ).toBeGreaterThan(headerHeight + 1);

  await page.evaluate(
    (top) => window.scrollTo(0, Math.max(0, top - 20)),
    grandchildTop,
  );

  const layout = await tree.locator(".task-tree-list").evaluate((list) => {
    const listBox = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll<HTMLElement>(".task-tree-row")].map(
      (row) => {
        const style = getComputedStyle(row);
        const title = row.querySelector<HTMLElement>(".task-tree-card-title")!;
        const titleStyle = getComputedStyle(title);
        return {
          branchKey: row.getAttribute("data-tree-branch-key"),
          right: row.getBoundingClientRect().right,
          flexWrap: style.flexWrap,
          titleClamp: titleStyle.webkitLineClamp,
          titleLines:
            title.getBoundingClientRect().height /
            parseFloat(titleStyle.lineHeight),
        };
      },
    );
    return {
      listLeft: listBox.left,
      listRight: listBox.right,
      rows,
    };
  });

  const expectedListLeft =
    (page.viewportSize()?.width ?? 1366) <= 1099 ? 0 : 222;
  expect(layout.listLeft).toBeCloseTo(expectedListLeft, 0);
  expect(layout.listRight).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  expect(layout.rows.length).toBeGreaterThan(0);
  for (const row of layout.rows) {
    expect(row.right).toBeCloseTo(layout.listRight, 0);
    expect(row.flexWrap).toBe("nowrap");
    expect(row.titleClamp).toBe("2");
    expect(row.titleLines).toBeLessThanOrEqual(2.01);
  }
  if (testInfo.project.name === "phone") {
    const projectRow = layout.rows.find(
      (row) => row.branchKey === `project:${grandchild.id}`,
    );
    expect(projectRow?.titleLines).toBeCloseTo(2, 1);
    expect(
      layout.rows.some((row) => !row.branchKey && row.titleLines > 1.9),
    ).toBe(true);
  }
  const shortStack = (page.viewportSize()?.width ?? 1366) <= 390;
  const activeRows = tree.locator(".task-tree-branch-row[data-sticky-rank]");
  await expect(activeRows).toHaveCount(shortStack ? 2 : 3);
  await expect(activeRows.first()).toHaveCSS("position", "sticky");
  await expect(
    tree.locator(`[data-tree-branch-key="project:${grandchild.id}"]`),
  ).toHaveAttribute("data-sticky-rank", shortStack ? "1" : "2");
  await expect(
    tree.locator(
      `[data-tree-branch-key="project:${root.id}"] .task-tree-branch-toggle svg`,
    ),
  ).toHaveCount(1);
  await expect(
    tree.locator(
      `[data-tree-branch-key="project:${child.id}"] .task-tree-branch-toggle svg`,
    ),
  ).toHaveCount(1);
  await expect(
    tree.locator(
      `[data-tree-branch-key="project:${grandchild.id}"] .task-tree-branch-toggle svg`,
    ),
  ).toHaveCount(1);
  const stickyRects = await activeRows.evaluateAll((rows) =>
    rows
      .map((row) => {
        const rect = row.getBoundingClientRect();
        return {
          rank: Number(row.getAttribute("data-sticky-rank")),
          top: rect.top,
          bottom: rect.bottom,
        };
      })
      .sort((left, right) => left.rank - right.rank),
  );
  for (let index = 1; index < stickyRects.length; index += 1) {
    expect(stickyRects[index].top).toBeGreaterThanOrEqual(
      stickyRects[index - 1].bottom - 1,
    );
  }
  expect(
    await activeRows.evaluateAll((rows) =>
      rows
        .map((row) => ({
          rank: Number(row.getAttribute("data-sticky-rank")),
          key: row.getAttribute("data-tree-branch-key"),
        }))
        .sort((left, right) => left.rank - right.rank),
    ),
  ).toEqual(
    shortStack
      ? [
          { rank: 0, key: `project:${child.id}` },
          { rank: 1, key: `project:${grandchild.id}` },
        ]
      : [
          { rank: 0, key: `project:${root.id}` },
          { rank: 1, key: `project:${child.id}` },
          { rank: 2, key: `project:${grandchild.id}` },
        ],
  );
  const grandchildToggle = grandchildRow.getByRole("button", {
    name: `Collapse ${grandchild.name}`,
  });
  await grandchildToggle.press("ArrowLeft");
  await expect(grandchildRow).not.toHaveAttribute("data-sticky-rank", /./);
  const expandGrandchild = grandchildRow.getByRole("button", {
    name: `Expand ${grandchild.name}`,
  });
  await expect(expandGrandchild).toBeFocused();
  await expandGrandchild.press("ArrowRight");
  await expect(grandchildToggle).toHaveAttribute("aria-expanded", "true");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(activeRows).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
});
