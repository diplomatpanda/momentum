import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("creates standalone, project, and quest tasks from the Tasks hierarchy", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
  const suffix = crypto.randomUUID().slice(0, 8);
  const areaName = `Task area ${suffix}`;
  const projectName = `Task project ${suffix}`;
  const questTitle = `Task quest ${suffix}`;
  const create = async (url: string, data: object) => {
    const response = await request.post(url, {
      data: { requestId: crypto.randomUUID(), ...data },
    });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const { area } = await create("/api/areas", { name: areaName });
  const { project } = await create("/api/projects", {
    name: projectName,
    areaId: area.id,
  });
  const { quest } = await create("/api/quest-groups", {
    title: questTitle,
    projectId: project.id,
  });

  await page.goto("/tasks");
  const tree = page.getByRole("region", { name: "Tasks hierarchy" });
  await page.getByRole("button", { name: "Hide empty parents" }).click();
  const newTask = page.getByRole("button", {
    name: "Create item",
    exact: true,
  });
  const projectAdd = tree.getByRole("button", {
    name: `Add task to ${projectName}`,
  });
  const questAdd = tree.getByRole("button", {
    name: `Add task to ${questTitle}`,
  });

  for (const { button, title, projectId, questGroupId, scope } of [
    {
      button: newTask,
      title: `Standalone ${suffix}`,
      projectId: null,
      questGroupId: null,
      scope: "",
    },
    {
      button: projectAdd,
      title: `Direct ${suffix}`,
      projectId: project.id,
      questGroupId: null,
      scope: projectName,
    },
    {
      button: questAdd,
      title: `Nested ${suffix}`,
      projectId: project.id,
      questGroupId: quest.id,
      scope: questTitle,
    },
  ]) {
    await button.click();
    const form = page.getByRole("dialog", {
      name: scope ? "New task" : "Create item",
      exact: true,
    });
    const titleField = form.getByRole("textbox", { name: "Task title" });
    await expect(
      scope ? titleField : form.getByRole("combobox", { name: "Type" }),
    ).toBeFocused();
    if (scope) await expect(form).toContainText(`Add to ${scope}`);
    await titleField.fill(title);
    await form.getByLabel("Notes (optional)").fill("Details to keep.");
    const response = page.waitForResponse(
      (reply) =>
        new URL(reply.url()).pathname === "/api/tasks" &&
        reply.request().method() === "POST",
    );
    await form
      .getByRole("button", { name: "Create task", exact: true })
      .click();
    const saved = await response;
    expect(saved.status()).toBe(201);
    const { task } = await saved.json();
    expect(task).toMatchObject({
      title,
      projectId,
      questGroupId,
      notes: "Details to keep.",
    });
    await expect(form).toBeHidden();
    await expect(button).toBeFocused();
    const row = tree.getByRole("button", { name: title, exact: true });
    await expect(row).toBeVisible();
    if (questGroupId) {
      await expect(
        tree
          .locator(".task-tree-group")
          .getByRole("button", { name: title, exact: true }),
      ).toBeVisible();
      const replay = await request.post("/api/tasks", {
        data: saved.request().postDataJSON(),
      });
      expect(replay.status()).toBe(200);
      expect((await replay.json()).task.id).toBe(task.id);
    }
  }
  const areaToggle = tree
    .getByRole("button", { name: `Collapse ${areaName}`, exact: true })
    .or(tree.getByRole("button", { name: `Expand ${areaName}`, exact: true }));
  await areaToggle.press("Enter");
  await expect(areaToggle).toHaveAttribute("aria-expanded", "false");
  await expect(projectAdd).toBeHidden();
  await areaToggle.press("Enter");
  await expect(questAdd).toBeVisible();
  await page.reload();
  await expect(
    tree.getByRole("button", { name: `Nested ${suffix}`, exact: true }),
  ).toBeVisible();
});

test("creates each item type from the rail and hides only branches without task descendants", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "Use a disposable workspace.",
  );
  const suffix = crypto.randomUUID().slice(0, 8);
  const areaName = `Rail area ${suffix}`;
  const projectName = `Rail project ${suffix}`;
  const childName = `Rail child ${suffix}`;
  const questTitle = `Rail quest ${suffix}`;
  const taskTitle = `Rail task ${suffix}`;
  await page.goto("/tasks");
  const rail = page.getByRole("group", { name: "Task actions", exact: true });
  const add = rail.getByRole("button", { name: "Create item" });
  const hide = rail.getByRole("button", { name: "Hide empty parents" });
  const tree = page.getByRole("region", { name: "Tasks hierarchy" });
  const dialog = page.getByRole("dialog", { name: "Create item", exact: true });
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "false");

  async function create(
    type: "area" | "project" | "quest" | "task",
    title: string,
    parent?: string,
  ) {
    await add.click();
    await dialog.getByRole("combobox", { name: "Type" }).selectOption(type);
    const fieldLabel =
      type === "area" || type === "project"
        ? "Name"
        : type === "quest"
          ? "Quest title"
          : "Task title";
    await dialog
      .getByRole("textbox", { name: fieldLabel, exact: true })
      .fill(title);
    const parentControl = dialog.getByRole("combobox", {
      name: /Find or select a parent/,
    });
    if (type === "area") await expect(parentControl).toHaveCount(0);
    if (parent) await parentControl.fill(parent);
    const endpoint = type === "quest" ? "/api/quest-groups" : `/api/${type}s`;
    const response = page.waitForResponse(
      (reply) =>
        new URL(reply.url()).pathname === endpoint &&
        reply.request().method() === "POST",
    );
    await dialog
      .getByRole("button", { name: `Create ${type}`, exact: true })
      .click();
    const saved = await response;
    expect(saved.status()).toBe(201);
    const body = await saved.json();
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();
    if (type !== "task") await page.reload();
    return body[type];
  }

  const area = await create("area", areaName);
  const project = await create("project", projectName, areaName);
  expect(project.directAreaId).toBe(area.id);
  const child = await create(
    "project",
    childName,
    `${areaName} / ${projectName}`,
  );
  expect(child.parentProjectId).toBe(project.id);
  const quest = await create(
    "quest",
    questTitle,
    `${areaName} / ${projectName} / ${childName}`,
  );
  await expect(
    tree.getByRole("button", { name: `Expand ${questTitle}`, exact: true }),
  ).toBeVisible();
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await expect(
    tree.getByRole("link", { name: areaName, exact: true }),
  ).toHaveCount(0);

  const task = await create(
    "task",
    taskTitle,
    `${areaName} / ${projectName} / ${childName} / ${questTitle}`,
  );
  expect(task).toMatchObject({ projectId: child.id, questGroupId: quest.id });
  const taskRow = tree.getByRole("button", { name: taskTitle, exact: true });
  await expect(taskRow).toBeVisible();
  await expect(
    tree.getByRole("link", { name: areaName, exact: true }),
  ).toBeVisible();
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  const search = page.getByRole("searchbox", { name: "Search tasks" });
  await search.fill(taskTitle);
  const searchedTask = tree.locator(`[data-task-row="${task.id}"]`);
  await expect(searchedTask).toBeVisible();
  await expect(
    searchedTask.getByText(taskTitle, { exact: true }),
  ).toBeVisible();
  await expect(searchedTask.locator(".task-tree-task-path")).toBeVisible();
  await search.fill("");

  const preserved = await request.get(`/api/tasks/${task.id}`);
  expect((await preserved.json()).task.questGroupId).toBe(quest.id);
  await rail.getByRole("button", { name: "Collapse all" }).click();
  await expect(taskRow).toBeHidden();
  await rail.getByRole("button", { name: "Expand all" }).click();
  await expect(taskRow).toBeVisible();
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "false");
});
