import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

function fixtureReady(
  baseURL: string | undefined,
  testInfo: { project: { name: string } },
) {
  return (
    testInfo.project.name === "desktop" &&
    isLocalTestTarget(baseURL) &&
    process.env.MOMENTUM_WORKER_TEST === "1" &&
    process.env.TEST_DATABASE_URL &&
    process.env.TEST_DATABASE_URL === process.env.DATABASE_URL
  );
}

test("prior runtime fences an active Movement row before processing a known quest", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable database with 0018 manually applied and equal TEST_DATABASE_URL/DATABASE_URL.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const [schema] =
    await sql`SELECT to_regclass('assistant_requests') AS assistant_table`;
  test.skip(
    !schema.assistant_table,
    "Apply additive M17 migration 0018 for the compatibility fixture.",
  );
  const [movement] =
    await sql`SELECT id FROM agents WHERE template_id='movement'`;
  const assistantId = crypto.randomUUID();
  const unsupportedRunId = crypto.randomUUID();
  const unsupportedRequestId = crypto.randomUUID();
  await sql`INSERT INTO assistant_requests(id,request_id,question,scope,fingerprint,destination)
    VALUES(${assistantId},${crypto.randomUUID()},'Compatibility fixture','{}'::jsonb,${"a".repeat(64)},'mock')`;
  await sql`INSERT INTO agent_runs(id,assistant_request_id,agent_id,request_id,run_kind,scenario,scope,status,adapter_id,next_step_at)
    VALUES(${unsupportedRunId},${assistantId},${movement.id},${unsupportedRequestId},'assistant_guide','draft','{}'::jsonb,'running', 'mock', now())`;
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Compat ${crypto.randomUUID()}`,
    },
  });
  const project = (await projectResponse.json()).project as { id: string };
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: "Known compatibility quest",
      projectId: project.id,
    },
  });
  const quest = (await questResponse.json()).quest as {
    id: string;
    version: number;
  };
  try {
    const optionsResponse = await request.get(`/api/quests/${quest.id}/runs`);
    const options = (await optionsResponse.json()).options as {
      agents: { id: string; version: number; capabilityIds: string[] }[];
      quest: { version: number };
    };
    const agent = options.agents.find((candidate) =>
      candidate.capabilityIds.includes("write_draft"),
    );
    expect(agent).toBeTruthy();
    const assignment = {
      requestId: crypto.randomUUID(),
      questVersion: options.quest.version,
      agentId: agent!.id,
      agentVersion: agent!.version,
      harnessId: "mock",
      goal: "Process the known quest.",
      includeQuestNotes: false,
      items: [],
      capabilityIds: ["write_draft"],
      scenario: "draft",
    };
    const preflight = await (
      await request.post(`/api/quests/${quest.id}/runs/preflight`, {
        data: assignment,
      })
    ).json();
    const submitted = await request.post(`/api/quests/${quest.id}/runs`, {
      data: {
        ...assignment,
        preflightFingerprint: preflight.preflight.fingerprint,
      },
    });
    expect(submitted.status()).toBe(201);
    const knownRun = (await submitted.json()).run as { id: string };
    const [blockedKnownRun] =
      await sql`SELECT status,next_step,version FROM agent_runs WHERE id=${knownRun.id}`;
    expect(blockedKnownRun).toMatchObject({
      status: "queued",
      next_step: 0,
      version: 1,
    });
    const [unsupportedActive] =
      await sql`SELECT status,next_step,version,cleanup_pending FROM agent_runs WHERE id=${unsupportedRunId}`;
    expect(unsupportedActive).toMatchObject({
      status: "running",
      next_step: 0,
      version: 1,
      cleanup_pending: false,
    });
    await sql`UPDATE agent_runs
      SET status='cancelled',finished_at=now(),next_step_at=now(),updated_at=now()
      WHERE id=${unsupportedRunId}`;
    await expect
      .poll(
        async () =>
          (await (await request.get(`/api/runs/${knownRun.id}`)).json()).run
            .status,
        { timeout: 15000 },
      )
      .toBe("completed");
    const [unsupported] =
      await sql`SELECT status,next_step,version FROM agent_runs WHERE id=${unsupportedRunId}`;
    expect(unsupported).toMatchObject({
      status: "cancelled",
      next_step: 0,
      version: 1,
    });
    const retained = await request.get(`/api/runs/${unsupportedRunId}`);
    expect(retained.status()).toBe(200);
    expect((await retained.json()).unsupported).toBe(true);
    for (const action of ["cancel", "accept"] as const) {
      const decision = await request.post(
        `/api/runs/${unsupportedRunId}/commands`,
        {
          data: { action, requestId: crypto.randomUUID(), version: 1 },
        },
      );
      expect(decision.status()).toBe(404);
    }
    const retry = await request.post(`/api/runs/${unsupportedRunId}/commands`, {
      data: {
        action: "retry",
        requestId: crypto.randomUUID(),
        version: 1,
        assignment: {
          requestId: crypto.randomUUID(),
          questVersion: 1,
          agentId: movement.id,
          agentVersion: 1,
          harnessId: "mock",
          goal: "Unsupported retry",
          includeQuestNotes: false,
          items: [],
          capabilityIds: ["write_draft"],
          scenario: "draft",
        },
      },
    });
    expect(retry.status()).toBe(404);
    const [unchanged] =
      await sql`SELECT status,next_step,version FROM agent_runs WHERE id=${unsupportedRunId}`;
    expect(unchanged).toMatchObject({
      status: "cancelled",
      next_step: 0,
      version: 1,
    });
    const crew = await request.get("/api/crew");
    const agents = (await crew.json()).agents as { templateId: string }[];
    expect(agents).toHaveLength(5);
    expect(
      agents.some(({ templateId }) => templateId === "movement"),
    ).toBeFalsy();
  } finally {
    await sql`DELETE FROM assistant_requests WHERE id=${assistantId}`;
    await sql`DELETE FROM projects WHERE id=${project.id}`;
    await sql.end();
  }
});
