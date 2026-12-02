import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";
import { OPENCODE_GO_MODEL } from "../lib/harness";

test("preflight returns a stable server-owned assignment read model", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use an isolated local database.",
  );

  // The endpoint only needs a server-owned heartbeat. Keep this fixture
  // synthetic and disposable; no real OpenCode service or worker is needed.
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const generalist = {
    id: "generalist",
    model: OPENCODE_GO_MODEL,
    version: "1.19.3",
    fingerprint: "a".repeat(64),
  };
  await sql`INSERT INTO worker_heartbeat(id, checked_at, harnesses)
    VALUES (1, now() + interval '30 seconds', ${sql.json([
      {
        id: "opencode-go",
        name: "OpenCode Go",
        simulated: false,
        capabilities: ["read_library", "write_draft"],
        features: {
          continuation: false,
          toolApprovals: false,
          simulatedApproval: false,
        },
        available: true,
        model: OPENCODE_GO_MODEL,
        version: generalist.version,
        generalist,
      },
    ])})
    ON CONFLICT (id) DO UPDATE
      SET checked_at = EXCLUDED.checked_at, harnesses = EXCLUDED.harnesses`;

  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Preflight ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as {
    id: string;
  };
  try {
    const questResponse = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        title: "Preflight fixture quest",
        notes: "A bounded fixture for assignment review.",
        projectId: project.id,
      },
    });
    expect(questResponse.status()).toBe(201);
    const quest = (await questResponse.json()).quest as {
      id: string;
      version: number;
    };
    const runsResponse = await request.get(`/api/quests/${quest.id}/runs`);
    expect(runsResponse.ok()).toBeTruthy();
    const options = (await runsResponse.json()).options as {
      workerAvailable: boolean;
      quest: { version: number };
      generalist?: { id: string; model: string; version: string };
    };
    expect(options.workerAvailable).toBe(true);
    expect(options.generalist).toMatchObject({
      id: "generalist",
      model: OPENCODE_GO_MODEL,
      version: generalist.version,
    });
    const body = {
      requestId: crypto.randomUUID(),
      questVersion: options.quest.version,
      selection: "generalist",
      goal: "Draft a short fixture result.",
    } as const;
    const first = await request.post(`/api/quests/${quest.id}/runs/preflight`, {
      data: body,
    });
    expect(first.status()).toBe(200);
    const firstBody = (await first.json()) as {
      preflight: {
        fingerprint: string;
        quest: { id: string; version: number; notes: string };
        companion: { id: string; name: string; equippedCapabilities: string[] };
        permissions: { effective: string[] };
        sources: unknown[];
        contextNotices?: string[];
        limits: { estimatedBytes: number; maxBytes: number };
        scope: {
          goal: string;
          items: unknown[];
          questNotes: string | null;
          assignmentContext?: { project?: { id: string } };
        };
      };
    };
    expect(firstBody.preflight.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(firstBody.preflight.quest).toMatchObject({
      id: quest.id,
      version: quest.version,
      notes: "A bounded fixture for assignment review.",
    });
    expect(firstBody.preflight.companion.name).toBe("Generalist");
    expect(firstBody.preflight.permissions.effective).toContain("write_draft");
    expect(firstBody.preflight.sources).toEqual([]);
    expect(firstBody.preflight.scope).toMatchObject({
      goal: body.goal,
      items: [],
      questNotes: "A bounded fixture for assignment review.",
    });
    expect(firstBody.preflight.scope.assignmentContext?.project?.id).toBe(
      project.id,
    );
    expect(firstBody.preflight.limits.estimatedBytes).toBeLessThanOrEqual(
      firstBody.preflight.limits.maxBytes,
    );

    const missingConfirmation = await request.post(
      `/api/quests/${quest.id}/runs`,
      { data: body },
    );
    expect(missingConfirmation.status()).toBe(409);

    const confirmedBody = {
      ...body,
      preflightFingerprint: firstBody.preflight.fingerprint,
    };
    const tampered = await request.post(`/api/quests/${quest.id}/runs`, {
      data: { ...confirmedBody, goal: "A different goal after preview" },
    });
    expect(tampered.status()).toBe(409);

    const replay = await request.post(
      `/api/quests/${quest.id}/runs/preflight`,
      {
        data: body,
      },
    );
    expect(replay.status()).toBe(200);
    expect((await replay.json()).preflight.fingerprint).toBe(
      firstBody.preflight.fingerprint,
    );
    for (const { change, status } of [
      { change: { questVersion: body.questVersion + 1 }, status: 409 },
      { change: { agentId: crypto.randomUUID() }, status: 400 },
      { change: { harnessId: "mock" }, status: 400 },
      { change: { capabilityIds: ["write_draft"] }, status: 400 },
      { change: { workflowPromptKey: "weekly-closeout" }, status: 400 },
      { change: { items: [] }, status: 409 },
    ]) {
      const denied = await request.post(
        `/api/quests/${quest.id}/runs/preflight`,
        {
          data: { ...body, ...change },
        },
      );
      expect(denied.status()).toBe(status);
    }
    const after = await request.get(`/api/quests/${quest.id}/runs`);
    expect((await after.json()).runs).toEqual([]);

    const [committed, duplicate] = await Promise.all([
      request.post(`/api/quests/${quest.id}/runs`, {
        data: confirmedBody,
      }),
      request.post(`/api/quests/${quest.id}/runs`, { data: confirmedBody }),
    ]);
    expect([committed.status(), duplicate.status()].sort()).toEqual([200, 201]);
    const { run } = await committed.json();
    expect((await duplicate.json()).run.id).toBe(run.id);
    const detail = await request.get(`/api/runs/${run.id}`);
    expect((await detail.json()).run.scope).toMatchObject({
      goal: body.goal,
      acceptedPreflight: {
        fingerprint: confirmedBody.preflightFingerprint,
        questVersion: quest.version,
        harnessId: "opencode-go",
      },
      generalist,
    });
    const reloaded = await request.post(`/api/quests/${quest.id}/runs`, {
      data: confirmedBody,
    });
    expect(reloaded.status()).toBe(200);
    expect((await reloaded.json()).run.id).toBe(run.id);
    for (const change of [
      { goal: "A different goal after assignment" },
      { includeQuestNotes: true },
      { questVersion: body.questVersion + 1 },
      { preflightFingerprint: undefined },
    ]) {
      const changedReplay = await request.post(`/api/quests/${quest.id}/runs`, {
        data: { ...confirmedBody, ...change },
      });
      expect(changedReplay.status()).toBe(409);
    }
    expect(
      (await (await request.get(`/api/quests/${quest.id}/runs`)).json()).runs,
    ).toHaveLength(1);
  } finally {
    const latest = await request.get(`/api/projects/${project.id}`);
    if (latest.ok()) {
      const current = (await latest.json()).project as {
        version: number;
        state: string;
      };
      if (current.state !== "archived")
        await request.patch(`/api/projects/${project.id}`, {
          data: { version: current.version, state: "archived" },
        });
    }
    await sql.end();
  }
});

test("quest decisions replay the exact command after the run advances", async ({
  baseURL,
  request,
}, testInfo) => {
  const url = process.env.TEST_DATABASE_URL;
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !url ||
      url !== process.env.DATABASE_URL,
    "Use an isolated local database.",
  );
  const sql = postgres(url!, { max: 1 });
  const questId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const command = {
    action: "discard",
    requestId: crypto.randomUUID(),
    version: 1,
    note: "Discard this fixture draft.",
  };
  try {
    const [agent] = await sql`SELECT id FROM agents WHERE template_id='scout'`;
    await sql`INSERT INTO quests (id,request_id,title,status,created_at,updated_at)
      VALUES (${questId},${crypto.randomUUID()},'Replay fixture','review',now(),now())`;
    await sql`INSERT INTO agent_runs (id,request_id,quest_id,agent_id,scenario,status,review_state)
      VALUES (${runId},${crypto.randomUUID()},${questId},${agent.id},'draft','completed','pending')`;
    const endpoint = `/api/runs/${runId}/commands`;
    const responses = await Promise.all([
      request.post(endpoint, { data: command }),
      request.post(endpoint, { data: command }),
    ]);
    for (const response of responses) {
      expect(response.status()).toBe(200);
      expect((await response.json()).run.id).toBe(runId);
    }
    const changed = await request.post(endpoint, {
      data: { ...command, note: "Keep this different instruction." },
    });
    expect(changed.status()).toBe(409);
    const receipts =
      await sql`SELECT payload FROM run_events WHERE request_id=${command.requestId}`;
    expect(receipts).toHaveLength(1);
    expect(receipts[0].payload.requestFingerprint).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    await sql`DELETE FROM quests WHERE id=${questId}`;
    await sql.end();
  }
});
