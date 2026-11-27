import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import postgres from "postgres";
import type { Project, Quest } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

function canWriteFixture(baseURL: string | undefined) {
  return (
    isLocalTestTarget(baseURL) &&
    process.env.TEST_DATABASE_URL &&
    process.env.TEST_DATABASE_URL === process.env.DATABASE_URL
  );
}

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createBlockedQuest(
  request: APIRequestContext,
  projectId: string,
  title: string,
) {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      projectId,
      title,
    },
  });
  expect(response.status()).toBe(201);
  const quest = (await response.json()).quest as Quest;
  const blocked = await request.patch(`/api/quests/${quest.id}`, {
    data: {
      version: quest.version,
      blockedReason: "Waiting for the source sample.",
    },
  });
  expect(blocked.status()).toBe(200);
  return (await blocked.json()).quest as Quest;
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

async function createPendingReview(questId: string) {
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const runId = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const [agent] =
    await sql`SELECT id FROM agents WHERE owner_key='local' LIMIT 1`;
  expect(agent).toBeTruthy();
  await sql.begin(async (tx) => {
    await tx`INSERT INTO agent_runs(
        id,owner_key,quest_id,agent_id,request_id,scenario,status,review_state,scope
      ) VALUES(
        ${runId},'local',${questId},${agent.id},${requestId},'draft',
        'completed','pending','{}'::jsonb
      )`;
    // A completed quest run and its review lane change together in the worker.
    const quest = await tx`
      UPDATE quests SET status='review', updated_at=now(), version=version+1
      WHERE id=${questId} AND owner_key='local'
      RETURNING id
    `;
    expect(quest).toHaveLength(1);
  });
  return { runId, sql };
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

test.describe("M17-02 local factual briefing", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !canWriteFixture(baseURL),
      "Run the briefing journey against a disposable local database with equal TEST_DATABASE_URL and DATABASE_URL.",
    );
  });

  test("links local facts, refreshes without writes, and dismisses on phone and desktop", async ({
    page,
    request,
  }) => {
    const project = await createProject(
      request,
      `M17 local briefing ${crypto.randomUUID()}`,
    );
    const activated = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "active" },
    });
    expect(activated.status()).toBe(200);
    const activeProject = (await activated.json()).project as Project;
    let nextAction = "Review the source sample.";
    const checkpoint = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: activeProject.version,
        checkpoint: {
          lastDecision: "Keep the saved garden map.",
          nextAction,
        },
      },
    });
    expect(checkpoint.status()).toBe(200);
    let saved = (await checkpoint.json()).project as Project;
    const blocker = await createBlockedQuest(
      request,
      project.id,
      `M17 blocked quest ${crypto.randomUUID()}`,
    );
    const reviewResponse = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        projectId: project.id,
        title: `M17 pending review ${crypto.randomUUID()}`,
      },
    });
    expect(reviewResponse.status()).toBe(201);
    const reviewQuest = (await reviewResponse.json()).quest as Quest;
    const pendingReview = await createPendingReview(reviewQuest.id);
    try {
      for (const width of [393, 1366]) {
        await page.setViewportSize({
          width,
          height: width === 393 ? 844 : 900,
        });
        await page.goto("/");
        const briefing = page.getByRole("region", { name: "Local briefing" });
        await expect(briefing).toBeVisible();
        const details = briefing.locator("details.local-briefing-details");
        await expect(details).not.toHaveAttribute("open", "");
        const summary = details.locator("summary");
        await summary.focus();
        await expect(summary).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(details).toHaveAttribute("open", "");
        await expect(
          briefing.getByRole("heading", {
            name: "Local briefing",
            exact: true,
          }),
        ).toBeVisible();
        await expect(briefing).toContainText("Factual workspace records only");
        await expect(
          briefing.getByRole("link", { name: project.name, exact: true }),
        ).toHaveAttribute("href", `/quests/projects/${project.id}`);
        await expect(
          briefing.getByText("Keep the saved garden map.", { exact: true }),
        ).toBeVisible();
        await expect(
          briefing.getByRole("link", { name: blocker.title, exact: true }),
        ).toHaveAttribute("href", `/quests/${blocker.id}`);
        await expect(
          briefing.getByText(nextAction, { exact: true }),
        ).toBeVisible();
        await expect(
          briefing.getByText("Pending review", { exact: true }),
        ).toHaveCount(0);
        const reviewAtCamp = page
          .getByRole("region", { name: "At camp" })
          .getByRole("link")
          .filter({
            has: page.getByRole("heading", {
              name: reviewQuest.title,
              exact: true,
            }),
          });
        await expect(reviewAtCamp).toBeVisible();
        await expect(reviewAtCamp).toHaveAttribute(
          "href",
          `/runs/${pendingReview.runId}`,
        );

        const previousAction = nextAction;
        nextAction = `Compare the revised source sample at ${width}px.`;
        const changed = await request.patch(`/api/projects/${project.id}`, {
          data: {
            version: saved.version,
            checkpoint: {
              lastDecision: "Keep the saved garden map.",
              nextAction,
            },
          },
        });
        expect(changed.ok()).toBeTruthy();
        saved = (await changed.json()).project as Project;
        let writes = 0;
        const onRequest = (requestEvent: { method: () => string }) => {
          if (
            ["POST", "PATCH", "PUT", "DELETE"].includes(requestEvent.method())
          )
            writes += 1;
        };
        page.on("request", onRequest);
        await briefing.getByRole("button", { name: "Refresh" }).click();
        await expect(
          briefing.getByText(nextAction, { exact: true }),
        ).toBeVisible();
        await expect(
          briefing.getByText(previousAction, { exact: true }),
        ).toHaveCount(0);
        page.off("request", onRequest);
        expect(writes).toBe(0);

        const dismiss = briefing.getByRole("button", { name: "Dismiss" });
        await dismiss.focus();
        await expect(dismiss).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(
          page.getByText("Local briefing dismissed for this visit.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          briefing.getByRole("link", { name: project.name, exact: true }),
        ).toBeVisible();
        await expect(
          briefing.getByRole("link", { name: blocker.title, exact: true }),
        ).toHaveCount(0);
        await briefing.getByRole("button", { name: "Show briefing" }).click();
        await expect(
          briefing.getByRole("link", { name: blocker.title }),
        ).toBeVisible();
        await expectNoOverflow(page);
      }

      const actionable = await request.post("/api/quests", {
        data: {
          requestId: crypto.randomUUID(),
          projectId: project.id,
          title: `M17 next quest ${crypto.randomUUID()}`,
        },
      });
      expect(actionable.status()).toBe(201);
      const { quest } = (await actionable.json()) as { quest: Quest };
      const started = await request.patch(`/api/quests/${quest.id}`, {
        data: { version: quest.version, status: "in_progress" },
      });
      expect(started.ok()).toBeTruthy();
      const decisionOnly = await request.patch(`/api/projects/${project.id}`, {
        data: {
          version: saved.version,
          checkpoint: {
            lastDecision: "Keep the saved garden map.",
            nextAction: "",
          },
        },
      });
      expect(decisionOnly.ok()).toBeTruthy();
      saved = (await decisionOnly.json()).project as Project;
      await page.reload();
      const briefing = page.getByRole("region", { name: "Local briefing" });
      const next = page.getByRole("region", {
        name: "Next quest",
        exact: true,
      });
      await expect(
        next.getByRole("heading", { name: quest.title }),
      ).toBeVisible();
      await expect(next.getByRole("link", { name: "Resume" })).toHaveAttribute(
        "href",
        `/quests/${quest.id}`,
      );
      await expect(
        briefing.getByRole("link", { name: quest.title }),
      ).toHaveCount(0);
      await expect(
        briefing.getByText(/Most recently updated active or paused project/),
      ).toBeVisible();
      await expect(
        briefing.getByRole("link", { name: project.name, exact: true }),
      ).toHaveCount(1);

      const paused = await request.patch(`/api/projects/${project.id}`, {
        data: { version: saved.version, state: "paused" },
      });
      expect(paused.ok()).toBeTruthy();
      await page.reload();
      await expect(
        briefing.getByRole("link", { name: project.name }),
      ).toBeVisible();
      await expect(briefing.getByText("Paused", { exact: true })).toBeVisible();
      await expect(
        next.getByRole("heading", { name: quest.title }),
      ).toHaveCount(0);
    } finally {
      await pendingReview.sql`DELETE FROM agent_runs WHERE id=${pendingReview.runId}`;
      await pendingReview.sql.end();
      await archiveProject(request, project);
    }
  });

  test("shows the empty state after archiving the only briefed project", async ({
    page,
    request,
  }) => {
    test.skip(
      process.env.MOMENTUM_BRIEFING_EMPTY_TEST !== "1",
      "Run this case against a dedicated fresh fixture database.",
    );
    const project = await createProject(
      request,
      `Archived ${crypto.randomUUID()}`,
    );
    try {
      const saved = await request.patch(`/api/projects/${project.id}`, {
        data: { version: project.version, state: "active" },
      });
      expect(saved.ok()).toBeTruthy();
      await page.goto("/");
      const briefing = page.getByRole("region", { name: "Local briefing" });
      await expect(
        briefing.getByRole("link", { name: project.name }),
      ).toBeVisible();
      await archiveProject(request, project);
      await briefing.getByText("Briefing details", { exact: true }).click();
      await briefing.getByRole("button", { name: "Refresh" }).click();
      await expect(briefing.getByRole("status")).toContainText(
        "No local briefing yet",
      );
      await expect(
        briefing.getByRole("link", { name: project.name }),
      ).toHaveCount(0);
    } finally {
      await archiveProject(request, project);
    }
  });
});
