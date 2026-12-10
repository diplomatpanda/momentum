import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; name: string; version: number; state: string };
type Quest = {
  id: string;
  title: string;
  projectId: string | null;
  status: string;
  version: number;
  prerequisiteBlocked?: boolean;
  prerequisites?: Array<{ id: string; prerequisiteQuestId: string }>;
};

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
) {
  const response = await request.post("/api/quests", {
    data: { requestId: crypto.randomUUID(), projectId, title },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).quest as Quest;
}

async function archiveProject(request: APIRequestContext, project: Project) {
  if (project.state === "archived") return;
  await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
}

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Prerequisite tests require a disposable local database.",
  );
});

test("prerequisites are idempotent, reversible, and preserve replacement links", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M13 idempotent ${crypto.randomUUID()}`,
  );
  const prerequisite = await createQuest(request, project.id, "Prerequisite");
  const alternate = await createQuest(
    request,
    project.id,
    "Alternate prerequisite",
  );
  const dependent = await createQuest(request, project.id, "Dependent");
  try {
    const beforeRuns = await (
      await request.get(`/api/quests/${dependent.id}/runs`)
    ).json();
    const requestId = crypto.randomUUID();
    const first = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: { requestId, prerequisiteQuestId: prerequisite.id },
      },
    );
    expect(first.status()).toBe(201);
    const edge = (await first.json()).edge;
    const mismatchedAdd = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      { data: { requestId, prerequisiteQuestId: alternate.id } },
    );
    expect(mismatchedAdd.status()).toBe(409);
    const afterRuns = await (
      await request.get(`/api/quests/${dependent.id}/runs`)
    ).json();
    expect(afterRuns.runs).toHaveLength(beforeRuns.runs.length);
    const replay = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: { requestId, prerequisiteQuestId: prerequisite.id },
      },
    );
    expect(replay.status()).toBe(200);
    expect((await replay.json()).edge.id).toBe(edge.id);

    const removeRequestId = crypto.randomUUID();
    const removed = await request.delete(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          edgeId: edge.id,
          version: edge.version,
          requestId: removeRequestId,
        },
      },
    );
    expect(removed.ok()).toBeTruthy();
    expect((await removed.json()).edge.removedAt).not.toBeNull();
    const removeReplay = await request.delete(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          edgeId: edge.id,
          version: edge.version,
          requestId: removeRequestId,
        },
      },
    );
    expect(removeReplay.ok()).toBeTruthy();
    const staleAdd = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: { requestId, prerequisiteQuestId: prerequisite.id },
      },
    );
    expect(staleAdd.ok()).toBeTruthy();
    expect((await staleAdd.json()).edge.removedAt).not.toBeNull();

    const replacement = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteQuestId: prerequisite.id,
        },
      },
    );
    expect(replacement.status()).toBe(201);
    const replacementEdge = (await replacement.json()).edge;
    const mismatchedRemoveReplay = await request.delete(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          edgeId: replacementEdge.id,
          version: replacementEdge.version,
          requestId: removeRequestId,
        },
      },
    );
    expect(mismatchedRemoveReplay.status()).toBe(409);
    const staleRemove = await request.delete(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          edgeId: edge.id,
          version: edge.version + 1,
          requestId: crypto.randomUUID(),
        },
      },
    );
    expect(staleRemove.status()).toBe(409);
    expect(
      (
        await (
          await request.get(`/api/quests/${dependent.id}/prerequisites`)
        ).json()
      ).prerequisites.map((item: { id: string }) => item.id),
    ).toContain(replacementEdge.id);
  } finally {
    await archiveProject(request, project);
  }
});

test("task links reject cycles, including a concurrent disjoint cycle", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M13 cycle ${crypto.randomUUID()}`,
  );
  const quests = await Promise.all(
    ["A", "B", "C", "D"].map((name) =>
      createQuest(request, project.id, `${name} ${crypto.randomUUID()}`),
    ),
  );
  try {
    const add = async (dependent: Quest, prerequisite: Quest) =>
      request.post(`/api/quests/${dependent.id}/prerequisites`, {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteQuestId: prerequisite.id,
        },
      });
    expect((await add(quests[0], quests[1])).status()).toBe(201);
    expect((await add(quests[2], quests[3])).status()).toBe(201);
    const results = await Promise.all([
      add(quests[1], quests[2]),
      add(quests[3], quests[0]),
    ]);
    expect(results.map((result) => result.status()).sort()).toEqual([201, 409]);
  } finally {
    await archiveProject(request, project);
  }
});

test("prerequisites gate readiness without changing status and allow cross-project links", async ({
  request,
  page,
}, testInfo) => {
  const project = await createProject(
    request,
    `M13 readiness ${crypto.randomUUID()}`,
  );
  const other = await createProject(
    request,
    `M13 other ${crypto.randomUUID()}`,
  );
  const prerequisite = await createQuest(
    request,
    project.id,
    "Ready prerequisite",
  );
  const alternate = await createQuest(
    request,
    project.id,
    "Alternate prerequisite",
  );
  const alternateDone = await request.patch(`/api/quests/${alternate.id}`, {
    data: { version: alternate.version, status: "done" },
  });
  expect(alternateDone.ok()).toBeTruthy();
  const reviewGate = await createQuest(request, project.id, "Review gate");
  const blockedReviewGate = await request.patch(
    `/api/quests/${reviewGate.id}`,
    {
      data: {
        version: reviewGate.version,
        blockedReason: "Waiting on fixture evidence",
      },
    },
  );
  expect(blockedReviewGate.ok()).toBeTruthy();
  const reviewQuest = await createQuest(
    request,
    project.id,
    "Manual review quest",
  );
  const reviewStatus = await request.patch(`/api/quests/${reviewQuest.id}`, {
    data: { version: reviewQuest.version, status: "review" },
  });
  expect(reviewStatus.ok()).toBeTruthy();
  const dependent = await createQuest(request, project.id, "Waiting dependent");
  try {
    const added = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteQuestId: prerequisite.id,
        },
      },
    );
    expect(added.status()).toBe(201);
    const reviewLink = await request.post(
      `/api/quests/${reviewQuest.id}/prerequisites`,
      {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteQuestId: reviewGate.id,
        },
      },
    );
    expect(reviewLink.status()).toBe(201);
    const child = (
      await (await request.get(`/api/quests/${dependent.id}`)).json()
    ).quest as Quest;
    expect(child.status).toBe("ready");
    expect(child.prerequisiteBlocked).toBe(true);
    const overview = await (
      await request.get(`/api/projects/${project.id}`)
    ).json();
    expect(
      overview.quests.find((item: Quest) => item.id === dependent.id)
        .prerequisiteBlocked,
    ).toBe(true);
    expect(overview.nextQuest.id).toBe(prerequisite.id);
    await page.goto("/tasks");
    const filter = page.getByRole("combobox", { name: "Project filter" });
    await filter.fill(project.name);
    await filter.press("Escape");
    const reviewDetail = await request.get(`/api/quests/${reviewQuest.id}`);
    expect((await reviewDetail.json()).quest).toMatchObject({
      status: "review",
      prerequisiteBlocked: true,
    });
    await page
      .getByRole("button", { name: new RegExp(dependent.title) })
      .and(page.locator("[aria-expanded]"))
      .click();
    await expect(
      page.getByText("Dependencies: Ready prerequisite", { exact: false }),
    ).toBeVisible();
    await page.goto(`/quests/${dependent.id}`);
    await page
      .locator("summary")
      .filter({ hasText: /^Details$/ })
      .press("Enter");
    const prerequisites = page.getByRole("region", { name: "Prerequisites" });
    await prerequisites
      .getByLabel("Add prerequisite")
      .selectOption(alternate.id);
    await prerequisites
      .getByRole("button", { name: "Add prerequisite", exact: true })
      .press("Enter");
    await expect(
      prerequisites.getByRole("link", {
        name: "Alternate prerequisite",
        exact: true,
      }),
    ).toBeVisible();
    const removeAlternate = prerequisites.getByRole("button", {
      name: /Remove Alternate prerequisite/,
    });
    if (testInfo.project.name === "phone") await removeAlternate.tap();
    else await removeAlternate.click();
    await expect(
      prerequisites.getByRole("link", {
        name: "Alternate prerequisite",
        exact: true,
      }),
    ).toHaveCount(0);

    const move = await request.patch(`/api/quests/${dependent.id}`, {
      data: { version: child.version, projectId: other.id },
    });
    expect(move.ok()).toBeTruthy();
    const outside = await createQuest(request, other.id, "Other task");
    const cross = await request.post(
      `/api/quests/${dependent.id}/prerequisites`,
      {
        data: {
          requestId: crypto.randomUUID(),
          prerequisiteQuestId: outside.id,
        },
      },
    );
    expect(cross.status()).toBe(201);

    const completed = await request.patch(`/api/quests/${prerequisite.id}`, {
      data: { version: prerequisite.version, status: "done" },
    });
    expect(completed.ok()).toBeTruthy();
    const completedOutside = await request.patch(`/api/quests/${outside.id}`, {
      data: { version: outside.version, status: "done" },
    });
    expect(completedOutside.ok()).toBeTruthy();
    const unblocked = (
      await (await request.get(`/api/quests/${dependent.id}`)).json()
    ).quest as Quest;
    expect(unblocked.prerequisiteBlocked).toBe(false);
    const resumedOverview = await (
      await request.get(`/api/projects/${other.id}`)
    ).json();
    expect(resumedOverview.nextQuest.id).toBe(dependent.id);
  } finally {
    await archiveProject(request, project);
    await archiveProject(request, other);
  }
});
