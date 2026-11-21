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

function localWriteGuard(baseURL: string | undefined) {
  const host = new URL(baseURL ?? "http://127.0.0.1").hostname;
  return ["127.0.0.1", "localhost", "[::1]"].includes(host);
}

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
      !localWriteGuard(baseURL),
      "Run workspace writes on a disposable local database.",
    );
  });

  test("creates a project and manual quests in board and list views", async ({
    request,
    page,
  }) => {
    await page.goto("/quests");
    const projectName = `M2 UI project ${crypto.randomUUID()}`;
    await page
      .getByRole("button", { name: "New project", exact: true })
      .click();
    const projectDialog = page.getByRole("dialog", { name: "New project" });
    await projectDialog.getByLabel("Name", { exact: true }).fill(projectName);
    await projectDialog
      .getByRole("button", { name: "Create project", exact: true })
      .click();
    await expect(page).toHaveURL(/\/quests\/projects\//);
    const projectId = new URL(page.url()).pathname.split("/").pop();
    const project = (
      await (await request.get(`/api/projects/${projectId}`)).json()
    ).project as Project;
    await page
      .getByRole("button", { name: "New quest", exact: true })
      .last()
      .click();
    const questDialog = page.getByRole("dialog", { name: "New quest" });
    const questTitle = `M2 UI quest ${crypto.randomUUID()}`;
    await questDialog.getByLabel("Title", { exact: true }).fill(questTitle);
    await questDialog
      .getByLabel("Estimate (minutes)", { exact: true })
      .fill("25");
    await questDialog
      .getByRole("button", { name: "Create quest", exact: true })
      .click();
    await expect(page).toHaveURL(/\/quests\/[0-9a-f-]+$/i);
    const questId = new URL(page.url()).pathname.split("/").pop();
    const quest = (await (await request.get(`/api/quests/${questId}`)).json())
      .quest as Quest;
    try {
      await page.goto(`/quests/projects/${project.id}`);
      await expect(
        page.getByRole("heading", { name: project.name }),
      ).toBeVisible();
      await expect(page.getByText(quest.title, { exact: true })).toBeVisible();

      const list = page.getByRole("button", { name: "List", exact: true });
      const board = page.getByRole("button", { name: "Board", exact: true });
      await expect(board).toBeVisible();
      await expect(list).toBeVisible();
      await list.click();
      await expect(list).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByText(quest.title, { exact: true })).toBeVisible();
      await board.click();
      await expect(board).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByText(quest.title, { exact: true })).toBeVisible();
    } finally {
      await archiveProject(request, project);
    }
  });

  test("supports ordered milestones and reversible completion", async ({
    request,
    page,
  }) => {
    const project = await createProject(request);
    try {
      await page.goto(`/quests/projects/${project.id}`);
      const add = page.getByRole("button", {
        name: /Add milestone|New milestone/i,
      });
      await expect(add).toBeVisible();
      await add.click();
      const milestoneName = `First milestone ${crypto.randomUUID()}`;
      const milestoneInput = page.getByLabel(/Milestone title|Title/i).last();
      await milestoneInput.fill(milestoneName);
      await page
        .getByRole("button", { name: /Save milestone|Add milestone/i })
        .last()
        .click();
      const toggle = page.getByRole("checkbox", {
        name: milestoneName,
        exact: true,
      });
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(toggle).toBeChecked();
      await toggle.click();
      await expect(toggle).not.toBeChecked();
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
    const archivedProject = (await archived.json()).project as Project;
    try {
      await page.goto(`/quests/projects/${project.id}`);
      await expect(page.getByText(project.name, { exact: true })).toBeVisible();
      await expect(page.getByText(quest.title, { exact: true })).toBeVisible();
      await expect(page.getByText(/Archived/i)).toBeVisible();
      const restore = page.getByRole("button", { name: /Restore/i });
      if (await restore.count()) {
        await restore.click();
        await expect(
          page.getByText(/Active|Idea|Restored/i).first(),
        ).toBeVisible();
      } else {
        const restored = await request.patch(`/api/projects/${project.id}`, {
          data: { version: archivedProject.version, action: "restore" },
        });
        expect(restored.ok()).toBeTruthy();
      }
      await page.goto(`/quests/${quest.id}`);
      await expect(page.getByText(quest.title, { exact: true })).toBeVisible();
    } finally {
      const latest = await (
        await request.get(`/api/projects/${project.id}`)
      ).json();
      if (latest.project?.state !== "archived")
        await archiveProject(request, latest.project as Project);
    }
  });

  test("rejects stale project writes without losing the newer modal draft", async ({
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
        .getByRole("button", { name: "Edit project", exact: true })
        .click();
      await second
        .getByRole("button", { name: "Edit project", exact: true })
        .click();
      await first
        .getByLabel("Name", { exact: true })
        .fill(`${project.name} newer`);
      await second
        .getByLabel("Name", { exact: true })
        .fill(`${project.name} stale draft`);
      await first
        .getByRole("button", { name: "Save project", exact: true })
        .click();
      await expect(
        first.getByRole("heading", { name: `${project.name} newer` }),
      ).toBeVisible();
      await second
        .getByRole("button", { name: "Save project", exact: true })
        .click();
      await expect(second.getByRole("dialog").getByRole("alert")).toContainText(
        /changed|conflict|refresh|save/i,
      );
      await expect(second.getByLabel("Name", { exact: true })).toHaveValue(
        `${project.name} stale draft`,
      );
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
        page.getByRole("heading", { name: "Quest board", level: 1 }),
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
