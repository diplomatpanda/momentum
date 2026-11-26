import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import type { Project, Quest } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createQuest(
  request: APIRequestContext,
  title: string,
  projectId?: string,
) {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title,
      projectId: projectId ?? null,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).quest as Quest;
}

async function moveQuest(
  request: APIRequestContext,
  quest: Quest,
  status: "in_progress" | "done",
) {
  const response = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, status },
  });
  expect(response.ok()).toBeTruthy();
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const current = (
    await (await request.get(`/api/projects/${project.id}`)).json()
  ).project as Project;
  if (current.state === "archived") return;
  const response = await request.patch(`/api/projects/${project.id}`, {
    data: { version: current.version, state: "archived" },
  });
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

test.describe("M16-03 return to work", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Run return-to-work tests on a disposable local database.",
    );
    test.skip(
      !process.env.DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Return-to-work writes require equal DATABASE_URL and TEST_DATABASE_URL.",
    );
  });

  test("shows a different recent project when Hideout resumes another project quest", async ({
    page,
    request,
  }) => {
    const project = await createProject(
      request,
      `M16 continuity ${crypto.randomUUID()}`,
    );
    const projectQuest = await createQuest(
      request,
      `M16 project next ${crypto.randomUUID()}`,
      project.id,
    );
    await moveQuest(request, projectQuest, "in_progress");
    const nextProject = await createProject(
      request,
      `M16 next project ${crypto.randomUUID()}`,
    );
    const nextQuest = await createQuest(
      request,
      `M16 next project quest ${crypto.randomUUID()}`,
      nextProject.id,
    );
    try {
      await moveQuest(request, nextQuest, "in_progress");
      const nextProjectActivated = await request.patch(
        `/api/projects/${nextProject.id}`,
        { data: { version: nextProject.version, state: "active" } },
      );
      expect(nextProjectActivated.status()).toBe(200);
      const activated = await request.patch(`/api/projects/${project.id}`, {
        data: { version: project.version, state: "active" },
      });
      expect(activated.status()).toBe(200);
      const current = (await activated.json()).project as Project;
      const checkpoint = await request.patch(`/api/projects/${project.id}`, {
        data: {
          version: current.version,
          checkpoint: {
            lastDecision: "Keep the recorded sample.",
            nextAction: "Review the project source.",
          },
        },
      });
      expect(checkpoint.ok()).toBeTruthy();

      for (const width of [393, 1366]) {
        await page.setViewportSize({
          width,
          height: width === 393 ? 844 : 900,
        });
        await page.goto("/");
        await expect(
          page.getByRole("heading", { name: "Continue a project" }),
        ).toBeVisible();
        const continuity = page.locator(".project-continuity-card");
        await expect(
          continuity.getByRole("link", { name: project.name }),
        ).toHaveAttribute("href", `/quests/projects/${project.id}`);
        await expect(continuity).toContainText("Keep the recorded sample.");
        await expect(continuity).toContainText("Review the project source.");
        await expect(
          continuity.getByText("Your saved next action", { exact: true }),
        ).toBeVisible();
        await expect(
          continuity.getByText("Suggested from the quest queue", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          continuity.getByText("In progress", { exact: true }),
        ).toBeVisible();
        await expect(continuity).toContainText(
          "Most recently updated active or paused project",
        );
        await expect(
          continuity.locator(`a[href="/quests/${projectQuest.id}"]`),
        ).toHaveCount(1);
        await expectNoOverflow(page);

        const nextQuestRegion = page.getByRole("region", {
          name: "Next quest",
        });
        await expect(
          nextQuestRegion.getByRole("heading", { name: nextQuest.title }),
        ).toBeVisible();
        await expect(
          nextQuestRegion.getByRole("link", { name: "Resume", exact: true }),
        ).toHaveAttribute("href", `/quests/${nextQuest.id}`);
        await expect(
          page.locator(`a[href="/quests/${projectQuest.id}"]`),
        ).toHaveCount(1);
      }

      const savedProject = (await checkpoint.json()).project as Project;
      const paused = await request.patch(`/api/projects/${project.id}`, {
        data: { version: savedProject.version, state: "paused" },
      });
      expect(paused.status()).toBe(200);
      await page.reload();
      const continuation = page.getByRole("region", {
        name: "Continue a project",
      });
      await expect(
        continuation.getByText("Paused", { exact: true }),
      ).toBeVisible();
      await expect(continuation).toContainText("Keep the recorded sample.");
      await expect(
        continuation.getByText("Your saved next action", { exact: true }),
      ).toBeVisible();
      await expect(
        page.locator(`a[href="/quests/${projectQuest.id}"]`),
      ).toHaveCount(0);

      await continuation
        .getByRole("link", { name: project.name, exact: true })
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/quests/projects/${project.id}$`),
      );
    } finally {
      await archiveProject(request, project);
      await archiveProject(request, nextProject);
    }
  });
});
