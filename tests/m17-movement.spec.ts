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

test("Movement runs cannot bind a request belonging to another owner", async ({
  baseURL,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable local database and the Movement fixture worker.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const requestId = crypto.randomUUID();
  const requestRowId = crypto.randomUUID();
  const owner = `fixture-${requestId}`;
  try {
    const [movement] =
      await sql`SELECT id FROM agents WHERE owner_key='local' AND template_id='movement'`;
    expect(movement).toBeTruthy();
    await sql`INSERT INTO assistant_requests(id,owner_key,request_id,question,fingerprint)
      VALUES(${requestRowId},${owner},${requestId},'Synthetic foreign-owner request',${"a".repeat(64)})`;
    await expect(
      sql`INSERT INTO agent_runs(id,owner_key,assistant_request_id,agent_id,request_id,run_kind,scenario,status)
        VALUES(${crypto.randomUUID()},'local',${requestRowId},${movement.id},${crypto.randomUUID()},'assistant_guide','draft','cancelled')`,
    ).rejects.toMatchObject({
      code: "23503",
      constraint_name: "agent_runs_assistant_owner_fk",
    });
  } finally {
    await sql`DELETE FROM assistant_requests WHERE id=${requestRowId} AND owner_key=${owner}`;
    await sql.end();
  }
});

test("Movement guide replays one request, cites selected evidence, and never writes workspace records", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable local database, fixture worker, and equal TEST_DATABASE_URL/DATABASE_URL.",
  );
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Movement ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as {
    id: string;
    version: number;
  };
  const checkpointResponse = await request.patch(
    `/api/projects/${project.id}`,
    {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Stopped after mapping the beds.",
          nextAction: "Review the spring planting notes.",
        },
      },
    },
  );
  expect(checkpointResponse.ok()).toBeTruthy();
  const checkpoint = (await checkpointResponse.json()).project as {
    version: number;
  };
  const libraryResponse = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: "Garden fact: beans prefer the sunny bed.",
      context: "Movement fixture",
    },
  });
  expect(libraryResponse.status()).toBe(201);
  const item = (await libraryResponse.json()).item as {
    id: string;
    version: number;
  };
  const beforeProject = await request.get(`/api/projects/${project.id}`);
  const beforeItem = await request.get(`/api/library/${item.id}`);
  const body = {
    requestId: crypto.randomUUID(),
    question: "Where did the garden plan stop?",
    sources: [
      {
        kind: "project_checkpoint",
        id: project.id,
        version: checkpoint.version,
      },
      { kind: "library", id: item.id, version: item.version },
    ],
  };
  try {
    const preflightResponse = await request.post(
      "/api/movement/guide/preflight",
      { data: body },
    );
    expect(preflightResponse.ok()).toBeTruthy();
    const preflight = (await preflightResponse.json()).preflight as {
      fingerprint: string;
    };
    const submitted = await request.post("/api/movement/guide", {
      data: { ...body, preflightFingerprint: preflight.fingerprint },
    });
    expect(submitted.status()).toBe(201);
    const run = (await submitted.json()).run as { id: string };
    const replay = await request.post("/api/movement/guide", {
      data: { ...body, preflightFingerprint: preflight.fingerprint },
    });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).run.id).toBe(run.id);
    await expect
      .poll(
        async () =>
          (await (await request.get(`/api/runs/${run.id}`)).json()).run.status,
        { timeout: 15000 },
      )
      .toBe("completed");
    const detail = await (await request.get(`/api/runs/${run.id}`)).json();
    expect(detail.artifact.body).toContain("Stopped after mapping the beds.");
    expect(detail.artifact.body).toContain("Source 1");
    const afterProject = await request.get(`/api/projects/${project.id}`);
    const afterItem = await request.get(`/api/library/${item.id}`);
    expect(await afterProject.json()).toEqual(await beforeProject.json());
    expect(await afterItem.json()).toEqual(await beforeItem.json());
    const accepted = await request.post(`/api/runs/${run.id}/commands`, {
      data: {
        action: "accept",
        requestId: crypto.randomUUID(),
        version: detail.run.version,
      },
    });
    expect(accepted.ok()).toBeTruthy();
    const history = await request.get("/api/movement/requests");
    expect(
      (await history.json()).requests.some(
        (entry: { runId: string }) => entry.runId === run.id,
      ),
    ).toBeTruthy();
    const selectedPage = await request.get(
      `/movement?request=${body.requestId}`,
    );
    expect(selectedPage.ok()).toBeTruthy();
    expect(await selectedPage.text()).toContain(body.question);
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
    const latestItem = await request.get(`/api/library/${item.id}`);
    if (latestItem.ok()) {
      const current = (await latestItem.json()).item as { version: number };
      await request.patch(`/api/library/${item.id}`, {
        data: { version: current.version, status: "archived" },
      });
    }
  }
});

test("Movement identity is not exposed as a companion", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable local database, fixture worker, and equal TEST_DATABASE_URL/DATABASE_URL.",
  );
  const response = await request.get("/api/crew");
  expect(response.ok()).toBeTruthy();
  const agents = (await response.json()).agents as { templateId: string }[];
  expect(agents).toHaveLength(5);
  expect(agents.some((agent) => agent.templateId === "movement")).toBeFalsy();
});

test("Movement fails closed when a selected Library source becomes stale before dispatch", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable local database, fixture worker, and equal TEST_DATABASE_URL/DATABASE_URL.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const itemResponse = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: "Stale Movement evidence",
      context: "fixture",
    },
  });
  const item = (await itemResponse.json()).item as {
    id: string;
    version: number;
  };
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Stale checkpoint ${crypto.randomUUID()}`,
    },
  });
  const project = (await projectResponse.json()).project as {
    id: string;
    version: number;
  };
  const checkpointResponse = await request.patch(
    `/api/projects/${project.id}`,
    {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Old decision",
          nextAction: "Old next action",
        },
      },
    },
  );
  const checkpoint = (await checkpointResponse.json()).project as {
    version: number;
  };
  const body = {
    requestId: crypto.randomUUID(),
    question: "Use only this selected evidence.",
    sources: [
      { kind: "library", id: item.id, version: item.version },
      {
        kind: "project_checkpoint",
        id: project.id,
        version: checkpoint.version,
      },
    ],
  };
  try {
    const preflight = await (
      await request.post("/api/movement/guide/preflight", { data: body })
    ).json();
    const submitted = await request.post("/api/movement/guide", {
      data: { ...body, preflightFingerprint: preflight.preflight.fingerprint },
    });
    expect(submitted.status()).toBe(201);
    const run = (await submitted.json()).run as { id: string };
    await sql`UPDATE agent_runs SET next_step_at=now()+interval '30 seconds' WHERE id=${run.id}`;
    await sql`UPDATE content_items SET body='Changed after preflight',version=version+1,updated_at=now() WHERE id=${item.id}`;
    await sql`UPDATE projects SET last_decision='Changed after preflight',version=version+1,updated_at=now() WHERE id=${project.id}`;
    await sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${run.id}`;
    await expect
      .poll(
        async () =>
          (await (await request.get(`/api/runs/${run.id}`)).json()).run.status,
        { timeout: 15000 },
      )
      .toBe("failed");
    const detail = await (await request.get(`/api/runs/${run.id}`)).json();
    expect(detail.artifact).toBeNull();
  } finally {
    await sql`DELETE FROM assistant_requests WHERE request_id=${body.requestId}`;
    await request.patch(`/api/library/${item.id}`, {
      data: { version: item.version + 1, status: "archived" },
    });
    await sql`DELETE FROM projects WHERE id=${project.id}`;
    await sql.end();
  }
});

test("Movement cancellation and cross-run command replay stay bounded", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable local database, fixture worker, and equal TEST_DATABASE_URL/DATABASE_URL.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const makeRun = async (question: string) => {
    const input = { requestId: crypto.randomUUID(), question, sources: [] };
    const preview = await (
      await request.post("/api/movement/guide/preflight", { data: input })
    ).json();
    const response = await request.post("/api/movement/guide", {
      data: { ...input, preflightFingerprint: preview.preflight.fingerprint },
    });
    expect(response.status()).toBe(201);
    const run = (await response.json()).run as { id: string };
    await sql`UPDATE agent_runs SET next_step_at=now()+interval '30 seconds' WHERE id=${run.id}`;
    return { input, run };
  };
  const first = await makeRun("Cancellation fixture");
  const second = await makeRun("Replay fixture");
  try {
    const firstDetail = await (
      await request.get(`/api/runs/${first.run.id}`)
    ).json();
    const cancelId = crypto.randomUUID();
    const cancelled = await request.post(`/api/runs/${first.run.id}/commands`, {
      data: {
        action: "cancel",
        requestId: cancelId,
        version: firstDetail.run.version,
      },
    });
    expect(cancelled.ok()).toBeTruthy();
    const replay = await request.post(`/api/runs/${first.run.id}/commands`, {
      data: {
        action: "cancel",
        requestId: cancelId,
        version: firstDetail.run.version,
      },
    });
    expect(replay.ok()).toBeTruthy();
    const crossRun = await request.post(`/api/runs/${second.run.id}/commands`, {
      data: {
        action: "cancel",
        requestId: cancelId,
        version: firstDetail.run.version,
      },
    });
    expect(crossRun.status()).toBe(409);
  } finally {
    await sql`DELETE FROM assistant_requests WHERE request_id IN (${first.input.requestId},${second.input.requestId})`;
    await sql.end();
  }
});

test("Movement cannot be assigned as a companion or edited through grants", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !fixtureReady(baseURL, testInfo),
    "Use a disposable local database, fixture worker, and equal TEST_DATABASE_URL/DATABASE_URL.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const [movement] =
    await sql`SELECT id,version FROM agents WHERE template_id='movement'`;
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Movement boundary ${crypto.randomUUID()}`,
    },
  });
  const project = (await projectResponse.json()).project as { id: string };
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: "Movement boundary quest",
      projectId: project.id,
    },
  });
  const quest = (await questResponse.json()).quest as {
    id: string;
    version: number;
  };
  try {
    const grant = await request.patch(`/api/crew/${movement.id}/grants`, {
      data: {
        capabilityId: "read_library",
        enabled: false,
        version: movement.version,
      },
    });
    expect(grant.status()).toBe(404);
    const assignment = await request.post(`/api/quests/${quest.id}/runs`, {
      data: {
        requestId: crypto.randomUUID(),
        questVersion: quest.version,
        agentId: movement.id,
        agentVersion: movement.version,
        harnessId: "mock",
        goal: "Should never start",
        includeQuestNotes: false,
        items: [],
        capabilityIds: ["write_draft"],
        scenario: "draft",
      },
    });
    expect(assignment.status()).toBe(409);
  } finally {
    await sql`DELETE FROM projects WHERE id=${project.id}`;
    await sql.end();
  }
});

test("Movement guide supports keyboard preview without randomUUID", async ({
  baseURL,
  page,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) || process.env.MOMENTUM_WORKER_TEST !== "1",
    "Use the local workspace fixture.",
  );
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      value: undefined,
      configurable: true,
    });
  });
  await page.route("**/api/movement/sources?mode=guide", (route) =>
    route.fulfill({ json: { sources: [], projects: [] } }),
  );
  await page.goto("/movement");
  const question = page.getByLabel("Question");
  await question.focus();
  await expect(question).toBeFocused();
  await question.fill("Where did the garden plan stop?");
  await expect(
    page.getByRole("button", { name: "Review scope" }),
  ).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(
    page.getByText("Advanced source IDs", { exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(
    page.getByLabel("Paste IDs when a saved record is not listed"),
  ).toBeFocused();
  const request = page.waitForRequest((pending) =>
    pending.url().endsWith("/api/movement/guide/preflight"),
  );
  await page.getByRole("button", { name: "Review scope" }).press("Enter");
  expect((await request).postDataJSON().requestId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  await expect(
    page.getByRole("heading", { name: "Scope preview" }),
  ).toBeVisible();
});
