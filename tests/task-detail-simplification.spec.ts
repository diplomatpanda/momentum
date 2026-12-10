import { AxeBuilder } from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; name: string; version: number; state: string };
type Task = { id: string; title: string; version: number };
type LibraryItem = {
  id: string;
  title: string;
  version: number;
  status: "active" | "archived";
};

test.beforeEach(({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "Task detail browser coverage requires a disposable workspace.",
  );
});

async function createProject(request: APIRequestContext): Promise<Project> {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Task detail ${crypto.randomUUID().slice(0, 8)}`,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).project as Project;
}

async function createTask(
  request: APIRequestContext,
  projectId: string,
  title: string,
  notes?: string,
): Promise<Task> {
  const response = await request.post("/api/tasks", {
    data: {
      requestId: crypto.randomUUID(),
      projectId,
      title,
      ...(notes ? { notes } : {}),
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).task as Task;
}

async function createLibraryItem(
  request: APIRequestContext,
): Promise<LibraryItem> {
  const response = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: `Task detail source ${crypto.randomUUID()}`,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).item as LibraryItem;
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const current = await request.get(`/api/projects/${project.id}`);
  if (!current.ok()) return;
  const { project: latest } = (await current.json()) as { project: Project };
  if (latest.state !== "archived") {
    const response = await request.patch(`/api/projects/${project.id}`, {
      data: { version: latest.version, state: "archived" },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
  }
}

async function archiveLibraryItem(
  request: APIRequestContext,
  item: LibraryItem,
) {
  const current = await request.get(`/api/library/${item.id}`);
  if (!current.ok()) return;
  const { item: latest } = (await current.json()) as { item: LibraryItem };
  if (latest.status !== "archived") {
    const response = await request.patch(`/api/library/${item.id}`, {
      data: { version: latest.version, status: "archived" },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
  }
}

async function expectNoOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
}

test("keeps task detail focused, grouped, and keyboard accessible", async ({
  page,
  request,
}) => {
  const project = await createProject(request);
  const blocker = await createTask(
    request,
    project.id,
    `Blocking task ${crypto.randomUUID().slice(0, 8)}`,
  );
  const title = `Focused task ${crypto.randomUUID().slice(0, 8)}`;
  const task = await createTask(
    request,
    project.id,
    title,
    "A useful task note.",
  );
  const item = await createLibraryItem(request);

  try {
    const prerequisite = await request.post(
      `/api/tasks/${task.id}/prerequisites`,
      {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteTaskId: blocker.id,
        },
      },
    );
    expect(prerequisite.status(), await prerequisite.text()).toBe(201);
    const linked = await request.post("/api/workspace-links", {
      data: { itemId: item.id, destinationId: task.id, kind: "quest" },
    });
    expect(linked.ok(), await linked.text()).toBeTruthy();

    for (const viewport of [
      { width: 320, height: 700 },
      { width: 393, height: 844 },
      { width: 1366, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`/tasks/${task.id}`);
      const detail = page.locator(".task-detail");
      const header = detail.locator("header");

      await expect(
        detail.getByRole("heading", { level: 1, name: title }),
      ).toBeVisible();
      await expect(detail.locator(".eyebrow")).toHaveCount(0);
      await expect(
        header.getByRole("button", { name: "Edit task" }),
      ).toBeVisible();
      await expect(
        header.getByRole("link", { name: "View blocker" }),
      ).toBeVisible();
      await expect(
        header.getByRole("button", { name: "Mark done" }),
      ).toHaveCount(0);
      await expect(
        header.getByRole("button", { name: "Add this week", exact: true }),
      ).toBeVisible();

      await expect(
        detail.getByRole("heading", { name: "Notes" }),
      ).toBeVisible();
      await expect(
        detail.getByText("A useful task note.", { exact: true }),
      ).toBeVisible();
      await expect(
        detail.getByRole("link", { name: blocker.title, exact: true }),
      ).toBeVisible();

      const details = detail.locator("details").filter({ hasText: "Details" });
      await expect(details).toHaveCount(1);
      expect(await details.getAttribute("open")).toBeNull();
      await details.locator("summary").focus();
      await expect(details.locator("summary")).toBeFocused();
      await details.locator("summary").press("Enter");
      await expect(
        details.getByRole("heading", { name: "Prerequisites" }),
      ).toBeVisible();

      await expect(
        detail.getByText("Dependency summary", { exact: true }),
      ).toHaveCount(0);
      await expect(
        detail.getByText("What this unblocks", { exact: true }),
      ).toHaveCount(0);
      await expect(
        detail.getByText("Offline copy", { exact: true }),
      ).toHaveCount(0);
      await expect(
        detail.getByText("Pin for offline", { exact: true }),
      ).toHaveCount(0);
      await expect(
        detail.getByText("No Library items linked yet.", { exact: true }),
      ).toHaveCount(0);
      await expect(
        detail.getByText("No runs yet.", { exact: true }),
      ).toHaveCount(0);
      await expect(
        detail.getByRole("link", { name: item.title, exact: true }),
      ).toBeVisible();
      await expect(
        detail.getByRole("button", {
          name: "Assign to Generalist",
          exact: true,
        }),
      ).toBeVisible();

      await expectNoOverflow(page);
      const scan = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(scan.violations.map(({ id }) => id)).toEqual([]);
    }
  } finally {
    await archiveProject(request, project);
    await archiveLibraryItem(request, item);
  }
});

test("keeps editing, completion, and restore in the action group", async ({
  page,
  request,
}) => {
  const project = await createProject(request);
  const task = await createTask(request, project.id, "A plain task");
  const taskPath = `/tasks/${task.id}`;
  const actionGroup = page.getByRole("group", { name: "Task actions" });
  const editedTitle = "An edited plain task";

  try {
    await page.goto(taskPath);
    const editButton = actionGroup.getByRole("button", { name: "Edit task" });
    await editButton.click();
    const dialog = page.getByRole("dialog", { name: "Edit task" });
    await dialog.getByRole("textbox", { name: "Title" }).fill(editedTitle);
    await dialog.getByRole("button", { name: "Save task" }).click();
    await expect(dialog).toBeHidden();
    await expect(editButton).toBeFocused();
    await expect(
      page.getByRole("heading", { name: editedTitle }),
    ).toBeVisible();
    await expect(page.getByText("No Library items linked yet.")).toHaveCount(0);
    await expect(page.getByText("No runs yet.")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Link saved item" }),
    ).toBeVisible();

    const markDone = actionGroup.getByRole("button", { name: "Mark done" });
    const completion = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api${taskPath}`) &&
        response.request().method() === "PATCH",
    );
    await markDone.click();
    const completed = await completion;
    expect(completed.ok(), await completed.text()).toBeTruthy();
    const { task: saved } = (await completed.json()) as { task: Task };
    await expect(markDone).toHaveCount(0);

    const archived = await request.patch(`/api${taskPath}`, {
      data: { action: "archive", version: saved.version },
    });
    expect(archived.ok(), await archived.text()).toBeTruthy();
    await page.reload();
    await expect(
      page.getByText("Archived task", { exact: true }),
    ).toBeVisible();
    await expect(editButton).toHaveCount(0);
    await expect(
      actionGroup.getByRole("button", { name: "Add this week" }),
    ).toHaveCount(0);
    await actionGroup.getByRole("button", { name: "Restore task" }).click();
    await expect(page.getByText("Archived task", { exact: true })).toHaveCount(
      0,
    );
    await expect(editButton).toBeVisible();
  } finally {
    await archiveProject(request, project);
  }
});

test("opens run history when a draft needs review", async ({
  page,
  request,
}) => {
  const project = await createProject(request);
  const task = await createTask(request, project.id, "Task with run history");
  const runId = crypto.randomUUID();
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const history = page.locator("details").filter({ hasText: "Run history" });
  const runLink = history.getByRole("link", { name: /Task with run history/ });
  try {
    const [agent] =
      await sql`SELECT id,role,instructions,specialties FROM agents WHERE template_id='scout'`;
    const scope = {
      goal: "Fixture draft",
      questTitle: task.title,
      questNotes: "",
      items: [],
      capabilityIds: ["write_draft"],
      companion: {
        name: "Fixture Scout",
        role: agent.role,
        instructions: agent.instructions,
        specialties: agent.specialties,
      },
    };
    await sql`INSERT INTO agent_runs(
      id,quest_id,agent_id,request_id,scenario,scope,status,adapter_id,review_state,finished_at
    ) VALUES(
      ${runId},${task.id},${agent.id},${crypto.randomUUID()},'draft',
      ${sql.json(scope)},'completed','mock','accepted',now()
    )`;
    await page.goto(`/tasks/${task.id}`);
    await expect(history).toBeVisible();
    await expect(runLink).toBeHidden();
    await history.locator("summary").click();
    await expect(runLink).toHaveAttribute("href", `/runs/${runId}`);

    await sql`UPDATE agent_runs SET review_state='pending' WHERE id=${runId}`;
    await page.reload();
    await expect(runLink).toBeVisible();
  } finally {
    await sql`DELETE FROM agent_runs WHERE id=${runId}`;
    await sql.end();
    await archiveProject(request, project);
  }
});
