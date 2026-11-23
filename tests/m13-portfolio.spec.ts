import { expect, test, type APIRequestContext } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

function integrationReady(baseURL: string | undefined) {
  return Boolean(
    baseURL &&
    isLocalTestTarget(baseURL) &&
    process.env.TEST_DATABASE_URL &&
    process.env.TEST_DATABASE_URL === process.env.DATABASE_URL,
  );
}

async function createProject(request: APIRequestContext) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M13 project ${crypto.randomUUID()}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as { id: string; version: number };
}

async function createQuest(
  request: APIRequestContext,
  projectId: string | null,
) {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `M13 quest ${crypto.randomUUID()}`,
      projectId,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).quest as {
    id: string;
    version: number;
    projectId: string | null;
    status: string;
  };
}

async function removeFixtures(
  sql: ReturnType<typeof postgres>,
  ids: { projects?: string[]; quests?: string[]; runs?: string[] },
) {
  if (ids.runs?.length)
    await sql`DELETE FROM agent_runs WHERE id = ANY(${ids.runs})`;
  if (ids.quests?.length)
    await sql`DELETE FROM quests WHERE id = ANY(${ids.quests})`;
  if (ids.projects?.length)
    await sql`DELETE FROM projects WHERE id = ANY(${ids.projects})`;
}

test.describe("M13 portfolio API boundary", () => {
  test.beforeEach(async ({ baseURL }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop" || !integrationReady(baseURL),
      "Use a disposable local database for portfolio API coverage.",
    );
  });

  test("batch rejects unknown nested target-window keys before a write", async ({
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const project = await createProject(request);
    const requestId = crypto.randomUUID();
    try {
      const response = await request.post("/api/portfolio/batch", {
        data: {
          requestId,
          operations: [
            {
              kind: "project",
              id: project.id,
              version: project.version,
              patch: {
                targetWindow: {
                  start: null,
                  end: null,
                  timezone: "America/New_York",
                },
              },
            },
          ],
        },
      });
      expect(response.status()).toBe(400);
      const [saved] = await sql`
        SELECT priority, target_start_date, target_end_date, version
        FROM projects WHERE id=${project.id}
      `;
      expect(saved).toEqual({
        priority: 0,
        target_start_date: null,
        target_end_date: null,
        version: 1,
      });
      const [receipt] = await sql`
        SELECT 1 FROM portfolio_batch_receipts WHERE request_id=${requestId}
      `;
      expect(receipt).toBeUndefined();
    } finally {
      await removeFixtures(sql, { projects: [project.id] });
      await sql.end();
    }
  });

  test("status batch rejects cleanup_pending runs without applying bundled fields", async ({
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const project = await createProject(request);
    const quest = await createQuest(request, project.id);
    const runId = crypto.randomUUID();
    try {
      const [agent] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,scope,
        cleanup_pending,native_session_id
      ) VALUES(
        ${runId},${quest.id},${agent.id},${crypto.randomUUID()},'draft','failed',${sql.json({})},true,'m13-cleanup'
      )`;
      const response = await request.post("/api/portfolio/batch", {
        data: {
          requestId: crypto.randomUUID(),
          operations: [
            {
              kind: "quest",
              id: quest.id,
              version: quest.version,
              patch: { status: "in_progress", priority: 4 },
            },
          ],
        },
      });
      expect(response.status()).toBe(409);
      const body = await response.json();
      expect(body.outcome).toBe("conflict");
      expect(body.conflicts[0].reason).toBe("active_run");
      const [saved] =
        await sql`SELECT status,priority,version FROM quests WHERE id=${quest.id}`;
      expect(saved).toEqual({ status: "ready", priority: 0, version: 1 });
    } finally {
      await removeFixtures(sql, {
        projects: [project.id],
        quests: [quest.id],
        runs: [runId],
      });
      await sql.end();
    }
  });

  test("foreign-owner target is indistinguishable from missing and cannot mutate a local batch", async ({
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const project = await createProject(request);
    const quest = await createQuest(request, project.id);
    const foreignProjectId = crypto.randomUUID();
    const foreignQuestId = crypto.randomUUID();
    const foreignRunId = crypto.randomUUID();
    const foreignBatchId = crypto.randomUUID();
    const owner = `foreign-${crypto.randomUUID()}`;
    try {
      await sql`INSERT INTO projects(id,owner_key,request_id,name,created_at,updated_at)
        VALUES(${foreignProjectId},${owner},${crypto.randomUUID()},'Foreign project',now(),now())`;
      await sql`INSERT INTO quests(id,owner_key,request_id,project_id,title,created_at,updated_at)
        VALUES(${foreignQuestId},${owner},${crypto.randomUUID()},${foreignProjectId},'Foreign quest',now(),now())`;
      const [agent] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_runs(
        id,owner_key,quest_id,agent_id,request_id,scenario,status,scope
      ) VALUES(
        ${foreignRunId},${owner},${quest.id},${agent.id},${crypto.randomUUID()},'draft','running',${sql.json({})}
      )`;
      expect(
        (await request.get(`/api/quests/${foreignQuestId}`)).status(),
      ).toBe(404);
      const ownerSafe = await request.post("/api/portfolio/batch", {
        data: {
          requestId: crypto.randomUUID(),
          operations: [
            {
              kind: "quest",
              id: quest.id,
              version: quest.version,
              patch: { status: "in_progress" },
            },
          ],
        },
      });
      expect(ownerSafe.status()).toBe(200);
      const ownerSafeBody = await ownerSafe.json();
      expect(ownerSafeBody.outcome).toBe("applied");
      const ownerSafeVersion = ownerSafeBody.applied[0].version as number;
      const response = await request.post("/api/portfolio/batch", {
        data: {
          requestId: foreignBatchId,
          operations: [
            {
              kind: "quest",
              id: quest.id,
              version: ownerSafeVersion,
              patch: { priority: 4 },
            },
            {
              kind: "quest",
              id: foreignQuestId,
              version: 1,
              patch: { priority: 4 },
            },
          ],
        },
      });
      expect(response.status()).toBe(404);
      const [saved] =
        await sql`SELECT priority,version FROM quests WHERE id=${quest.id}`;
      expect(saved).toEqual({ priority: 0, version: 2 });
      const [receipt] =
        await sql`SELECT 1 FROM portfolio_batch_receipts WHERE request_id=${foreignBatchId}`;
      expect(receipt).toBeUndefined();
    } finally {
      await sql`DELETE FROM quests WHERE id=${foreignQuestId} AND owner_key=${owner}`;
      await sql`DELETE FROM projects WHERE id=${foreignProjectId} AND owner_key=${owner}`;
      await removeFixtures(sql, {
        projects: [project.id],
        quests: [quest.id],
        runs: [foreignRunId],
      });
      await sql.end();
    }
  });

  test("partial conflicts commit accepted operations and exact replay is immutable", async ({
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const project = await createProject(request);
    const first = await createQuest(request, project.id);
    const second = await createQuest(request, project.id);
    const requestId = crypto.randomUUID();
    try {
      const changed = await request.patch(`/api/quests/${first.id}`, {
        data: { version: first.version, priority: 1 },
      });
      expect(changed.status()).toBe(200);
      const batch = {
        requestId,
        operations: [
          {
            kind: "quest",
            id: first.id,
            version: first.version,
            patch: { priority: 4 },
          },
          {
            kind: "quest",
            id: second.id,
            version: second.version,
            patch: { priority: 3 },
          },
        ],
      };
      const response = await request.post("/api/portfolio/batch", {
        data: batch,
      });
      expect(response.status()).toBe(200);
      const body = await response.json();
      expect(body.outcome).toBe("partial");
      expect(body.applied).toEqual([
        { kind: "quest", id: second.id, version: 2 },
      ]);
      expect(body.conflicts[0].reason).toBe("stale");
      const replay = await request.post("/api/portfolio/batch", {
        data: batch,
      });
      expect(replay.status()).toBe(200);
      expect(await replay.json()).toEqual({ ...body, replayed: true });
      const [events] =
        await sql`SELECT count(*)::int AS count FROM project_events WHERE project_id=${project.id} AND event_type='portfolio_batch_applied'`;
      expect(events.count).toBe(1);
    } finally {
      await removeFixtures(sql, {
        projects: [project.id],
        quests: [first.id, second.id],
      });
      await sql.end();
    }
  });

  test("standalone history survives project relinking and all-conflict replay stores only the receipt", async ({
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const project = await createProject(request);
    const standalone = await createQuest(request, null);
    const other = await createQuest(request, project.id);
    const staleRequestId = crypto.randomUUID();
    try {
      const linked = await request.patch(`/api/quests/${standalone.id}`, {
        data: { version: standalone.version, projectId: project.id },
      });
      expect(linked.status()).toBe(200);
      const detached = await request.patch(`/api/quests/${standalone.id}`, {
        data: { version: (await linked.json()).quest.version, projectId: null },
      });
      expect(detached.status()).toBe(200);
      const history =
        await sql`SELECT sequence,event_type FROM quest_events WHERE quest_id=${standalone.id} ORDER BY sequence`;
      expect(
        history.map((row) => [Number(row.sequence), row.event_type]),
      ).toEqual([
        [1, "quest_created"],
        [2, "quest_project_linked"],
        [3, "quest_project_unlinked"],
      ]);
      const allConflict = await request.post("/api/portfolio/batch", {
        data: {
          requestId: staleRequestId,
          operations: [
            {
              kind: "quest",
              id: other.id,
              version: 99,
              patch: { priority: 4 },
            },
          ],
        },
      });
      expect(allConflict.status()).toBe(409);
      const conflictBody = await allConflict.json();
      expect(conflictBody.outcome).toBe("conflict");
      const replay = await request.post("/api/portfolio/batch", {
        data: {
          requestId: staleRequestId,
          operations: [
            {
              kind: "quest",
              id: other.id,
              version: 99,
              patch: { priority: 4 },
            },
          ],
        },
      });
      expect(replay.status()).toBe(409);
      expect(await replay.json()).toEqual({ ...conflictBody, replayed: true });
      const [saved] =
        await sql`SELECT priority,version FROM quests WHERE id=${other.id}`;
      expect(saved).toEqual({ priority: 0, version: 1 });
    } finally {
      await removeFixtures(sql, {
        projects: [project.id],
        quests: [standalone.id, other.id],
      });
      await sql.end();
    }
  });
});
