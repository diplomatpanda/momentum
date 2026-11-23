import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("preflight returns a stable server-owned assignment read model", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      process.env.MOMENTUM_WORKER_TEST !== "1",
    "Use a disposable local database and fixture worker.",
  );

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
      agents: { id: string; version: number; capabilityIds: string[] }[];
    };
    expect(options.workerAvailable).toBe(true);
    const agent = options.agents.find((entry) =>
      entry.capabilityIds.includes("write_draft"),
    );
    expect(agent).toBeTruthy();
    const body = {
      requestId: crypto.randomUUID(),
      questVersion: options.quest.version,
      agentId: agent!.id,
      agentVersion: agent!.version,
      harnessId: "mock",
      goal: "Draft a short fixture result.",
      includeQuestNotes: false,
      items: [],
      capabilityIds: ["write_draft"],
      scenario: "draft",
    } as const;
    const first = await request.post(`/api/quests/${quest.id}/runs/preflight`, {
      data: body,
    });
    expect(first.status()).toBe(200);
    const firstBody = (await first.json()) as {
      preflight: {
        fingerprint: string;
        quest: { id: string; version: number; notes: string };
        companion: { id: string; equippedCapabilities: string[] };
        permissions: { effective: string[] };
        sources: unknown[];
        limits: { estimatedBytes: number; maxBytes: number };
        scope: { goal: string; items: unknown[]; questNotes: string | null };
      };
    };
    expect(firstBody.preflight.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(firstBody.preflight.quest).toMatchObject({
      id: quest.id,
      version: quest.version,
      notes: "",
    });
    expect(firstBody.preflight.companion.id).toBe(agent!.id);
    expect(firstBody.preflight.permissions.effective).toContain("write_draft");
    expect(firstBody.preflight.sources).toEqual([]);
    expect(firstBody.preflight.scope).toMatchObject({
      goal: body.goal,
      items: [],
      questNotes: null,
    });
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
    for (const invalid of [
      { questVersion: body.questVersion + 1 },
      { agentVersion: body.agentVersion + 1 },
      { capabilityIds: ["write_draft", "web_research"] },
      { harnessId: "unavailable-runner" },
    ]) {
      const denied = await request.post(
        `/api/quests/${quest.id}/runs/preflight`,
        {
          data: { ...body, ...invalid },
        },
      );
      expect(denied.status()).toBe(409);
    }
    const after = await request.get(`/api/quests/${quest.id}/runs`);
    expect((await after.json()).runs).toEqual([]);

    const committed = await request.post(`/api/quests/${quest.id}/runs`, {
      data: confirmedBody,
    });
    expect(committed.status()).toBe(201);
    const { run } = await committed.json();
    const detail = await request.get(`/api/runs/${run.id}`);
    expect((await detail.json()).run.scope).toMatchObject({
      goal: body.goal,
      acceptedPreflight: {
        fingerprint: confirmedBody.preflightFingerprint,
        questVersion: quest.version,
        harnessId: "mock",
      },
    });
    const reloaded = await request.post(`/api/quests/${quest.id}/runs`, {
      data: body,
    });
    expect(reloaded.status()).toBe(200);
    expect((await reloaded.json()).run.id).toBe(run.id);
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
  }
});
