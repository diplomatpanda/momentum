import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("Movement guide replays one request, cites selected evidence, and never writes workspace records", async ({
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
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      process.env.MOMENTUM_WORKER_TEST !== "1",
    "Use a disposable local database and fixture worker.",
  );
  const response = await request.get("/api/crew");
  expect(response.ok()).toBeTruthy();
  const agents = (await response.json()).agents as { templateId: string }[];
  expect(agents).toHaveLength(5);
  expect(agents.some((agent) => agent.templateId === "movement")).toBeFalsy();
});
