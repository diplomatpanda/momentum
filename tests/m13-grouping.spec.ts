import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; version: number; state: string };
type Milestone = { id: string; version: number };
type Quest = {
  id: string;
  title: string;
  projectId: string | null;
  sourceItemId?: string | null;
  status: string;
  version: number;
  parentQuestId: string | null;
  milestoneId: string | null;
  parentQuestTitle?: string | null;
  milestoneTitle?: string | null;
};

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Grouping tests require a disposable database.",
  );
});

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
  extra: Record<string, unknown> = {},
) {
  const response = await request.post("/api/quests", {
    data: { requestId: crypto.randomUUID(), projectId, title, ...extra },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).quest as Quest;
}

async function currentQuest(request: APIRequestContext, id: string) {
  return (await (await request.get(`/api/quests/${id}`)).json()).quest as Quest;
}

async function prepareWriteDraftAgent(request: APIRequestContext) {
  const crew = await (await request.get("/api/crew")).json();
  const scout = crew.agents.find(
    (agent: { templateId: string }) => agent.templateId === "scout",
  ) as { id: string; enabled: boolean; version: number } | undefined;
  expect(scout).toBeTruthy();
  const grants = await (
    await request.get(`/api/crew/${scout!.id}/grants`)
  ).json();
  const original = {
    enabled: scout!.enabled,
    writeDraft: grants.requested.includes("write_draft"),
  };
  if (!scout!.enabled) {
    const response = await request.patch(`/api/crew/${scout!.id}`, {
      data: { version: scout!.version, enabled: true },
    });
    expect(response.ok()).toBeTruthy();
  }
  if (!original.writeDraft) {
    const response = await request.patch(`/api/crew/${scout!.id}/grants`, {
      data: {
        capabilityId: "write_draft",
        enabled: true,
        version: grants.agent.version,
      },
    });
    expect(response.ok()).toBeTruthy();
  }
  return {
    id: scout!.id,
    original,
    restore: async () => {
      const currentGrants = await (
        await request.get(`/api/crew/${scout!.id}/grants`)
      ).json();
      if (
        currentGrants.requested.includes("write_draft") !== original.writeDraft
      ) {
        const response = await request.patch(`/api/crew/${scout!.id}/grants`, {
          data: {
            capabilityId: "write_draft",
            enabled: original.writeDraft,
            version: currentGrants.agent.version,
          },
        });
        expect(response.ok()).toBeTruthy();
      }
      const currentCrew = await (await request.get("/api/crew")).json();
      const currentScout = currentCrew.agents.find(
        (agent: { id: string }) => agent.id === scout!.id,
      ) as { enabled: boolean; version: number } | undefined;
      if (currentScout && currentScout.enabled !== original.enabled) {
        const response = await request.patch(`/api/crew/${scout!.id}`, {
          data: { version: currentScout.version, enabled: original.enabled },
        });
        expect(response.ok()).toBeTruthy();
      }
    },
  };
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const latest = await (
    await request.get(`/api/projects/${project.id}`)
  ).json();
  if (latest.project.state !== "archived")
    await request.patch(`/api/projects/${project.id}`, {
      data: { version: latest.project.version, state: "archived" },
    });
}

test("groups are nullable, optimistic, and independent of quest status", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M13 grouping ${crypto.randomUUID()}`,
  );
  const parent = await createQuest(request, project.id, "Parent");
  const milestoneResponse = await request.post(
    `/api/projects/${project.id}/milestones`,
    { data: { requestId: crypto.randomUUID(), title: "Release" } },
  );
  expect(milestoneResponse.status()).toBe(201);
  const milestone = (await milestoneResponse.json()).milestone as Milestone;
  const child = await createQuest(request, project.id, "Child", {
    parentQuestId: parent.id,
    milestoneId: milestone.id,
  });
  const itemResponse = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: `M13 grouping source ${crypto.randomUUID()}`,
    },
  });
  expect(itemResponse.status()).toBe(201);
  const item = (await itemResponse.json()).item as {
    id: string;
    version: number;
  };
  const sourceResponse = await request.post(`/api/library/${item.id}/quest`, {
    data: { title: "Source quest", projectId: project.id },
  });
  expect(sourceResponse.status()).toBe(201);
  const sourceQuest = (await sourceResponse.json()).quest as Quest & {
    sourceItemId: string | null;
  };
  try {
    expect(child.parentQuestId).toBe(parent.id);
    expect(child.milestoneId).toBe(milestone.id);
    const omitted = await request.patch(`/api/quests/${child.id}`, {
      data: { version: child.version, notes: "Keeps grouping" },
    });
    expect(omitted.ok()).toBeTruthy();
    const afterOmit = (await omitted.json()).quest as Quest;
    expect(afterOmit.parentQuestId).toBe(parent.id);
    expect(afterOmit.milestoneId).toBe(milestone.id);
    const stale = await request.patch(`/api/quests/${child.id}`, {
      data: { version: child.version, parentQuestId: null },
    });
    expect(stale.status()).toBe(409);
    const cleared = await request.patch(`/api/quests/${child.id}`, {
      data: {
        version: afterOmit.version,
        parentQuestId: null,
        milestoneId: null,
      },
    });
    expect(cleared.ok()).toBeTruthy();
    const clearedQuest = (await cleared.json()).quest as Quest;
    expect(clearedQuest.parentQuestId).toBeNull();
    expect(clearedQuest.milestoneId).toBeNull();
    expect(clearedQuest.status).toBe("ready");
    const sourceGrouped = await request.patch(`/api/quests/${sourceQuest.id}`, {
      data: {
        version: sourceQuest.version,
        parentQuestId: parent.id,
        milestoneId: milestone.id,
      },
    });
    expect(sourceGrouped.ok()).toBeTruthy();
    const groupedSource = await currentQuest(request, sourceQuest.id);
    expect(groupedSource.sourceItemId).toBe(item.id);
  } finally {
    await archiveProject(request, project);
    const latestItem = await (
      await request.get(`/api/library/${item.id}`)
    ).json();
    if (latestItem.item.status !== "archived")
      await request.patch(`/api/library/${item.id}`, {
        data: { version: latestItem.item.version, status: "archived" },
      });
  }
});

test("grouping rejects cross-project moves and preserves links across archive", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M13 grouping move ${crypto.randomUUID()}`,
  );
  const other = await createProject(
    request,
    `M13 grouping other ${crypto.randomUUID()}`,
  );
  const parent = await createQuest(request, project.id, "Parent");
  const child = await createQuest(request, project.id, "Child", {
    parentQuestId: parent.id,
  });
  const otherQuest = await createQuest(request, other.id, "Other");
  try {
    const crossParent = await request.patch(`/api/quests/${child.id}`, {
      data: { version: child.version, parentQuestId: otherQuest.id },
    });
    expect(crossParent.status()).toBe(409);
    const moved = await request.patch(`/api/quests/${child.id}`, {
      data: { version: child.version, projectId: other.id },
    });
    expect(moved.status()).toBe(409);
    const archive = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "archived" },
    });
    expect(archive.ok()).toBeTruthy();
    const archivedChild = await currentQuest(request, child.id);
    const blockedEdit = await request.patch(`/api/quests/${child.id}`, {
      data: { version: archivedChild.version, parentQuestId: null },
    });
    expect(blockedEdit.status()).toBe(409);
    const restored = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: (
          await (await request.get(`/api/projects/${project.id}`)).json()
        ).project.version,
        action: "restore",
      },
    });
    expect(restored.ok()).toBeTruthy();
    const afterRestore = await currentQuest(request, child.id);
    expect(afterRestore.parentQuestId).toBe(parent.id);
  } finally {
    await archiveProject(request, project);
    await archiveProject(request, other);
  }
});

test("concurrent reciprocal parents allow one edge and reject the cycle", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M13 grouping cycle ${crypto.randomUUID()}`,
  );
  const a = await createQuest(request, project.id, "A");
  const b = await createQuest(request, project.id, "B");
  try {
    const [first, second] = await Promise.all([
      request.patch(`/api/quests/${a.id}`, {
        data: { version: a.version, parentQuestId: b.id },
      }),
      request.patch(`/api/quests/${b.id}`, {
        data: { version: b.version, parentQuestId: a.id },
      }),
    ]);
    expect([first.status(), second.status()].sort()).toEqual([200, 409]);
    const afterA = await currentQuest(request, a.id);
    const afterB = await currentQuest(request, b.id);
    expect(
      Boolean(afterA.parentQuestId) !== Boolean(afterB.parentQuestId),
    ).toBe(true);
  } finally {
    await archiveProject(request, project);
  }
});

test("active runs survive grouping edits while project moves stay blocked", async ({
  request,
}) => {
  test.skip(
    process.env.MOMENTUM_WORKER_TEST !== "1",
    "Active-run grouping regression requires the disposable fixture worker.",
  );
  const project = await createProject(
    request,
    `M13 grouping active run ${crypto.randomUUID()}`,
  );
  const other = await createProject(
    request,
    `M13 grouping active target ${crypto.randomUUID()}`,
  );
  const parent = await createQuest(request, project.id, "Parent");
  const itemResponse = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: `M13 active source ${crypto.randomUUID()}`,
    },
  });
  expect(itemResponse.status()).toBe(201);
  const item = (await itemResponse.json()).item as {
    id: string;
    version: number;
  };
  const sourceResponse = await request.post(`/api/library/${item.id}/quest`, {
    data: { title: "Active source quest", projectId: project.id },
  });
  expect(sourceResponse.status()).toBe(201);
  const sourceQuest = (await sourceResponse.json()).quest as Quest;
  let runId: string | undefined;
  let agentFixture:
    Awaited<ReturnType<typeof prepareWriteDraftAgent>> | undefined;
  try {
    const preparedAgent = await prepareWriteDraftAgent(request);
    agentFixture = preparedAgent;
    const runs = await (
      await request.get(`/api/quests/${sourceQuest.id}/runs`)
    ).json();
    expect(runs.options.workerAvailable).toBe(true);
    const agent = runs.options.agents.find(
      (entry: { id: string; capabilityIds: string[] }) =>
        entry.id === preparedAgent.id &&
        entry.capabilityIds.includes("write_draft"),
    );
    expect(agent).toBeTruthy();
    const assignment = {
      requestId: crypto.randomUUID(),
      questVersion: runs.options.quest.version,
      agentId: agent.id,
      agentVersion: agent.version,
      harnessId: "mock",
      goal: "Preserve this grouping fixture run.",
      includeQuestNotes: false,
      items: [],
      capabilityIds: ["write_draft"],
      scenario: "draft",
    };
    const preflight = await request.post(
      `/api/quests/${sourceQuest.id}/runs/preflight`,
      { data: assignment },
    );
    expect(preflight.ok()).toBeTruthy();
    const fingerprint = (await preflight.json()).preflight.fingerprint;
    const assigned = await request.post(`/api/quests/${sourceQuest.id}/runs`, {
      data: { ...assignment, preflightFingerprint: fingerprint },
    });
    expect(assigned.status()).toBe(201);
    runId = (await assigned.json()).run.id;
    const assignedQuest = await currentQuest(request, sourceQuest.id);

    const grouped = await request.patch(`/api/quests/${sourceQuest.id}`, {
      data: {
        version: assignedQuest.version,
        parentQuestId: parent.id,
      },
    });
    expect(grouped.ok()).toBeTruthy();
    expect((await grouped.json()).quest.sourceItemId).toBe(item.id);
    const listed = await (
      await request.get(`/api/quests/${sourceQuest.id}/runs`)
    ).json();
    expect(listed.runs.map((run: { id: string }) => run.id)).toContain(runId);

    const moved = await request.patch(`/api/quests/${sourceQuest.id}`, {
      data: {
        version: (await currentQuest(request, sourceQuest.id)).version,
        projectId: other.id,
      },
    });
    expect(moved.status()).toBe(409);
  } finally {
    if (runId) {
      const detail = await (await request.get(`/api/runs/${runId}`)).json();
      if (
        ["queued", "running", "awaiting_approval"].includes(detail.run.status)
      )
        await request.post(`/api/runs/${runId}/commands`, {
          data: {
            requestId: crypto.randomUUID(),
            version: detail.run.version,
            action: "cancel",
          },
        });
      else if (
        detail.run.status === "completed" &&
        detail.run.reviewState === "pending"
      )
        await request.post(`/api/runs/${runId}/commands`, {
          data: {
            requestId: crypto.randomUUID(),
            version: detail.run.version,
            action: "discard",
          },
        });
    }
    await archiveProject(request, project);
    await archiveProject(request, other);
    const latestItem = await (
      await request.get(`/api/library/${item.id}`)
    ).json();
    if (latestItem.item.status !== "archived")
      await request.patch(`/api/library/${item.id}`, {
        data: { version: latestItem.item.version, status: "archived" },
      });
    if (agentFixture) await agentFixture.restore();
  }
});

test("concurrent move and reparent use canonical versions without deadlock", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M13 grouping move race ${crypto.randomUUID()}`,
  );
  const target = await createProject(
    request,
    `M13 grouping move target ${crypto.randomUUID()}`,
  );
  const parent = await createQuest(request, project.id, "Parent");
  const mover = await createQuest(request, project.id, "Mover");
  const child = await createQuest(request, project.id, "Child");
  try {
    const [moved, reparented] = await Promise.all([
      request.patch(`/api/quests/${mover.id}`, {
        data: { version: mover.version, projectId: target.id },
      }),
      request.patch(`/api/quests/${child.id}`, {
        data: { version: child.version, parentQuestId: parent.id },
      }),
    ]);
    expect(moved.status()).toBe(200);
    expect(reparented.status()).toBe(200);
    expect((await currentQuest(request, mover.id)).projectId).toBe(target.id);
    expect((await currentQuest(request, child.id)).parentQuestId).toBe(
      parent.id,
    );
  } finally {
    await archiveProject(request, project);
    await archiveProject(request, target);
  }
});

test("parallel milestone completion and grouping edit serialize without deadlock", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M19 completion race ${crypto.randomUUID()}`,
  );
  const milestoneResponse = await request.post(
    `/api/projects/${project.id}/milestones`,
    { data: { requestId: crypto.randomUUID(), title: "Completion" } },
  );
  expect(milestoneResponse.status()).toBe(201);
  const milestone = (await milestoneResponse.json()).milestone as Milestone;
  const quest = await createQuest(request, project.id, "Completed quest", {
    milestoneId: milestone.id,
  });
  const done = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, status: "done" },
  });
  expect(done.status()).toBe(200);
  const doneQuest = (await done.json()).quest as Quest;
  try {
    const [completion, regrouping] = await Promise.all([
      request.patch(`/api/projects/${project.id}/milestones/${milestone.id}`, {
        data: { version: milestone.version, completed: true },
      }),
      request.patch(`/api/quests/${quest.id}`, {
        data: { version: doneQuest.version, title: "Completed quest renamed" },
      }),
    ]);
    expect([200, 409]).toContain(completion.status());
    expect([200, 409]).toContain(regrouping.status());
    expect(completion.status()).not.toBe(500);
    expect(regrouping.status()).not.toBe(500);
  } finally {
    await archiveProject(request, project);
  }
});

test("completion, reopen, and recompletion preserve distinct immutable snapshots", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M19 completion history ${crypto.randomUUID()}`,
  );
  const milestoneResponse = await request.post(
    `/api/projects/${project.id}/milestones`,
    { data: { requestId: crypto.randomUUID(), title: "History" } },
  );
  expect(milestoneResponse.status()).toBe(201);
  let milestone = (await milestoneResponse.json()).milestone as Milestone;
  const quest = await createQuest(request, project.id, "Historical quest", {
    milestoneId: milestone.id,
  });
  const done = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, status: "done" },
  });
  expect(done.status()).toBe(200);
  const doneQuest = (await done.json()).quest as Quest;
  try {
    let response = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: true } },
    );
    expect(response.status()).toBe(200);
    milestone = (await response.json()).milestone as Milestone;
    let overview = await (
      await request.get(`/api/projects/${project.id}`)
    ).json();
    let completions = overview.events
      .filter(
        (event: { type: string; payload: Record<string, unknown> }) =>
          event.type === "milestone_updated" &&
          (
            event.payload.completed as
              { from?: boolean; to?: boolean } | undefined
          )?.from === false &&
          (
            event.payload.completed as
              { from?: boolean; to?: boolean } | undefined
          )?.to === true,
      )
      .sort((a: { createdAt: string }, b: { createdAt: string }) =>
        a.createdAt.localeCompare(b.createdAt),
      );
    expect(completions).toHaveLength(1);
    const firstTrail = completions[0].payload.completionTrail;
    expect(firstTrail.quests[0].id).toBe(quest.id);

    const renamed = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: doneQuest.version, milestoneId: null },
    });
    expect(renamed.status()).toBe(200);
    response = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: false } },
    );
    expect(response.status()).toBe(200);
    milestone = (await response.json()).milestone as Milestone;
    response = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: true } },
    );
    expect(response.status()).toBe(200);
    overview = await (await request.get(`/api/projects/${project.id}`)).json();
    completions = overview.events
      .filter(
        (event: { type: string; payload: Record<string, unknown> }) =>
          event.type === "milestone_updated" &&
          (
            event.payload.completed as
              { from?: boolean; to?: boolean } | undefined
          )?.from === false &&
          (
            event.payload.completed as
              { from?: boolean; to?: boolean } | undefined
          )?.to === true,
      )
      .sort((a: { createdAt: string }, b: { createdAt: string }) =>
        a.createdAt.localeCompare(b.createdAt),
      );
    expect(completions).toHaveLength(2);
    expect(completions[0].payload.completionTrail).toEqual(firstTrail);
    expect(completions[1].id).not.toBe(completions[0].id);
    expect(completions[1].payload.completionTrail.quests).toEqual([]);
  } finally {
    await archiveProject(request, project);
  }
});

test("quest detail exposes keyboard-operable grouping controls", async ({
  request,
  page,
}) => {
  const project = await createProject(
    request,
    `M13 grouping UI ${crypto.randomUUID()}`,
  );
  const parent = await createQuest(request, project.id, "Parent");
  await createQuest(request, project.id, "Parent");
  for (let index = 0; index < 2; index++) {
    const milestone = await request.post(
      `/api/projects/${project.id}/milestones`,
      { data: { requestId: crypto.randomUUID(), title: "Release" } },
    );
    expect(milestone.status()).toBe(201);
  }
  const child = await createQuest(request, project.id, "Child");
  try {
    await page.goto(`/quests/${child.id}`);
    await expect
      .poll(async () =>
        page.getByLabel("Parent quest").locator("option").allTextContents(),
      )
      .toEqual(expect.arrayContaining([expect.stringContaining("Parent · ")]));
    await expect
      .poll(async () =>
        page.getByLabel("Milestone").locator("option").allTextContents(),
      )
      .toEqual(expect.arrayContaining([expect.stringContaining("Release · ")]));
    await page.getByLabel("Parent quest").selectOption(parent.id);
    await page.getByRole("button", { name: "Save grouping" }).press("Enter");
    await expect
      .poll(async () => (await currentQuest(request, child.id)).parentQuestId)
      .toBe(parent.id);
    await page.goto("/quests");
    await expect(
      page
        .locator(`a[href="/quests/${child.id}"]`)
        .getByText(`Parent: Parent · ${parent.id.slice(0, 8)}`),
    ).toBeVisible();
    await page.goto(`/quests/${child.id}`);
    await expect(page.getByLabel("Parent quest")).toHaveValue(parent.id);
    await page.getByLabel("Parent quest").selectOption("");
    await page.getByRole("button", { name: "Save grouping" }).click();
    await expect
      .poll(async () => (await currentQuest(request, child.id)).parentQuestId)
      .toBeNull();
  } finally {
    await archiveProject(request, project);
  }
});
