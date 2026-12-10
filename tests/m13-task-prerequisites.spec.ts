import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; version: number; state: string };
type Task = { id: string; version: number };

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createTask(
  request: APIRequestContext,
  projectId: string | null,
  title: string,
) {
  const response = await request.post("/api/tasks", {
    data: { requestId: crypto.randomUUID(), projectId, title },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).task as Task;
}

async function archiveProject(request: APIRequestContext, project: Project) {
  if (project.state === "archived") return;
  await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
}

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Task prerequisite tests require a disposable local database.",
  );
});

test("links tasks across projects and keeps the dependent project as metadata", async ({
  page,
  request,
}) => {
  const dependentProject = await createProject(
    request,
    `Task dependency ${crypto.randomUUID()}`,
  );
  const prerequisiteProject = await createProject(
    request,
    `Task prerequisite ${crypto.randomUUID()}`,
  );
  const dependent = await createTask(
    request,
    dependentProject.id,
    "Dependent task",
  );
  const prerequisite = await createTask(
    request,
    prerequisiteProject.id,
    "Prerequisite task " + "reference".repeat(18),
  );
  try {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`/tasks/${dependent.id}`);
    await page
      .locator("summary")
      .filter({ hasText: /^Details$/ })
      .press("Enter");
    await expect(
      page.getByRole("combobox", { name: "Add prerequisite" }),
    ).toBeVisible();
    const documentFits = await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    );
    expect(documentFits).toBe(true);

    const response = await request.post(
      `/api/tasks/${dependent.id}/prerequisites`,
      {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteTaskId: prerequisite.id,
        },
      },
    );
    expect(response.status()).toBe(201);
    const { edge } = await response.json();
    expect(edge).toMatchObject({
      questId: dependent.id,
      prerequisiteQuestId: prerequisite.id,
    });

    const view = await request.get(`/api/tasks/${dependent.id}/prerequisites`);
    expect(view.ok()).toBeTruthy();
    expect((await view.json()).prerequisiteBlocked).toBe(true);
    const blocked = await request.patch(`/api/tasks/${dependent.id}`, {
      data: { version: dependent.version, status: "in_progress" },
    });
    expect(blocked.status()).toBe(409);
    const complete = await request.patch(`/api/tasks/${prerequisite.id}`, {
      data: { version: prerequisite.version, status: "done" },
    });
    expect(complete.ok()).toBe(true);
    const advance = await request.patch(`/api/tasks/${dependent.id}`, {
      data: { version: dependent.version, status: "in_progress" },
    });
    expect(advance.ok()).toBe(true);
    const moved = await request.patch(`/api/tasks/${dependent.id}`, {
      data: { version: (await advance.json()).task.version, projectId: null },
    });
    expect(moved.ok()).toBe(true);
    await archiveProject(request, prerequisiteProject);
    const removed = await request.delete(
      `/api/tasks/${dependent.id}/prerequisites`,
      {
        data: {
          edgeId: edge.id,
          version: edge.version,
          requestId: crypto.randomUUID(),
        },
      },
    );
    expect(removed.ok()).toBe(true);
    const finished = await request.patch(`/api/tasks/${dependent.id}`, {
      data: { version: (await moved.json()).task.version, status: "done" },
    });
    expect(finished.ok()).toBe(true);
  } finally {
    await archiveProject(request, dependentProject);
    await archiveProject(request, prerequisiteProject);
  }
});

test("rejects a cross-project dependency cycle", async ({ request }) => {
  const firstProject = await createProject(
    request,
    `Task cycle A ${crypto.randomUUID()}`,
  );
  const secondProject = await createProject(
    request,
    `Task cycle B ${crypto.randomUUID()}`,
  );
  const first = await createTask(request, firstProject.id, "Cycle A");
  const second = await createTask(request, secondProject.id, "Cycle B");
  try {
    const writes = await Promise.all([
      request.post(`/api/tasks/${first.id}/prerequisites`, {
        data: { requestId: crypto.randomUUID(), prerequisiteTaskId: second.id },
      }),
      request.post(`/api/tasks/${second.id}/prerequisites`, {
        data: { requestId: crypto.randomUUID(), prerequisiteTaskId: first.id },
      }),
    ]);
    expect(writes.map((response) => response.status()).sort()).toEqual([
      201, 409,
    ]);
  } finally {
    await archiveProject(request, firstProject);
    await archiveProject(request, secondProject);
  }
});
