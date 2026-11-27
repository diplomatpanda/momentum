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
      eventsSinceCheckpoint: [],
      activeRun: null,
    });
  } finally {
    await archiveProject(request, project);
  }
});

test("returns project activity recorded after the saved checkpoint", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M12 checkpoint activity ${crypto.randomUUID()}`,
  );
  try {
    const saved = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Keep the first draft.",
          nextAction: "Review the next source.",
        },
      },
    });
    expect(saved.ok()).toBeTruthy();
    const current = (await saved.json()).project as Project;
    const quest = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        projectId: project.id,
        title: "Source review after checkpoint",
      },
    });
    expect(quest.status()).toBe(201);
    const overview = (await (
      await request.get(`/api/projects/${project.id}`)
    ).json()) as ProjectOverview;
    expect(overview.eventsSinceCheckpoint).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "quest_created" }),
      ]),
    );
    expect(overview.project.version).toBeGreaterThan(current.version);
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

test("shows milestone progress and canonical Library links on an archived project", async ({
  page,
  request,
}) => {
  const project = await createProject(
    request,
    `M12 context ${crypto.randomUUID()}`,
  );
  const sourceResponse = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: "Canonical project source",
    },
  });
  expect(sourceResponse.status()).toBe(201);
  const source = (await sourceResponse.json()).item as {
    id: string;
    version: number;
  };
  try {
    const firstResponse = await request.post(
      `/api/projects/${project.id}/milestones`,
      { data: { requestId: crypto.randomUUID(), title: "Finished context" } },
    );
    const secondResponse = await request.post(
      `/api/projects/${project.id}/milestones`,
      { data: { requestId: crypto.randomUUID(), title: "Open context" } },
    );
    expect(firstResponse.status()).toBe(201);
    expect(secondResponse.status()).toBe(201);
    const first = (await firstResponse.json()).milestone as {
      id: string;
      version: number;
    };
    expect(
      (
        await request.patch(
          `/api/projects/${project.id}/milestones/${first.id}`,
          { data: { version: first.version, completed: true } },
        )
      ).ok(),
    ).toBeTruthy();
    expect(
      (
        await request.post("/api/workspace-links", {
          data: {
            kind: "project",
            destinationId: project.id,
            itemId: source.id,
          },
        })
      ).ok(),
    ).toBeTruthy();
    const archived = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "archived" },
    });
    expect(archived.ok()).toBeTruthy();

    await page.goto(`/quests/projects/${project.id}`);
    const milestones = page.getByRole("region", { name: "Milestones" });
    await expect(milestones.getByRole("status")).toHaveText("1 of 2 complete");
    await expect(milestones.getByText("Finished context")).toBeVisible();
    await expect(
      milestones.getByText("Complete", { exact: true }),
    ).toBeVisible();
    await expect(milestones.getByText("Open context")).toBeVisible();
    await expect(milestones.getByText("Open", { exact: true })).toBeVisible();
    await expect(
      milestones.getByRole("button", { name: "Add milestone" }),
    ).toHaveCount(0);
    await expect(
      milestones.locator("input[type=checkbox]").first(),
    ).toBeDisabled();

    const library = page.getByRole("region", { name: "Library" });
    const sourceLink = library.getByRole("link", {
      name: "Canonical project source",
    });
    await expect(sourceLink).toHaveAttribute("href", `/library/${source.id}`);
    await expect(
      library.getByRole("button", { name: /Remove link/ }),
    ).toHaveCount(0);
    await sourceLink.click();
    await expect(page).toHaveURL(new RegExp(`/library/${source.id}$`));
  } finally {
    await request.patch(`/api/library/${source.id}`, {
      data: { version: source.version, status: "archived" },
    });
    await archiveProject(request, project);
  }
});

test("pauses with a checkpoint and retains the intended quest after the queue changes", async ({
  page,
  request,
}) => {
  const project = await createProject(
    request,
    "Delayed return " + crypto.randomUUID(),
  );
  const endpoint = `/api/projects/${project.id}`;
  async function createQuest(title: string) {
    const response = await request.post("/api/quests", {
      data: { projectId: project.id, title, requestId: crypto.randomUUID() },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).quest as Quest;
  }
  try {
    const saved = await createQuest("Compare the sources");
    const paused = await request.patch(endpoint, {
      data: {
        version: project.version,
        state: "paused",
        resumeQuestId: saved.id,
        checkpoint: {
          lastDecision: "Use the source list",
          nextAction: "Compare references",
        },
      },
    });
    expect(paused.status()).toBe(200);
    const current = (await paused.json()).project as Project;
    expect(current.resumeQuestId).toBe(saved.id);
    expect(current.checkpoint?.lastDecision).toBe("Use the source list");
    const stale = await request.patch(endpoint, {
      data: {
        version: project.version,
        state: "paused",
        resumeQuestId: null,
      },
    });
    expect(stale.status()).toBe(409);
    const { events } = (await (
      await request.get(endpoint)
    ).json()) as ProjectOverview;
    expect(events.map(({ type }) => type)).toEqual(
      expect.arrayContaining(["checkpoint_saved", "project_state_changed"]),
    );
    let suggested: Quest | undefined;
    for (let i = 0; i < 6; i++)
      suggested = await createQuest("New ready quest " + i);
    const overview = (await (
      await request.get(endpoint)
    ).json()) as ProjectOverview;
    expect(overview.resumeQuest?.id).toBe(saved.id);
    expect(overview.nextQuest?.id).toBe(suggested!.id);
    expect(overview.activityCursor).toBeTruthy();
    await page.goto(`/quests/projects/${project.id}`);
    await expect(
      page.getByRole("link", { name: saved.title }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: suggested!.title }).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "More activity" }).click();
    await expect(
      page.getByRole("button", { name: "More activity" }),
    ).toBeHidden();
    const blocked = await request.patch(`/api/quests/${saved.id}`, {
      data: {
        version: saved.version,
        blockedReason: "Waiting for the original",
      },
    });
    expect(blocked.status()).toBe(200);
    const latest = (await (
      await request.get(endpoint)
    ).json()) as ProjectOverview;
    expect(latest.resumeQuest).toMatchObject({
      id: saved.id,
      reason: "Blocked",
    });
  } finally {
    await archiveProject(request, project);
  }
});
