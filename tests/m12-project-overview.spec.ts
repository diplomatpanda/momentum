import { isLocalTestTarget } from "./local-test-target";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Project, ProjectOverview, Quest } from "../lib/workspace";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const current = (
    await (await request.get(`/api/projects/${project.id}`)).json()
  ).project as Project;
  if (current.state !== "archived") {
    await request.patch(`/api/projects/${project.id}`, {
      data: { version: current.version, state: "archived" },
    });
  }
}

test("returns the empty project overview contract", async ({ request }) => {
  const project = await createProject(
    request,
    `M12 empty ${crypto.randomUUID()}`,
  );
  try {
    const response = await request.get(`/api/projects/${project.id}`);
    expect(response.ok()).toBeTruthy();
    expect(response.headers()["cache-control"]).toContain("no-store");
    const overview = (await response.json()) as ProjectOverview;
    expect(overview).toMatchObject({
      project: { id: project.id },
      milestones: [],
      quests: [],
      events: [],
      milestoneProgress: { completed: 0, total: 0 },
      nextQuest: null,
      linkedSources: [],
    });
  } finally {
    await archiveProject(request, project);
  }
});

test("ranks the next quest and excludes blocked quest states", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M12 next ${crypto.randomUUID()}`,
  );
  try {
    const create = async (title: string, blockedReason?: string) => {
      const response = await request.post("/api/quests", {
        data: {
          requestId: crypto.randomUUID(),
          title,
          projectId: project.id,
          blockedReason,
        },
      });
      expect(response.status()).toBe(201);
      return (await response.json()).quest as Quest;
    };
    const ready = await create("Ready candidate");
    const inProgress = await create("In progress candidate");
    const moved = await request.patch(`/api/quests/${inProgress.id}`, {
      data: { version: inProgress.version, status: "in_progress" },
    });
    expect(moved.ok()).toBeTruthy();
    const { quest: active } = (await moved.json()) as { quest: Quest };
    await create("Blocked candidate", "Waiting for a source");

    async function read() {
      return (await (
        await request.get(`/api/projects/${project.id}`)
      ).json()) as ProjectOverview;
    }
    expect((await read()).nextQuest).toEqual({
      id: inProgress.id,
      title: "In progress candidate",
      status: "in_progress",
    });
    expect(
      (
        await request.patch(`/api/quests/${active.id}`, {
          data: {
            version: active.version,
            blockedReason: "Waiting for confirmation",
          },
        })
      ).ok(),
    ).toBeTruthy();
    expect((await read()).nextQuest?.id).toBe(ready.id);
    expect(
      (
        await request.patch(`/api/quests/${ready.id}`, {
          data: { version: ready.version, blockedReason: "Waiting for review" },
        })
      ).ok(),
    ).toBeTruthy();
    expect((await read()).nextQuest).toBeNull();
  } finally {
    await archiveProject(request, project);
  }
});

test("includes completed milestone progress and direct sources in stored order", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M12 sources ${crypto.randomUUID()}`,
  );
  const sources: { id: string; version: number }[] = [];
  try {
    const firstMilestone = await request.post(
      `/api/projects/${project.id}/milestones`,
      { data: { requestId: crypto.randomUUID(), title: "First milestone" } },
    );
    const secondMilestone = await request.post(
      `/api/projects/${project.id}/milestones`,
      { data: { requestId: crypto.randomUUID(), title: "Second milestone" } },
    );
    expect(firstMilestone.status()).toBe(201);
    expect(secondMilestone.status()).toBe(201);
    const first = (await firstMilestone.json()).milestone;
    await request.patch(`/api/projects/${project.id}/milestones/${first.id}`, {
      data: { version: first.version, completed: true },
    });
    for (const text of ["First direct source", "Second direct source"]) {
      const capture = await request.post("/api/library", {
        data: { requestId: crypto.randomUUID(), text },
      });
      expect(capture.status()).toBe(201);
      const item = (await capture.json()).item;
      sources.push(item);
      const linked = await request.post("/api/workspace-links", {
        data: {
          kind: "project",
          destinationId: project.id,
          itemId: item.id,
        },
      });
      expect(linked.ok()).toBeTruthy();
    }
    const overview = (await (
      await request.get(`/api/projects/${project.id}`)
    ).json()) as ProjectOverview;
    const expectedSources = (
      await (
        await request.get(
          `/api/workspace-links?kind=project&destinationId=${project.id}`,
        )
      ).json()
    ).items;
    expect(overview.milestoneProgress).toEqual({ completed: 1, total: 2 });
    expect(overview.linkedSources).toEqual(expectedSources);
    expect(overview.linkedSources?.map((item) => item.id).sort()).toEqual(
      sources.map(({ id }) => id).sort(),
    );
  } finally {
    for (const { id, version } of sources) {
      await request.patch(`/api/library/${id}`, {
        data: { version, status: "archived" },
      });
    }
    await archiveProject(request, project);
  }
});

test("sets next quest to null for archived projects and keeps overview fields", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M12 archive ${crypto.randomUUID()}`,
  );
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: "Archived candidate",
      projectId: project.id,
    },
  });
  expect(questResponse.status()).toBe(201);
  try {
    const archived = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "archived" },
    });
    expect(archived.ok()).toBeTruthy();
    const overview = (await (
      await request.get(`/api/projects/${project.id}`)
    ).json()) as ProjectOverview;
    expect(overview.project.state).toBe("archived");
    expect(overview.nextQuest).toBeNull();
    expect(overview.milestoneProgress).toEqual({ completed: 0, total: 0 });
  } finally {
    await archiveProject(request, project);
  }
});
