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
  const form = page.getByRole("dialog", { name: "New task", exact: true });
  const titleField = form.getByRole("textbox", { name: "Task title" });
  const newTask = page.getByRole("button", { name: "New task", exact: true });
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
    await expect(titleField).toBeFocused();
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
  const areaToggle = tree.getByRole("button", {
    name: `${areaName} 2 tasks`,
    exact: true,
  });
  await areaToggle.press("Enter");
  await expect(areaToggle).toHaveAttribute("aria-expanded", "false");
  await expect(projectAdd).toBeHidden();
  await areaToggle.press("Enter");
  await expect(questAdd).toBeVisible();
  await page.reload();
  await tree
    .getByRole("button", { name: `${projectName} 2 tasks`, exact: true })
    .click();
  await tree
    .getByRole("button", { name: `${questTitle} 1 task`, exact: true })
    .click();
  await expect(
    tree.getByRole("button", { name: `Nested ${suffix}`, exact: true }),
  ).toBeVisible();
});
