import { isLocalTestTarget } from "./local-test-target";
import { expect, test, type APIRequestContext } from "@playwright/test";

async function capture(request: APIRequestContext, text: string) {
  const response = await request.post("/api/library", {
    data: { text, requestId: crypto.randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item;
}
async function newProject(request: APIRequestContext) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Link project ${crypto.randomUUID()}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project;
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
    !isLocalTestTarget(baseURL),
    "Workspace mutation tests require a disposable local database.",
  );
});

test("links and unlinks a Library item while exposing destinations", async ({
  request,
}) => {
  const project = await newProject(request);
  const item = await capture(request, `Link source ${crypto.randomUUID()}`);
  try {
    const linked = await request.post("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: item.id },
    });
    expect(linked.status()).toBe(200);
    expect(
      (
        await (
          await request.get(`/api/workspace-links?itemId=${item.id}`)
        ).json()
      ).projects,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: project.id, archived: false }),
      ]),
    );
    const linkedView = await (
      await request.get(
        `/api/workspace-links?kind=project&destinationId=${project.id}`,
      )
    ).json();
    expect(linkedView.items).toEqual([
      expect.objectContaining({ id: item.id, status: "active" }),
    ]);
    const { quest: manual } = await (
      await request.post("/api/quests", {
        data: {
          title: "Manual quest reference",
          projectId: project.id,
          requestId: crypto.randomUUID(),
        },
      })
    ).json();
    const questLink = {
      kind: "quest",
      destinationId: manual.id,
      itemId: item.id,
    };
    expect(
      (await request.post("/api/workspace-links", { data: questLink })).ok(),
    ).toBeTruthy();
    const reverse = await (
      await request.get(`/api/workspace-links?itemId=${item.id}`)
    ).json();
    expect(reverse.quests).toEqual([
      expect.objectContaining({ id: manual.id, source: false }),
    ]);
    expect(
      (await request.delete("/api/workspace-links", { data: questLink })).ok(),
    ).toBeTruthy();
    const unlinked = await request.delete("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: item.id },
    });
    expect(unlinked.status()).toBe(200);
    expect(
      (
        await (
          await request.get(`/api/workspace-links?itemId=${item.id}`)
        ).json()
      ).projects.find((entry: { id: string }) => entry.id === project.id),
    ).toBeUndefined();
    const latest = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project;
    await archive(request, latest);
    const blocked = await request.post("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: item.id },
    });
    expect(blocked.status()).toBe(409);
  } finally {
    await request.patch(`/api/library/${item.id}`, {
      data: { version: item.version, status: "archived" },
    });
    const latest = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project;
    if (latest?.state !== "archived") await archive(request, latest);
  }
});

test("converts an active item once and preserves the canonical source", async ({
  request,
}) => {
  const project = await newProject(request);
  const item = await capture(request, `Convert source ${crypto.randomUUID()}`);
  try {
    const invalid = await request.post(`/api/library/${item.id}/quest`, {
      data: {
        title: "Changed note",
        projectId: project.id,
        passage: "This text was never saved.",
      },
    });
    expect(invalid.status()).toBe(409);
    const first = await request.post(`/api/library/${item.id}/quest`, {
      data: {
        title: "Converted quest",
        projectId: project.id,
        passage: "Convert source",
      },
    });
    expect(first.status()).toBe(201);
    const quest = (await first.json()).quest;
    expect(quest.notes).toBe("Convert source");
    const recent = await request.get(
      "/api/workspace-links?kind=quest&recent=true&destinationId=" + quest.id,
    );
    expect(recent.ok(), await recent.text()).toBeTruthy();
    expect((await recent.json()).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: item.id })]),
    );
    const repeated = await request.post(`/api/library/${item.id}/quest`, {
      data: { title: "Different title", projectId: null },
    });
    expect(repeated.status()).toBe(200);
    expect((await repeated.json()).quest).toMatchObject({
      id: quest.id,
      title: "Converted quest",
      sourceItemId: item.id,
    });
    const destinations = await (
      await request.get(`/api/workspace-links?itemId=${item.id}`)
    ).json();
    expect(destinations.quests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: quest.id, source: true }),
      ]),
    );
    const sourceLink = {
      kind: "quest",
      destinationId: quest.id,
      itemId: item.id,
    };
    expect(
      (await request.post("/api/workspace-links", { data: sourceLink })).ok(),
    ).toBeTruthy();
    const linked = await (
      await request.get(
        `/api/workspace-links?kind=quest&destinationId=${quest.id}`,
      )
    ).json();
    expect(linked.source.id).toBe(item.id);
    expect(linked.items).toEqual([]);
    expect(
      (
        await request.delete("/api/workspace-links", { data: sourceLink })
      ).status(),
    ).toBe(409);
    const detail = await (await request.get(`/api/quests/${quest.id}`)).json();
    expect(detail.quest.sourceItemId).toBe(item.id);
    const archived = await request.patch(`/api/library/${item.id}`, {
      data: { version: item.version, status: "archived" },
    });
    expect(archived.ok()).toBeTruthy();
    const existingArchived = await request.post(
      `/api/library/${item.id}/quest`,
      { data: { title: "Again" } },
    );
    expect(existingArchived.status()).toBe(200);
  } finally {
    const current = (
      await (await request.get(`/api/library/${item.id}`)).json()
    ).item;
    if (current.status === "active")
      await request.patch(`/api/library/${item.id}`, {
        data: { version: current.version, status: "archived" },
      });
    const latest = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project;
    if (latest?.state !== "archived") await archive(request, latest);
  }
});

test("concurrent conversion requests resolve to one quest", async ({
  request,
}) => {
  const project = await newProject(request);
  const item = await capture(
    request,
    `Concurrent conversion ${crypto.randomUUID()}`,
  );
  try {
    const responses = await Promise.all(
      [0, 1].map((index) =>
        request.post(`/api/library/${item.id}/quest`, {
          data: { title: `Quest ${index}`, projectId: project.id },
        }),
      ),
    );
    expect(responses.map((response) => response.status()).sort()).toEqual([
      200, 201,
    ]);
    const quests = await Promise.all(
      responses.map(async (response) => (await response.json()).quest),
    );
    expect(quests[0].id).toBe(quests[1].id);
  } finally {
    await archive(request, project);
    const current = (
      await (await request.get(`/api/library/${item.id}`)).json()
    ).item;
    if (current.status === "active")
      await request.patch(`/api/library/${item.id}`, {
        data: { version: current.version, status: "archived" },
      });
  }
});
