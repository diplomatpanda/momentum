import { expect, test, type APIRequestContext } from "@playwright/test";
import postgres from "postgres";
import type { Project, Quest, ProjectView } from "../lib/workspace";

function isLoopback(baseURL: string | undefined) {
  if (!baseURL) return false;
  const hostname = new URL(baseURL).hostname;
  return hostname === "127.0.0.1" || hostname === "localhost";
}

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createQuest(
  request: APIRequestContext,
  projectId: string | null,
  title: string,
  status: Quest["status"] = "ready",
) {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      ...(projectId ? { projectId } : {}),
      title,
    },
  });
  expect(response.status()).toBe(201);
  const quest = (await response.json()).quest as Quest;
  if (status === "ready") return quest;
  const moved = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, status },
  });
  expect(moved.ok()).toBeTruthy();
  return (await moved.json()).quest as Quest;
}

async function readProject(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/projects/${id}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ProjectView;
}

async function archiveProject(request: APIRequestContext, projectId: string) {
  const view = await readProject(request, projectId);
  if (view.project.state === "archived") return;
  const response = await request.patch(`/api/projects/${projectId}`, {
    data: { version: view.project.version, state: "archived" },
  });
  expect(response.ok()).toBeTruthy();
}

async function insertBlockedRun(sql: postgres.Sql, questId: string) {
  const [agent] = await sql`SELECT id FROM agents ORDER BY id LIMIT 1`;
  if (!agent) throw new Error("A seeded agent is required for run fixtures.");
  const runId = crypto.randomUUID();
  await sql`
    INSERT INTO agent_runs
      (id, quest_id, agent_id, request_id, scenario, status, review_state, scope)
    VALUES
      (${runId}, ${questId}, ${agent.id}, ${crypto.randomUUID()},
       'draft', 'blocked', NULL, '{}'::jsonb)
  `;
  return runId;
}

test.describe("shared next-quest selection", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(!isLoopback(baseURL), "Use a disposable local database.");
    test.skip(
      !process.env.TEST_DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Use an explicitly selected disposable TEST_DATABASE_URL.",
    );
  });

  test("ranks eligible work, preserves scoped pause/done visibility, and excludes blockers", async ({
    request,
  }) => {
    const project = await createProject(request, `next ${crypto.randomUUID()}`);
    try {
      const blocked = await createQuest(
        request,
        project.id,
        "Blocked in progress",
        "in_progress",
      );
      const eligible = await createQuest(request, project.id, "Eligible ready");
      const blockedUpdate = await request.patch(`/api/quests/${blocked.id}`, {
        data: {
          version: blocked.version,
          blockedReason: "Waiting on a reference",
        },
      });
      expect(blockedUpdate.ok()).toBeTruthy();
      expect((await readProject(request, project.id)).nextQuestId).toBe(
        eligible.id,
      );

      const paused = await request.patch(`/api/projects/${project.id}`, {
        data: { version: project.version, state: "paused" },
      });
      expect(paused.ok()).toBeTruthy();
      const pausedView = await readProject(request, project.id);
      expect(pausedView.nextQuestId).toBe(eligible.id);

      const pausedProject = pausedView.project;
      const done = await request.patch(`/api/projects/${project.id}`, {
        data: { version: pausedProject.version, state: "done" },
      });
      expect(done.ok()).toBeTruthy();
      expect((await readProject(request, project.id)).nextQuestId).toBe(
        eligible.id,
      );

      const latest = await readProject(request, project.id);
      const blockedAgain = await request.patch(`/api/quests/${eligible.id}`, {
        data: {
          version: latest.quests.find((quest) => quest.id === eligible.id)!
            .version,
          blockedReason: "No candidate remains",
        },
      });
      expect(blockedAgain.ok()).toBeTruthy();
      expect((await readProject(request, project.id)).nextQuestId).toBeNull();
    } finally {
      await archiveProject(request, project.id);
    }
  });

  test("uses stable ID ties and excludes a pending review", async ({
    request,
  }) => {
    const project = await createProject(request, `ties ${crypto.randomUUID()}`);
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    let runId: string | null = null;
    try {
      const first = await createQuest(request, project.id, "Tie one");
      const second = await createQuest(request, project.id, "Tie two");
      await sql`
        UPDATE quests SET updated_at = '2026-01-01T00:00:00Z'
        WHERE id IN (${first.id}, ${second.id})
      `;
      const tieView = await readProject(request, project.id);
      expect(tieView.nextQuestId).toBe(
        [first.id, second.id].sort((a, b) => a.localeCompare(b))[0],
      );

      const review = await createQuest(request, project.id, "Pending review");
      const [agent] = await sql`SELECT id FROM agents ORDER BY id LIMIT 1`;
      runId = crypto.randomUUID();
      await sql`
        INSERT INTO agent_runs
          (id, quest_id, agent_id, request_id, scenario, status, review_state, scope)
        VALUES
          (${runId}, ${review.id}, ${agent.id}, ${crypto.randomUUID()},
           'draft', 'completed', 'pending', '{}'::jsonb)
      `;
      const pendingView = await readProject(request, project.id);
      expect(pendingView.nextQuestId).not.toBe(review.id);
      expect(pendingView.nextQuestId).toBeTruthy();
      expect(
        pendingView.quests.some(
          (quest) => quest.id === pendingView.nextQuestId,
        ),
      ).toBe(true);
    } finally {
      if (runId) await sql`DELETE FROM agent_runs WHERE id = ${runId}`;
      await sql.end();
      await archiveProject(request, project.id);
    }
  });

  test("excludes the latest blocked run in scoped and global selection", async ({
    request,
    page,
  }) => {
    const project = await createProject(
      request,
      `blocked run ${crypto.randomUUID()}`,
    );
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    try {
      // Desktop and phone share a global Hideout. Only this fixture uses this lock.
      await sql`SELECT pg_advisory_lock(hashtext('momentum:test:next-quest'))`;
      const eligible = await createQuest(request, project.id, "Eligible quest");
      const blocked = await createQuest(
        request,
        project.id,
        "Latest blocked run",
      );
      await insertBlockedRun(sql, blocked.id);
      await sql`UPDATE quests SET updated_at='2099-01-02' WHERE id=${blocked.id}`;
      await sql`UPDATE quests SET updated_at='2099-01-01' WHERE id=${eligible.id}`;
      expect((await readProject(request, project.id)).nextQuestId).toBe(
        eligible.id,
      );

      // Put this pair ahead of unrelated ready quests in the shared database.
      await sql`UPDATE quests SET status='in_progress' WHERE project_id=${project.id}`;
      await page.goto(`/quests/projects/${project.id}`);
      await expect(
        page
          .getByRole("region", { name: "Resume", exact: true })
          .getByRole("link", { name: eligible.title, exact: true }),
      ).toHaveAttribute("href", `/quests/${eligible.id}`);
      await page.goto("/");
      const next = page.getByRole("region", { name: "Next quest" });
      await expect(
        next.getByRole("link", { name: "Resume", exact: true }),
      ).toHaveAttribute("href", `/quests/${eligible.id}`);

      const active = await readProject(request, project.id);
      expect(
        (
          await request.patch(`/api/projects/${project.id}`, {
            data: { version: active.project.version, state: "paused" },
          })
        ).ok(),
      ).toBeTruthy();
      expect((await readProject(request, project.id)).nextQuestId).toBe(
        eligible.id,
      );
      await page.reload();
      await expect(
        next.locator(`a[href="/quests/${eligible.id}"]`),
      ).toHaveCount(0);
    } finally {
      try {
        await archiveProject(request, project.id);
      } finally {
        await sql.end();
      }
    }
  });

  test("keeps an in-flight project GET on one deterministic snapshot", async ({
    request,
  }) => {
    const project = await createProject(
      request,
      `snapshot ${crypto.randomUUID()}`,
    );
    const quest = await createQuest(request, project.id, "Snapshot quest");
    const writer = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const inspector = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    let releaseLock: (() => void) | undefined;
    const lockReady = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const writerWork = writer.begin(async (tx) => {
      await tx`LOCK TABLE project_milestones IN ACCESS EXCLUSIVE MODE`;
      releaseLock?.();
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const [waiting] = await inspector`
          SELECT EXISTS (
            SELECT 1
            FROM pg_locks
            WHERE relation = 'project_milestones'::regclass
              AND mode = 'AccessShareLock'
              AND NOT granted
          ) AS waiting
        `;
        if (waiting.waiting === true) {
          await tx`
            UPDATE projects
            SET last_decision = 'After the concurrent read.',
                next_action = 'Review the committed state.',
                checkpoint_at = now(),
                updated_at = now(),
                version = version + 1
            WHERE id = ${project.id}
          `;
          await tx`
            UPDATE quests
            SET blocked_reason = 'Blocked after the snapshot.', updated_at = now()
            WHERE id = ${quest.id}
          `;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("Project GET did not wait on the milestone snapshot.");
    });
    try {
      await lockReady;
      const inFlight = request.get(`/api/projects/${project.id}`);
      await writerWork;
      const before = (await (await inFlight).json()) as ProjectView;
      expect(before.project.checkpoint).toBeNull();
      expect(before.nextQuestId).toBe(quest.id);
      expect(
        before.quests.find((item) => item.id === quest.id)?.blockedReason,
      ).toBeNull();
      const after = await readProject(request, project.id);
      expect(after.project.checkpoint).toMatchObject({
        lastDecision: "After the concurrent read.",
        nextAction: "Review the committed state.",
      });
      expect(after.nextQuestId).toBeNull();
      expect(
        after.quests.find((item) => item.id === quest.id)?.blockedReason,
      ).toBe("Blocked after the snapshot.");
    } finally {
      await writerWork.catch(() => undefined);
      await writer.end();
      await inspector.end();
      await archiveProject(request, project.id);
    }
  });
});
