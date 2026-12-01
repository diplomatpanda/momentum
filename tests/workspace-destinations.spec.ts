import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("legacy tasks and quest groups keep distinct labels and destinations", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  test.skip(!isLocalTestTarget(baseURL), "Use the local workspace server.");
  const requestId = crypto.randomUUID();
  const projectResponse = await request.post("/api/projects", {
    data: { requestId, name: `Destination project ${requestId.slice(0, 8)}` },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const project = (await projectResponse.json()).project as {
    id: string;
    version: number;
    name: string;
  };
  const taskResponse = await request.post("/api/tasks", {
    data: {
      requestId: crypto.randomUUID(),
      projectId: project.id,
      title: `Legacy task ${requestId.slice(0, 8)}`,
    },
  });
  expect(taskResponse.ok()).toBeTruthy();
  const task = (await taskResponse.json()).task as {
    id: string;
    title: string;
  };
  const groupResponse = await request.post("/api/quest-groups", {
    data: {
      requestId: crypto.randomUUID(),
      projectId: project.id,
      title: `Current quest ${requestId.slice(0, 8)}`,
    },
  });
  expect(groupResponse.ok()).toBeTruthy();
  const group = (await groupResponse.json()).quest as { id: string };

  try {
    await page.goto(`/tasks/${task.id}`);
    await expect(page.getByRole("heading", { name: task.title })).toBeVisible();
    await expect(
      page.locator("main").getByRole("link", { name: "Tasks" }),
    ).toHaveAttribute("href", "/tasks");
    await expect(
      page.getByRole("navigation", { name: "Task hierarchy" }),
    ).toContainText(project.name);

    await page.goto(`/quests/${group.id}`);
    await expect(
      page.getByRole("heading", {
        name: `Current quest ${requestId.slice(0, 8)}`,
      }),
    ).toBeVisible();
    await expect(
      page.locator("main").getByRole("link", { name: "Tasks" }),
    ).toHaveAttribute("href", "/tasks");
    await expect(page.getByText(project.name, { exact: true })).toBeVisible();
  } finally {
    const latest = await request.get(`/api/projects/${project.id}`);
    if (latest.ok()) {
      const current = (await latest.json()).project as { version: number };
      await request.patch(`/api/projects/${project.id}`, {
        data: { version: current.version, state: "archived" },
      });
    }
  }
});
