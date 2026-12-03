import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Project, ProjectOverview, Quest } from "../lib/workspace";
import { isLocalTestTarget } from "./local-test-target";

async function readProject(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/projects/${id}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ProjectOverview;
}

async function archiveProject(request: APIRequestContext, project: Project) {
  if (project.state === "archived") return;
  const response = await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
  expect([200, 409]).toContain(response.status());
}

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createQuest(
  request: APIRequestContext,
  projectId: string,
  title: string,
  status: Quest["status"],
  blockedReason?: string,
) {
  const response = await request.post("/api/quests", {
    data: { requestId: crypto.randomUUID(), projectId, title, blockedReason },
  });
  expect(response.status()).toBe(201);
  const quest = (await response.json()).quest as Quest;
  if (status !== "ready") {
    const updated = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: quest.version, status },
    });
    expect(updated.ok()).toBeTruthy();
  }
  return quest;
}

test("persists checkpoints and resumes a paused project through the API", async ({
  baseURL,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const project = await createProject(
    request,
    `Continuity ${crypto.randomUUID()}`,
  );
  try {
    await createQuest(
      request,
      project.id,
      "Earlier task in progress",
      "in_progress",
    );
    const candidate = await createQuest(
      request,
      project.id,
      "Current task in progress",
      "in_progress",
    );
    await createQuest(request, project.id, "Latest ready task", "ready");
    await createQuest(
      request,
      project.id,
      "Blocked in progress",
      "in_progress",
      "Waiting on a reference",
    );
    await createQuest(request, project.id, "Needs review", "review");

    const checkpoint = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: project.version,
        resumeQuestId: candidate.id,
        checkpoint: {
          lastDecision: "Keep the first draft.",
          nextAction: "Compare two source links.",
        },
      },
    });
    expect(checkpoint.ok()).toBeTruthy();
    const saved = (await checkpoint.json()).project as Project;
    expect(saved.checkpoint).toMatchObject({
      lastDecision: "Keep the first draft.",
      nextAction: "Compare two source links.",
    });

    const pausedResponse = await request.patch(`/api/projects/${project.id}`, {
      data: { version: saved.version, state: "paused" },
    });
    expect(pausedResponse.ok()).toBeTruthy();
    const paused = await readProject(request, project.id);
    expect(paused.project.state).toBe("paused");
    expect(paused.project.checkpoint).toEqual(saved.checkpoint);
    expect(paused.resumeQuest?.id).toBe(candidate.id);

    const resumedResponse = await request.patch(`/api/projects/${project.id}`, {
      data: { version: paused.project.version, action: "resume" },
    });
    expect(resumedResponse.ok()).toBeTruthy();
    const resumed = await readProject(request, project.id);
    expect(resumed.project.state).toBe("active");
    expect(resumed.project.checkpoint).toEqual(saved.checkpoint);
    expect(
      resumed.events.filter(({ type }) => type === "project_resumed"),
    ).toHaveLength(1);
  } finally {
    await archiveProject(
      request,
      (await readProject(request, project.id)).project,
    );
  }
});

test("rejects a stale checkpoint without losing the newer API write", async ({
  baseURL,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const project = await createProject(
    request,
    `Checkpoint ${crypto.randomUUID()}`,
  );
  try {
    const savedResponse = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Use the saved outline",
          nextAction: "Check the saved reference",
        },
      },
    });
    expect(savedResponse.ok()).toBeTruthy();
    const saved = (await savedResponse.json()).project as Project;

    const stale = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Keep my stale draft",
          nextAction: "Find my stale reference",
        },
      },
    });
    expect(stale.status()).toBe(409);
    expect((await readProject(request, project.id)).project.checkpoint).toEqual(
      saved.checkpoint,
    );

    const retry = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: saved.version,
        checkpoint: {
          lastDecision: "Keep my retry draft",
          nextAction: "Find my retry reference",
        },
      },
    });
    expect(retry.ok()).toBeTruthy();
    const latest = await readProject(request, project.id);
    expect(latest.project.checkpoint).toMatchObject({
      lastDecision: "Keep my retry draft",
      nextAction: "Find my retry reference",
    });
    expect(
      latest.events.filter(({ type }) => type === "checkpoint_saved"),
    ).toHaveLength(2);
  } finally {
    await archiveProject(
      request,
      (await readProject(request, project.id)).project,
    );
  }
});

test("keeps checkpoint writes version-safe across archive and restore", async ({
  baseURL,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const project = await createProject(
    request,
    `Archive checkpoint ${crypto.randomUUID()}`,
  );
  try {
    const archivedResponse = await request.patch(
      `/api/projects/${project.id}`,
      {
        data: { version: project.version, state: "archived" },
      },
    );
    expect(archivedResponse.ok()).toBeTruthy();
    const archived = (await archivedResponse.json()).project as Project;

    const stale = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Unsubmitted decision",
          nextAction: "Retry after restore",
        },
      },
    });
    expect(stale.status()).toBe(409);

    const restoredResponse = await request.patch(
      `/api/projects/${project.id}`,
      {
        data: { version: archived.version, action: "restore" },
      },
    );
    expect(restoredResponse.ok()).toBeTruthy();
    const restored = (await restoredResponse.json()).project as Project;
    const saved = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: restored.version,
        checkpoint: {
          lastDecision: "Restored decision",
          nextAction: "Continue after restore",
        },
      },
    });
    expect(saved.ok()).toBeTruthy();
    expect(
      (await readProject(request, project.id)).project.checkpoint,
    ).toMatchObject({
      lastDecision: "Restored decision",
      nextAction: "Continue after restore",
    });
  } finally {
    await archiveProject(
      request,
      (await readProject(request, project.id)).project,
    );
  }
});
