import { expect, test, type APIRequestContext } from "@playwright/test";
import postgres from "postgres";
import type { Project, ProjectOverview, Quest } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  test.skip(
    !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use an explicitly selected disposable TEST_DATABASE_URL.",
  );
});

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createQuest(
  request: APIRequestContext,
  projectId: string,
  title: string,
  status: Quest["status"] = "ready",
) {
  const response = await request.post("/api/quests", {
    data: { requestId: crypto.randomUUID(), projectId, title },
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
  return (await response.json()) as ProjectOverview;
}

async function archiveProject(request: APIRequestContext, id: string) {
  const current = await readProject(request, id);
  if (current.project.state === "archived") return;
  const response = await request.patch(`/api/projects/${id}`, {
    data: { version: current.project.version, state: "archived" },
  });
  expect(response.ok()).toBeTruthy();
}

test.describe("shared next-quest selection", () => {
  test("keeps scoped paused and done work visible and excludes pending review", async ({
    request,
  }) => {
    const project = await createProject(request, `next ${crypto.randomUUID()}`);
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    let runId: string | null = null;
    try {
      const inProgress = await createQuest(
        request,
        project.id,
        "In progress candidate",
        "in_progress",
      );
      const ready = await createQuest(request, project.id, "Ready candidate");
      const paused = await request.patch(`/api/projects/${project.id}`, {
        data: { version: project.version, state: "paused" },
      });
      expect(paused.ok()).toBeTruthy();
      expect((await readProject(request, project.id)).nextQuest?.id).toBe(
        inProgress.id,
      );

      const doneProject = (await paused.json()).project as Project;
      const done = await request.patch(`/api/projects/${project.id}`, {
        data: { version: doneProject.version, state: "done" },
      });
      expect(done.ok()).toBeTruthy();
      expect((await readProject(request, project.id)).nextQuest?.id).toBe(
        inProgress.id,
      );

      const [agent] = await sql`SELECT id FROM agents ORDER BY id LIMIT 1`;
      if (!agent)
        throw new Error("A seeded agent is required for run fixtures.");
      runId = crypto.randomUUID();
      await sql`
        INSERT INTO agent_runs
          (id, quest_id, agent_id, request_id, scenario, status, review_state, scope)
        VALUES
          (${runId}, ${inProgress.id}, ${agent.id}, ${crypto.randomUUID()},
           'draft', 'completed', 'pending', '{}'::jsonb)
      `;
      expect((await readProject(request, project.id)).nextQuest?.id).toBe(
        ready.id,
      );
    } finally {
      if (runId) await sql`DELETE FROM agent_runs WHERE id=${runId}`;
      await sql.end();
      await archiveProject(request, project.id);
    }
  });

  test("keeps project and selected quest data on one repeatable-read snapshot", async ({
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
            SELECT 1 FROM pg_locks
            WHERE relation = 'project_milestones'::regclass
              AND mode = 'AccessShareLock' AND NOT granted
          ) AS waiting
        `;
        if (waiting.waiting === true) {
          await tx`
            UPDATE projects
            SET last_decision='After the concurrent read.',
                next_action='Review the committed state.', checkpoint_at=now(),
                updated_at=now(), version=version+1
            WHERE id=${project.id}
          `;
          await tx`
            UPDATE quests
            SET blocked_reason='Blocked after the snapshot.', updated_at=now()
            WHERE id=${quest.id}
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
      const before = (await (await inFlight).json()) as ProjectOverview;
      expect(before.project.checkpoint).toBeNull();
      expect(before.nextQuest?.id).toBe(quest.id);
      expect(
        before.quests.find((item) => item.id === quest.id)?.blockedReason,
      ).toBeNull();
      const after = await readProject(request, project.id);
      expect(after.project.checkpoint).toMatchObject({
        lastDecision: "After the concurrent read.",
        nextAction: "Review the committed state.",
      });
      expect(after.nextQuest).toBeNull();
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
