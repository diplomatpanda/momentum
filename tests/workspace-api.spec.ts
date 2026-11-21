import { expect, test, type APIRequestContext } from "@playwright/test";

function localOnly(baseURL: string | undefined) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(
    new URL(baseURL ?? "http://127.0.0.1").hostname,
  );
}

async function archive(
  request: APIRequestContext,
  project: { id: string; version: number },
) {
  await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
}

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !localOnly(baseURL),
    "Workspace mutation tests require a disposable local database.",
  );
});

test("request IDs replay the same project and quest after edits", async ({
  request,
}) => {
  const projectRequestId = crypto.randomUUID();
  const created = await request.post("/api/projects", {
    data: { requestId: projectRequestId, name: "Original project" },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()).project;
  try {
    const edited = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, name: "Edited project" },
    });
    expect(edited.ok()).toBeTruthy();
    const replay = await request.post("/api/projects", {
      data: { requestId: projectRequestId, name: "Original project" },
    });
    expect(replay.ok()).toBeTruthy();
    expect((await replay.json()).project).toMatchObject({
      id: project.id,
      name: "Edited project",
    });

    const questRequestId = crypto.randomUUID();
    const questResponse = await request.post("/api/quests", {
      data: {
        requestId: questRequestId,
        title: "Original quest",
        projectId: project.id,
      },
    });
    expect(questResponse.status()).toBe(201);
    const quest = (await questResponse.json()).quest;
    const moved = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: quest.version, title: "Edited quest" },
    });
    expect(moved.ok()).toBeTruthy();
    const questReplay = await request.post("/api/quests", {
      data: {
        requestId: questRequestId,
        title: "Original quest",
        projectId: project.id,
      },
    });
    expect(questReplay.ok()).toBeTruthy();
    expect((await questReplay.json()).quest).toMatchObject({
      id: quest.id,
      title: "Edited quest",
    });
  } finally {
    const latest = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project;
    await archive(request, latest);
  }
});

test("serializes simultaneous milestone creation and preserves stale-write conflicts", async ({
  request,
}) => {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name: "Concurrent project" },
  });
  const project = (await response.json()).project;
  try {
    const results = await Promise.all(
      [0, 1, 2].map((index) =>
        request.post(`/api/projects/${project.id}/milestones`, {
          data: { requestId: crypto.randomUUID(), title: `Milestone ${index}` },
        }),
      ),
    );
    expect(results.every((result) => result.status() === 201)).toBeTruthy();
    const view = await (
      await request.get(`/api/projects/${project.id}`)
    ).json();
    expect(
      view.milestones.map((item: { position: number }) => item.position),
    ).toEqual([0, 1, 2]);

    const first = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, description: "newer" },
    });
    expect(first.ok()).toBeTruthy();
    const stale = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, description: "stale" },
    });
    expect(stale.status()).toBe(409);
    expect(
      (await (await request.get(`/api/projects/${project.id}`)).json()).project
        .description,
    ).toBe("newer");
  } finally {
    const latest = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project;
    await archive(request, latest);
  }
});

test("rejects cross-origin workspace writes", async ({ request }) => {
  const response = await request.post("/api/projects", {
    headers: { origin: "http://evil.example", "sec-fetch-site": "cross-site" },
    data: { requestId: crypto.randomUUID(), name: "Should not exist" },
  });
  expect(response.status()).toBe(403);
});

test("archives and restores a project while retaining its direct children", async ({
  request,
}) => {
  const created = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name: "Archive test" },
  });
  const project = (await created.json()).project;
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: "Retained quest",
      projectId: project.id,
    },
  });
  const quest = (await questResponse.json()).quest;
  try {
    const archived = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "archived" },
    });
    expect(archived.ok()).toBeTruthy();
    const blocked = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: quest.version, title: "No edit while archived" },
    });
    expect(blocked.status()).toBe(409);
    const archivedProject = (await archived.json()).project;
    const restored = await request.patch(`/api/projects/${project.id}`, {
      data: { version: archivedProject.version, action: "restore" },
    });
    expect(restored.ok()).toBeTruthy();
    expect(
      (await (await request.get(`/api/quests/${quest.id}`)).json()).quest.title,
    ).toBe("Retained quest");
  } finally {
    const latest = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project;
    if (latest.state !== "archived") await archive(request, latest);
  }
});
