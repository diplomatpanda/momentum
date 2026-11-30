import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable workspace.",
  );
});

test("replays an existing linked Quest after its project is archived", async ({
  request,
}) => {
  const createdProject = await request.post("/api/projects", {
    data: { requestId: randomUUID(), name: `Quest replay ${randomUUID()}` },
  });
  expect(createdProject.status()).toBe(201);
  const { project } = await createdProject.json();
  const data = {
    requestId: randomUUID(),
    title: "Prepare the linked capture",
    projectId: project.id,
  };
  const created = await request.post("/api/quest-groups", { data });
  expect(created.status()).toBe(201);
  const { quest } = await created.json();
  const archived = await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
  expect(archived.ok()).toBe(true);

  const replay = await request.post("/api/quest-groups", { data });
  expect(replay.status()).toBe(200);
  expect((await replay.json()).quest.id).toBe(quest.id);
  const newCapture = await request.post("/api/quest-groups", {
    data: { ...data, requestId: randomUUID() },
  });
  expect(newCapture.status()).toBe(409);
});

test("groups tasks across projects and derives quest progress", async ({
  page,
  request,
}) => {
  const suffix = randomUUID().slice(0, 8);
  const projectIds = await Promise.all(
    ["Planning", "Painting"].map(async (name) => {
      const response = await request.post("/api/projects", {
        data: { requestId: randomUUID(), name: `${name} ${suffix}` },
      });
      expect(response.status()).toBe(201);
      return (await response.json()).project.id as string;
    }),
  );
  try {
    const title = `Prepare samples ${suffix}`;
    const taskInput = {
      requestId: randomUUID(),
      title,
      projectId: projectIds[1],
    };
    const taskResponse = await request.post("/api/tasks", { data: taskInput });
    expect(taskResponse.status()).toBe(201);
    const { task } = await taskResponse.json();

    const replay = await request.post("/api/tasks", { data: taskInput });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).task.id).toBe(task.id);
    expect(
      (
        await request.post("/api/tasks", {
          data: { ...taskInput, title: "Changed" },
        })
      ).status(),
    ).toBe(409);

    const questTitle = `Make a color chart ${suffix}`;
    await page.goto(`/quests/projects/${projectIds[0]}`);
    await page.getByRole("button", { name: "New quest" }).click();
    const form = page.getByRole("dialog", { name: "New quest" });
    await form.getByLabel("Title").fill(questTitle);
    await expect(form.getByLabel("Project")).toHaveValue(projectIds[0]);
    await form.getByRole("button", { name: "Create quest" }).click();
    await expect(page.getByRole("heading", { name: questTitle })).toBeVisible();
    await expect(page.getByText("0 of 0 tasks done")).toBeVisible();
    await page.getByPlaceholder("Search by title or project").fill(title);
    await page.getByRole("checkbox", { name: new RegExp(title) }).check();
    await page.getByRole("button", { name: "Add selected tasks" }).click();
    await expect(page.getByText("0 of 1 tasks done")).toBeVisible();
    await expect(page.getByRole("link", { name: title })).toHaveAttribute(
      "href",
      new RegExp(`^/tasks/${task.id}(?:\\?|$)`),
    );
    const questPath = new URL(page.url()).pathname;
    await page.goto("/tasks");
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    const questBranch = page
      .locator(".task-tree-group")
      .filter({ hasText: questTitle });
    const taskToggle = questBranch.getByRole("button", {
      name: title,
      exact: true,
    });
    await expect(taskToggle).toBeVisible();
    await taskToggle.press("Enter");
    await expect(
      questBranch.getByRole("link", { name: "Open task" }),
    ).toHaveAttribute("href", new RegExp(`^/tasks/${task.id}(?:\\?|$)`));
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth === window.innerWidth,
      ),
    ).toBe(true);
    await questBranch.getByRole("link", { name: "Open quest" }).click();
    await expect(page).toHaveURL(new RegExp(questPath + "$"));

    const original = await request.get(`/quests/${task.id}`, {
      maxRedirects: 0,
    });
    expect(original.status()).toBe(308);
    expect(original.headers().location).toBe(`/tasks/${task.id}`);
    const current = (await (await request.get(`/api/tasks/${task.id}`)).json())
      .task;
    expect(current.projectId).toBe(projectIds[1]);
    const completion = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/tasks/${task.id}` &&
        response.request().method() === "PATCH",
    );
    await page.getByRole("button", { name: `Mark ${title} done` }).click();
    const done = await completion;
    expect(done.ok()).toBe(true);
    await expect(page.getByText("1 of 1 tasks done")).toBeVisible();
    await expect(
      page
        .locator(".workspace-project-meta")
        .getByText("Done", { exact: true }),
    ).toBeVisible();
    const completed = (
      await (await request.get(`/api/tasks/${task.id}`)).json()
    ).task;
    const reopened = await request.patch(`/api/tasks/${task.id}`, {
      data: { version: completed.version, status: "ready" },
    });
    expect(reopened.ok()).toBe(true);
    await page.reload();
    await expect(page.getByText("0 of 1 tasks done")).toBeVisible();
    await page
      .locator("summary")
      .filter({ hasText: `Actions for ${title}` })
      .click();
    await page.getByRole("button", { name: `Remove ${title}` }).click();
    await expect(page.getByText("0 of 0 tasks done")).toBeVisible();

    const search = await request.get(`/api/search?q=${suffix}`);
    expect(search.ok()).toBe(true);
    const matches = await search.json();
    expect(matches.tasks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: task.id, title })]),
    );
    expect(matches.quests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: questPath.split("/").at(-1),
          title: questTitle,
        }),
      ]),
    );
  } finally {
    for (const id of projectIds) {
      const { project } = await (
        await request.get(`/api/projects/${id}`)
      ).json();
      const archived = await request.patch(`/api/projects/${id}`, {
        data: { version: project.version, state: "archived" },
      });
      expect(archived.ok()).toBe(true);
    }
  }
});

test("replays a committed Scratch capture before making one linked task", async ({
  page,
  request,
}) => {
  const title = `Recovered task ${randomUUID()}`;
  let taskId: string | undefined;
  let itemId: string | undefined;
  let attempts = 0;
  await page.route("**/api/library", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    attempts += 1;
    if (attempts === 1 && response.status() === 201) {
      itemId = (await response.json()).item.id;
      await route.abort("connectionreset");
    } else {
      await route.fulfill({ response });
    }
  });
  try {
    await page.goto("/?capture=1");
    const capture = page.getByRole("dialog", { name: "Quick capture" });
    await capture.getByLabel("Text or URL").fill(title);
    await capture.getByRole("button", { name: /^Save to Scratch/ }).click();
    await expect(
      page.getByText("Queued on this device.", { exact: false }),
    ).toBeVisible();
    expect(itemId).toBeDefined();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.getByRole("link", { name: "Open Scratch", exact: true }).click();
    const row = page.locator(`#scratch-${itemId}`);
    await row.getByRole("button", { name: "Task", exact: true }).click();
    const receipt = page.getByRole("link", { name: "Open task" });
    await expect(receipt).toHaveAttribute("href", /\/tasks\/[0-9a-f-]+$/);
    taskId = (await receipt.getAttribute("href"))!.split("/").at(-1);
    const lookup = await request.get(
      `/api/search?type=task&q=${encodeURIComponent(title)}`,
    );
    expect((await lookup.json()).tasks).toEqual([
      expect.objectContaining({ id: taskId, title }),
    ]);
  } finally {
    if (taskId) {
      const { task } = await (await request.get(`/api/tasks/${taskId}`)).json();
      await request.patch(`/api/tasks/${taskId}`, {
        data: { version: task.version, status: "done" },
      });
    }
    if (itemId) {
      const { item } = await (
        await request.get(`/api/library/${itemId}`)
      ).json();
      await request.patch(`/api/library/${itemId}`, {
        data: { version: item.version, status: "archived" },
      });
    }
  }
});
