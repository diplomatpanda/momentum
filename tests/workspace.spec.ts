import { isLocalTestTarget } from "./local-test-target";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

type Project = {
  id: string;
  name: string;
  state: string;
  version: number;
};

type Quest = {
  id: string;
  title: string;
  projectId: string | null;
  status: string;
  version: number;
  estimateMinutes?: number | null;
  blockedReason?: string | null;
};

async function createProject(
  request: APIRequestContext,
  name = `M2 project ${crypto.randomUUID()}`,
) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name,
      description: "Browser test project",
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createQuest(
  request: APIRequestContext,
  projectId: string | null,
  title = `M2 quest ${crypto.randomUUID()}`,
) {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title,
      projectId,
      notes: "A browser-created quest",
      estimateMinutes: 25,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).quest as Quest;
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const response = await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
  // A test may have already moved the project. The archive is still the only
  // cleanup operation and keeps the records recoverable for inspection.
  expect([200, 409]).toContain(response.status());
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

test.describe("M2 persisted workspace", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run workspace writes on a disposable local database.",
    );
  });

  test("creates a project and manual quests in board and list views", async ({
    request,
    page,
  }) => {
    await page.goto("/tasks");
    const projectName = `M2 UI project ${crypto.randomUUID()}`;
    await page
      .getByRole("button", { name: "Create item", exact: true })
      .click();
    const projectDialog = page.getByRole("dialog", { name: "Create item" });
    await projectDialog
      .getByRole("combobox", { name: "Type" })
      .selectOption("project");
    await projectDialog.getByLabel("Name").fill(projectName);
    await projectDialog
      .getByRole("button", { name: "Create project", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: projectName })
      .getByRole("link", { name: "Open project", exact: true })
      .click();
    await expect(page).toHaveURL(/\/quests\/projects\//);
    const projectId = new URL(page.url()).pathname.split("/").pop();
    const project = (
      await (await request.get(`/api/projects/${projectId}`)).json()
    ).project as Project;
    await page
      .getByRole("button", { name: "New task", exact: true })
      .last()
      .click();
    const questDialog = page.getByRole("dialog", { name: "New task" });
    const questTitle = `M2 UI quest ${crypto.randomUUID()}`;
    await questDialog.getByLabel("Title", { exact: true }).fill(questTitle);
    await questDialog
      .getByLabel("Estimate (minutes)", { exact: true })
      .fill("25");
    await questDialog
      .getByRole("button", { name: "Create task", exact: true })
      .click();
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]+$/i);
    const questId = new URL(page.url()).pathname.split("/").pop();
    const quest = (await (await request.get(`/api/quests/${questId}`)).json())
      .quest as Quest;
    try {
      await page.goto(`/quests/projects/${project.id}`);
      await expect(
        page.getByRole("heading", { name: project.name }),
      ).toBeVisible();
      const quests = page.getByRole("region", { name: "Tasks", exact: true });
      const card = quests.getByText(quest.title, { exact: true });
      await expect(card).toBeVisible();

      const list = quests.getByRole("button", { name: "List", exact: true });
      const board = quests.getByRole("button", { name: "Board", exact: true });
      await expect(board).toBeVisible();
      await expect(list).toBeVisible();
      await list.click();
      await expect(list).toHaveAttribute("aria-pressed", "true");
      await expect(card).toBeVisible();
      await board.click();
      await expect(board).toHaveAttribute("aria-pressed", "true");
      await expect(card).toBeVisible();
    } finally {
      await archiveProject(request, project);
    }
  });

  test("supports ordered milestones and reversible completion through the API", async ({
    request,
  }) => {
    const project = await createProject(request);
    try {
      const firstName = `First milestone ${crypto.randomUUID()}`;
      const secondName = `Second milestone ${crypto.randomUUID()}`;
      const firstResponse = await request.post(
        `/api/projects/${project.id}/milestones`,
        { data: { requestId: crypto.randomUUID(), title: firstName } },
      );
      const secondResponse = await request.post(
        `/api/projects/${project.id}/milestones`,
        { data: { requestId: crypto.randomUUID(), title: secondName } },
      );
      expect(firstResponse.status()).toBe(201);
      expect(secondResponse.status()).toBe(201);
      const first = (await firstResponse.json()).milestone as {
        id: string;
        version: number;
      };
      const second = (await secondResponse.json()).milestone as {
        id: string;
        version: number;
      };
      let overview = (await (
        await request.get(`/api/projects/${project.id}`)
      ).json()) as {
        milestones: Array<{
          id: string;
          title: string;
          version: number;
          completedAt: string | null;
        }>;
        milestoneProgress: { completed: number; total: number };
      };
      expect(overview.milestones.map(({ id }) => id)).toEqual([
        first.id,
        second.id,
      ]);
      expect(overview.milestoneProgress).toEqual({ completed: 0, total: 2 });

      const completed = await request.patch(
        `/api/projects/${project.id}/milestones/${first.id}`,
        { data: { version: first.version, completed: true } },
      );
      expect(completed.ok()).toBeTruthy();
      overview = (await (
        await request.get(`/api/projects/${project.id}`)
      ).json()) as typeof overview;
      expect(overview.milestones[0].completedAt).not.toBeNull();
      expect(overview.milestoneProgress).toEqual({ completed: 1, total: 2 });

      const completedVersion = overview.milestones.find(
        ({ id }) => id === first.id,
      )!.version;
      const reopened = await request.patch(
        `/api/projects/${project.id}/milestones/${first.id}`,
        { data: { version: completedVersion, completed: false } },
      );
      expect(reopened.ok()).toBeTruthy();
      overview = (await (
        await request.get(`/api/projects/${project.id}`)
      ).json()) as typeof overview;
      expect(overview.milestones[0].completedAt).toBeNull();
      expect(overview.milestoneProgress).toEqual({ completed: 0, total: 2 });
    } finally {
      await archiveProject(request, project);
    }
  });

  test("persists project states, quest lanes, estimates, and blockers", async ({
    request,
  }) => {
    const project = await createProject(request);
    const quest = await createQuest(request, project.id);
    try {
      const active = await request.patch(`/api/projects/${project.id}`, {
        data: { version: project.version, state: "active" },
      });
      expect(active.ok()).toBeTruthy();
      const activeProject = (await active.json()).project as Project;
      const moved = await request.patch(`/api/quests/${quest.id}`, {
        data: {
          version: quest.version,
          status: "in_progress",
          blockedReason: "Waiting for a source decision",
          estimateMinutes: 40,
        },
      });
      expect(moved.ok()).toBeTruthy();
      const saved = (await moved.json()).quest as Quest;
      expect(saved.status).toBe("in_progress");
      expect(saved.estimateMinutes).toBe(40);
      expect(saved.blockedReason).toContain("source");
      await archiveProject(request, activeProject);
    } finally {
      // archiveProject above is idempotent. This also covers a failed assertion.
      const latest = await (
        await request.get(`/api/projects/${project.id}`)
      ).json();
      if (latest.project?.state !== "archived")
        await archiveProject(request, latest.project as Project);
    }
  });

  test("archives a project with its children and restores direct links", async ({
    request,
    page,
  }) => {
    const project = await createProject(request);
    const quest = await createQuest(request, project.id);
    const archived = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "archived" },
    });
    expect(archived.ok()).toBeTruthy();
    try {
      await page.goto(`/quests/projects/${project.id}`);
      await expect(
        page.getByRole("heading", { name: project.name, level: 1 }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: quest.title, exact: true }),
      ).toBeVisible();
      await expect(page.getByText("Archived", { exact: true })).toBeVisible();
      await page
        .getByRole("button", { name: "Restore project", exact: true })
        .click();
      await expect(page.getByText("Idea", { exact: true })).toBeVisible();
      await page.goto(`/tasks/${quest.id}`);
      await expect(page.getByText(quest.title, { exact: true })).toBeVisible();
    } finally {
      const latest = await (
        await request.get(`/api/projects/${project.id}`)
      ).json();
      if (latest.project?.state !== "archived")
        await archiveProject(request, latest.project as Project);
    }
  });

  test("rejects stale project writes without losing the inline draft", async ({
    request,
    browser,
    page,
    baseURL,
  }) => {
    const project = await createProject(request);
    const otherContext = await browser.newContext({ baseURL });
    const first = page;
    const second = await otherContext.newPage();
    try {
      await first.goto(`/quests/projects/${project.id}`);
      await second.goto(`/quests/projects/${project.id}`);
      await first
        .getByRole("button", { name: "Edit title", exact: true })
        .click();
      await second
        .getByRole("button", { name: "Edit title", exact: true })
        .click();
      await first
        .getByRole("textbox", { name: "Project title", exact: true })
        .fill(`${project.name} newer`);
      await second
        .getByRole("textbox", { name: "Project title", exact: true })
        .fill(`${project.name} stale draft`);
      await first.getByRole("button", { name: "Done", exact: true }).click();
      await expect(
        first.getByRole("heading", { name: `${project.name} newer` }),
      ).toBeVisible();
      await second.getByRole("button", { name: "Done", exact: true }).click();
      await expect(second.locator(".project-inline-conflict")).toContainText(
        /changed/i,
      );
      await expect(
        second.getByRole("textbox", { name: "Project title", exact: true }),
      ).toHaveValue(`${project.name} stale draft`);
    } finally {
      await second.close();
      await otherContext.close();
      const latest = await (
        await request.get(`/api/projects/${project.id}`)
      ).json();
      await archiveProject(request, latest.project as Project);
    }
  });

  test("keeps the regular workspace empty of fixture projects and fits every target width", async ({
    page,
  }) => {
    for (const width of [320, 393, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
      await page.goto("/quests");
      await expect(
        page.getByRole("heading", { name: "Tasks", level: 1 }),
      ).toBeVisible();
      await expect(page.getByText("Home lab", { exact: true })).toHaveCount(0);
      await expectNoOverflow(page);
    }
    await page.goto("/fixtures/full");
    await expect(
      page.getByRole("heading", { name: "Populated camp", exact: true }),
    ).toBeVisible();
  });

  test("project detail remains accessible and overflow-free at every target width", async ({
    request,
    page,
  }) => {
    const project = await createProject(request);
    try {
      for (const width of [320, 393, 768, 1024, 1440]) {
        await page.setViewportSize({
          width,
          height: width < 700 ? 844 : 900,
        });
        await page.goto(`/quests/projects/${project.id}`);
        await expect(
          page.getByRole("heading", { name: project.name }),
        ).toBeVisible();
        await expectNoOverflow(page);
        if (width === 393 || width === 1440) {
          const scan = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
            .analyze();
          expect(scan.violations.map(({ id }) => id)).toEqual([]);
        }
      }
    } finally {
      await archiveProject(request, project);
    }
  });
});
