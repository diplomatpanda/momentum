import { isLocalTestTarget } from "./local-test-target";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";

type Project = { id: string; version: number; state: string };
type Quest = { id: string; version: number; status: string; title: string };
type Item = { id: string; version: number; title: string };
type Agent = {
  id: string;
  name: string;
  version: number;
  capabilityIds: string[];
  defaultHarnessId: string;
};
type AssignmentOptions = {
  quest: { id: string; title: string; version: number; notes: string };
  context?: { quest: boolean; project: boolean };
  agents: Agent[];
  items: Item[];
  workerAvailable: boolean;
};
type RunSummary = {
  id: string;
  previousRunId: string | null;
  status: string;
  reviewState: string | null;
  version: number;
};
type RunDetail = {
  run: RunSummary & {
    questId: string;
    agentId: string;
    goal: string;
    scope: Record<string, unknown>;
  };
  events: { type: string; sequence: number }[];
  artifact: { body: string; checksum: string } | null;
  approval: { id: string; status: string } | null;
};

const workerOptIn = process.env.MOMENTUM_WORKER_TEST === "1";

async function json<T>(response: { json(): Promise<unknown> }): Promise<T> {
  return (await response.json()) as T;
}

async function createFixture(request: APIRequestContext, withItem = false) {
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Run workflow ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as Project;
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `Simulation quest ${crypto.randomUUID()}`,
      notes: "Keep the simulated result narrow and reviewable.",
      projectId: project.id,
    },
  });
  expect(questResponse.status()).toBe(201);
  const quest = (await questResponse.json()).quest as Quest;
  let item: Item | null = null;
  if (withItem) {
    const itemResponse = await request.post("/api/library", {
      data: {
        requestId: crypto.randomUUID(),
        text: "A fixture note approved as task context.",
      },
    });
    expect(itemResponse.status()).toBe(201);
    item = (await itemResponse.json()).item as Item;
    const linked = await request.post("/api/workspace-links", {
      data: {
        itemId: item.id,
        destinationId: quest.id,
        kind: "quest",
      },
    });
    expect(linked.ok()).toBeTruthy();
  }
  return { project, quest, item };
}

async function createGroupedFixture(
  request: APIRequestContext,
  withItem = false,
) {
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Grouped run workflow ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as Project;
  const groupResponse = await request.post("/api/quest-groups", {
    data: {
      requestId: crypto.randomUUID(),
      title: `Parent quest ${crypto.randomUUID()}`,
      notes: "Parent context for delegation review.",
      projectId: project.id,
    },
  });
  expect(groupResponse.status()).toBe(201);
  const group = (await groupResponse.json()).quest as {
    id: string;
  };
  const taskResponse = await request.post("/api/tasks", {
    data: {
      requestId: crypto.randomUUID(),
      title: `Grouped simulation task ${crypto.randomUUID()}`,
      notes: "Keep this task context visible in the review.",
      projectId: project.id,
      questGroupId: group.id,
    },
  });
  expect(taskResponse.status()).toBe(201);
  const quest = (await taskResponse.json()).task as Quest;
  let item: Item | null = null;
  if (withItem) {
    const itemResponse = await request.post("/api/library", {
      data: {
        requestId: crypto.randomUUID(),
        text: "A fixture note approved as task context.",
      },
    });
    expect(itemResponse.status()).toBe(201);
    item = (await itemResponse.json()).item as Item;
    const linked = await request.post("/api/workspace-links", {
      data: {
        itemId: item.id,
        destinationId: quest.id,
        kind: "quest",
      },
    });
    expect(linked.ok()).toBeTruthy();
  }
  return { project, quest, item, group };
}

async function archiveFixture(request: APIRequestContext, project: Project) {
  const latestResponse = await request.get(`/api/projects/${project.id}`);
  if (!latestResponse.ok()) return;
  const view = (await latestResponse.json()) as {
    project: Project;
    quests: Quest[];
  };
  for (const quest of view.quests) {
    const { runs } = (await (
      await request.get(`/api/quests/${quest.id}/runs`)
    ).json()) as {
      runs: { id: string }[];
    };
    for (const run of runs) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const detail = await json<RunDetail>(
          await request.get(`/api/runs/${run.id}`),
        );
        const action = ["queued", "running", "awaiting_approval"].includes(
          detail.run.status,
        )
          ? "cancel"
          : detail.run.status === "completed" &&
              detail.run.reviewState === "pending"
            ? "discard"
            : null;
        if (!action) break;
        const closed = await request.post(`/api/runs/${run.id}/commands`, {
          data: {
            action,
            version: detail.run.version,
            requestId: crypto.randomUUID(),
          },
        });
        if (closed.ok()) break;
        expect(closed.status()).toBe(409);
      }
    }
  }
  if (view.project.state !== "archived") {
    const response = await request.patch(`/api/projects/${project.id}`, {
      data: { version: view.project.version, state: "archived" },
    });
    expect(response.ok()).toBeTruthy();
  }
}

async function assignmentOptions(request: APIRequestContext, questId: string) {
  const response = await request.get(`/api/quests/${questId}/runs`);
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as {
    options: AssignmentOptions;
  };
  expect(body.options.workerAvailable).toBeTruthy();
  return body.options;
}

function chooseAgent(options: AssignmentOptions) {
  const agent = options.agents.find((entry) =>
    entry.capabilityIds.includes("write_draft"),
  );
  expect(agent, "a seeded enabled companion with write_draft").toBeTruthy();
  return agent!;
}

function assignment(
  options: AssignmentOptions,
  agent: Agent,
  overrides: Partial<{
    requestId: string;
    goal: string;
    items: { id: string; version: number }[];
    capabilityIds: string[];
    scenario: "draft" | "approval";
    includeQuestNotes: boolean;
  }> = {},
) {
  return {
    requestId: overrides.requestId ?? crypto.randomUUID(),
    questVersion: options.quest.version,
    agentId: agent.id,
    agentVersion: agent.version,
    goal: overrides.goal ?? "Draft a small simulated result for review.",
    includeQuestNotes: overrides.includeQuestNotes ?? true,
    items: overrides.items ?? [],
    capabilityIds: overrides.capabilityIds ?? ["write_draft"],
    scenario: overrides.scenario ?? "draft",
  };
}

async function waitForRun(
  request: APIRequestContext,
  runId: string,
  predicate: (detail: RunDetail) => boolean,
  description: string,
) {
  const deadline = Date.now() + 20_000;
  let detail: RunDetail | undefined;
  while (Date.now() < deadline) {
    const response = await request.get(`/api/runs/${runId}`);
    expect(response.ok()).toBeTruthy();
    detail = await json<RunDetail>(response);
    if (predicate(detail)) return detail;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `${description}; last detail: ${JSON.stringify(detail ?? null)}`,
  );
}

async function postAssignment(
  request: APIRequestContext,
  questId: string,
  body: ReturnType<typeof assignment> & { preflightFingerprint: string },
) {
  const response = await request.post(`/api/quests/${questId}/runs`, {
    data: body,
  });
  return { response, body: (await response.json()) as { run: { id: string } } };
}

async function confirmPreflight(
  request: APIRequestContext,
  questId: string,
  body: ReturnType<typeof assignment>,
  command?: {
    action: "retry" | "revise";
    runId: string;
    version: number;
    note?: string;
  },
) {
  const response = await request.post(`/api/quests/${questId}/runs/preflight`, {
    data: { ...body, ...command },
  });
  expect(response.ok()).toBeTruthy();
  const { preflight } = await response.json();
  return { ...body, preflightFingerprint: preflight.fingerprint as string };
}

async function cancelRun(
  request: APIRequestContext,
  runId: string,
  detail: RunDetail,
) {
  const response = await request.post(`/api/runs/${runId}/commands`, {
    data: {
      requestId: crypto.randomUUID(),
      version: detail.run.version,
      action: "cancel",
    },
  });
  expect(response.ok()).toBeTruthy();
}

test.describe("M3 simulation workflow", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !workerOptIn || !isLocalTestTarget(baseURL),
      "M3 worker integration tests require MOMENTUM_WORKER_TEST=1 and a disposable local database.",
    );
  });

  test("exposes seeded companions and keeps assignment request IDs idempotent", async ({
    request,
  }) => {
    const crewResponse = await request.get("/api/crew");
    expect(crewResponse.ok()).toBeTruthy();
    const crewBody = (await crewResponse.json()) as {
      agents: Array<{ name: string; enabled?: boolean }>;
    };
    expect(crewBody.agents.map((agent) => agent.name)).toEqual(
      expect.arrayContaining(["Scout", "Patch", "Muse"]),
    );

    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const agent = chooseAgent(options);
      const body = await confirmPreflight(
        request,
        fixture.quest.id,
        assignment(options, agent),
      );
      const first = await postAssignment(request, fixture.quest.id, body);
      expect(first.response.status()).toBe(201);
      const replay = await postAssignment(request, fixture.quest.id, body);
      expect(replay.response.status()).toBe(200);
      expect(replay.body.run.id).toBe(first.body.run.id);
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("rejects stale, forged, and out-of-scope assignments", async ({
    request,
  }) => {
    const fixture = await createFixture(request, true);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const agent = chooseAgent(options);
      const stale = assignment(options, agent);
      const edit = await request.patch(`/api/quests/${fixture.quest.id}`, {
        data: {
          version: fixture.quest.version,
          title: "Changed before assign",
        },
      });
      expect(edit.ok()).toBeTruthy();
      const staleResponse = await request.post(
        `/api/quests/${fixture.quest.id}/runs`,
        { data: stale },
      );
      expect(staleResponse.status()).toBe(409);

      const freshOptions = await assignmentOptions(request, fixture.quest.id);
      const freshAgent = chooseAgent(freshOptions);
      const forged = assignment(freshOptions, freshAgent);
      forged.agentVersion = freshAgent.version + 1;
      const forgedResponse = await request.post(
        `/api/quests/${fixture.quest.id}/runs`,
        { data: forged },
      );
      expect(forgedResponse.status()).toBe(409);

      const outOfScope = assignment(freshOptions, freshAgent, {
        items: fixture.item
          ? [{ id: fixture.item.id, version: fixture.item.version }]
          : [],
        capabilityIds: ["write_draft", "web_research"],
      });
      const outOfScopeResponse = await request.post(
        `/api/quests/${fixture.quest.id}/runs`,
        { data: outOfScope },
      );
      expect(outOfScopeResponse.status()).toBe(409);
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("serializes competing approval decisions and supports cancellation", async ({
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const agent = chooseAgent(options);
      const body = await confirmPreflight(
        request,
        fixture.quest.id,
        assignment(options, agent, { scenario: "approval" }),
      );
      const created = await postAssignment(request, fixture.quest.id, body);
      expect(created.response.status()).toBe(201);
      const awaiting = await waitForRun(
        request,
        created.body.run.id,
        (detail) => detail.run.status === "awaiting_approval",
        "approval checkpoint",
      );
      expect(awaiting.approval?.status).toBe("pending");
      const approvalId = awaiting.approval!.id;
      const [approved, denied] = await Promise.all(
        ["approve", "deny"].map((action) =>
          request.post(`/api/runs/${created.body.run.id}/commands`, {
            data: {
              requestId: crypto.randomUUID(),
              version: awaiting.run.version,
              action,
              approvalId,
            },
          }),
        ),
      );
      expect([approved.status(), denied.status()].sort()).toEqual([200, 409]);
      const afterDecision = await waitForRun(
        request,
        created.body.run.id,
        (detail) =>
          detail.run.status === "cancelled" ||
          detail.run.status === "completed",
        "one approval decision to settle",
      );
      expect(afterDecision.approval?.status).toMatch(/approved|denied/);

      const secondFixture = await createFixture(request);
      try {
        const secondOptions = await assignmentOptions(
          request,
          secondFixture.quest.id,
        );
        const secondAgent = chooseAgent(secondOptions);
        const second = await postAssignment(
          request,
          secondFixture.quest.id,
          await confirmPreflight(
            request,
            secondFixture.quest.id,
            assignment(secondOptions, secondAgent, { scenario: "approval" }),
          ),
        );
        const secondAwaiting = await waitForRun(
          request,
          second.body.run.id,
          (detail) => detail.run.status === "awaiting_approval",
          "second approval checkpoint",
        );
        await cancelRun(request, second.body.run.id, secondAwaiting);
        const cancelled = await waitForRun(
          request,
          second.body.run.id,
          (detail) => detail.run.status === "cancelled",
          "cancelled run",
        );
        expect(cancelled.approval?.status).toBe("cancelled");
        const retryOptions = await assignmentOptions(
          request,
          secondFixture.quest.id,
        );
        const retryAssignment = await confirmPreflight(
          request,
          secondFixture.quest.id,
          assignment(retryOptions, chooseAgent(retryOptions)),
          {
            action: "retry",
            runId: cancelled.run.id,
            version: cancelled.run.version,
          },
        );
        const retryResponse = await request.post(
          `/api/runs/${cancelled.run.id}/commands`,
          {
            data: {
              action: "retry",
              requestId: retryAssignment.requestId,
              version: cancelled.run.version,
              assignment: retryAssignment,
            },
          },
        );
        expect(retryResponse.status()).toBe(200);
        const {
          run: { id: retryId },
        } = await json<{ run: { id: string } }>(retryResponse);
        const retried = await waitForRun(
          request,
          retryId,
          (detail) => detail.run.status === "completed",
          "completed retry",
        );
        expect(retried.run.previousRunId).toBe(cancelled.run.id);
        const discarded = await request.post(`/api/runs/${retryId}/commands`, {
          data: {
            action: "discard",
            requestId: crypto.randomUUID(),
            version: retried.run.version,
          },
        });
        expect(discarded.status()).toBe(200);
        const final = await json<RunDetail>(
          await request.get(`/api/runs/${retryId}`),
        );
        expect(final.run.reviewState).toBe("discarded");
        expect(final.artifact?.checksum).toBe(retried.artifact?.checksum);
      } finally {
        await archiveFixture(request, secondFixture.project);
      }
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("removes stale review controls when refresh fails after a competing decision", async ({
    page,
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const confirmed = await confirmPreflight(
        request,
        fixture.quest.id,
        assignment(options, chooseAgent(options)),
      );
      const created = await postAssignment(
        request,
        fixture.quest.id,
        confirmed,
      );
      const runId = created.body.run.id;
      const completed = await waitForRun(
        request,
        runId,
        ({ run }) => run.reviewState === "pending",
        "pending simulated review",
      );

      await page.goto(`/runs/${runId}`);
      const accept = page.getByRole("button", { name: "Accept result" });
      await expect(accept).toBeVisible();
      const decision = await request.post(`/api/runs/${runId}/commands`, {
        data: {
          action: "accept",
          requestId: crypto.randomUUID(),
          version: completed.run.version,
        },
      });
      expect(decision.status()).toBe(200);

      await page.route(
        `**/api/runs/${runId}`,
        (route) =>
          route.fulfill({
            status: 503,
            json: { error: "Fixture detail unavailable." },
          }),
        { times: 1 },
      );
      const conflict = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/runs/${runId}/commands`) &&
          response.status() === 409,
      );
      await accept.click();
      await conflict;
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: "Fixture detail unavailable." }),
      ).toBeVisible();
      await expect(accept).toHaveCount(0);
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
      await expect(accept).toHaveCount(0);
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("closes a revision dialog when another reviewer has already accepted", async ({
    page,
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const confirmed = await confirmPreflight(
        request,
        fixture.quest.id,
        assignment(options, chooseAgent(options)),
      );
      const created = await postAssignment(
        request,
        fixture.quest.id,
        confirmed,
      );
      const runId = created.body.run.id;
      const completed = await waitForRun(
        request,
        runId,
        ({ run }) => run.reviewState === "pending",
        "pending simulated review",
      );

      await page.goto(`/runs/${runId}`);
      await page.getByRole("button", { name: "Request changes" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Required feedback").fill("Shorten this draft.");
      const decision = await request.post(`/api/runs/${runId}/commands`, {
        data: {
          action: "accept",
          requestId: crypto.randomUUID(),
          version: completed.run.version,
        },
      });
      expect(decision.status()).toBe(200);

      await dialog.getByRole("button", { name: "Review assignment" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Request changes" }),
      ).toHaveCount(0);
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("keeps review authoritative, preserves immutable artifacts, and creates revision history", async ({
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const agent = chooseAgent(options);
      const firstAssignment = await confirmPreflight(
        request,
        fixture.quest.id,
        assignment(options, agent),
      );
      const created = await postAssignment(
        request,
        fixture.quest.id,
        firstAssignment,
      );
      const completed = await waitForRun(
        request,
        created.body.run.id,
        (detail) => detail.run.status === "completed",
        "completed simulated run",
      );
      expect(completed.artifact?.body).toBeTruthy();
      const originalArtifact = completed.artifact!.body;

      const questAfterRun = (
        await (await request.get(`/api/quests/${fixture.quest.id}`)).json()
      ).quest as Quest;
      const bypass = await request.patch(`/api/quests/${fixture.quest.id}`, {
        data: { version: questAfterRun.version, status: "done" },
      });
      expect(bypass.status()).toBe(409);

      const note = "Make the next draft more concise.";
      const revisionAssignment = await confirmPreflight(
        request,
        fixture.quest.id,
        {
          ...assignment(options, agent, {
            goal: "Draft a more concise simulated result.",
          }),
          questVersion: questAfterRun.version,
        },
        {
          action: "revise",
          runId: created.body.run.id,
          version: completed.run.version,
          note,
        },
      );
      const reviseResponse = await request.post(
        `/api/runs/${created.body.run.id}/commands`,
        {
          data: {
            requestId: revisionAssignment.requestId,
            version: completed.run.version,
            action: "revise",
            note,
            assignment: revisionAssignment,
          },
        },
      );
      expect(reviseResponse.ok()).toBeTruthy();
      const revisionId = (
        (await reviseResponse.json()) as { run: { id: string } }
      ).run.id;
      expect(revisionId).not.toBe(created.body.run.id);
      const firstAfterRevision = await json<RunDetail>(
        await request.get(`/api/runs/${created.body.run.id}`),
      );
      expect(firstAfterRevision.run.reviewState).toBe("changes_requested");
      expect(firstAfterRevision.artifact?.body).toBe(originalArtifact);
      const revision = await waitForRun(
        request,
        revisionId,
        (detail) => detail.run.status === "completed",
        "completed revision",
      );
      expect(revision.run.previousRunId).toBe(created.body.run.id);
      expect(revision.artifact?.body).toBeTruthy();
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("assigns from the quest UI and stays accessible on mobile", async ({
    page,
    request,
  }) => {
    const fixture = await createFixture(request);
    const companion = chooseAgent(
      await assignmentOptions(request, fixture.quest.id),
    );
    const endpoint = `/api/crew/${companion.id}`;
    try {
      if (companion.defaultHarnessId !== "mock") {
        const setting = await request.patch(endpoint, {
          data: { version: companion.version, defaultHarnessId: "mock" },
        });
        expect(setting.ok()).toBeTruthy();
      }
      await page.goto(`/crew/${companion.id}`);
      await page.getByRole("button", { name: "Assign to task" }).click();
      const crewDialog = page.getByRole("dialog");
      await crewDialog
        .getByRole("combobox", { name: "Task" })
        .selectOption(fixture.quest.id);
      await expect(
        crewDialog.getByRole("combobox", { name: "Companion" }),
      ).toHaveValue(companion.id);

      await page.goto(`/quests/${fixture.quest.id}`);
      const assign = page.getByRole("button", { name: "Assign simulation" });
      await expect(assign).toBeVisible();
      await assign.click();
      const dialog = page.getByRole("dialog", { name: "Assign simulation" });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(assign).toBeFocused();
      await assign.click();
      await expect(dialog.getByLabel("Goal")).toHaveValue(fixture.quest.title);
      await expect(dialog.locator(".simulation-option-banner")).toHaveText(
        fixture.quest.title,
      );
      await dialog.getByLabel("Goal").fill("Draft a note for this assignment.");
      const picker = dialog.getByRole("combobox", {
        name: "Companion",
        exact: true,
      });
      await expect(picker).toHaveValue("auto");
      await expect(
        dialog.getByText("Auto will use a simulated local run."),
      ).toBeVisible();
      await expect(dialog.getByLabel("Scenario")).toHaveCount(0);
      await expect(dialog.getByText("Capabilities for this run")).toHaveCount(
        0,
      );
      await expect(
        dialog.getByRole("button", { name: "Start", exact: true }),
      ).toHaveCount(0);
      await page.setViewportSize({ width: 320, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(320);
      expect(
        (
          await new AxeBuilder({ page })
            .include("dialog[open]")
            .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
            .analyze()
        ).violations,
      ).toEqual([]);
      const submissions: { body: unknown; status: number }[] = [];
      await page.route(
        `**/api/quests/${fixture.quest.id}/runs`,
        async (route) => {
          if (route.request().method() !== "POST") {
            await route.continue();
            return;
          }
          const response = await route.fetch();
          submissions.push({
            body: route.request().postDataJSON(),
            status: response.status(),
          });
          if (submissions.length === 1) await route.abort();
          else await route.fulfill({ response });
        },
      );
      const start = dialog.getByRole("button", { name: "Start", exact: true });
      const preflight = page.waitForResponse(
        (response) =>
          response
            .url()
            .endsWith(`/api/quests/${fixture.quest.id}/runs/preflight`) &&
          response.request().method() === "POST",
      );
      await dialog
        .getByRole("button", { name: "Review assignment" })
        .press("Enter");
      await preflight;
      await expect(
        dialog.getByRole("heading", { name: "Review assignment" }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("heading", { name: "Review assignment" }),
      ).toBeFocused();
      expect(submissions).toEqual([]);
      await start.press("Enter");
      await expect(dialog.getByRole("alert")).toBeVisible();
      expect(submissions.map(({ status }) => status)).toEqual([201]);
      await start.press("Enter");
      await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
      expect(submissions).toEqual([
        {
          body: expect.objectContaining({
            preflightFingerprint: expect.any(String),
            agentId: expect.any(String),
          }),
          status: 201,
        },
        { body: submissions[0].body, status: 200 },
      ]);
      const technicalDetails = page
        .locator("summary")
        .filter({ hasText: "Technical details" });
      await technicalDetails.click();
      await page.getByText("Confirmed preflight", { exact: true }).click();
      await expect(
        page.getByText("Companion instructions", { exact: true }),
      ).toBeVisible();
      const detail = await json<RunDetail>(
        await request.get(`/api${new URL(page.url()).pathname}`),
      );
      expect(detail.run.goal).toBe("Draft a note for this assignment.");
      await expect(
        page.getByText("Completed awaiting review", { exact: true }),
      ).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.getByRole("heading", { name: "Draft to review" }),
      ).toBeVisible();
      for (const width of [320, 393, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.reload();
        const accept = page.getByRole("button", { name: "Accept result" });
        await expect(accept).toBeVisible();
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          `no horizontal overflow at ${width}px`,
        ).toBeTruthy();
        const nav = page.getByRole("navigation", { name: "Main navigation" });
        if (await nav.isVisible()) {
          const buttonBox = await accept.boundingBox();
          const navBox = await nav.boundingBox();
          expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(
            navBox!.y,
          );
        }
        if (width === 393 || width === 1440) {
          const axe = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
            .analyze();
          expect(axe.violations).toEqual([]);
        }
      }
      await page.getByRole("button", { name: "Accept result" }).click();
      await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
    } finally {
      const { agent } = await (await request.get(endpoint)).json();
      if (agent.defaultHarnessId !== companion.defaultHarnessId) {
        const restored = await request.patch(endpoint, {
          data: {
            version: agent.version,
            defaultHarnessId: companion.defaultHarnessId,
          },
        });
        expect(restored.ok()).toBeTruthy();
      }
      await archiveFixture(request, fixture.project);
    }
  });

  test("reviews delegation scope and supports keyboard context opt-outs", async ({
    page,
    request,
  }) => {
    const fixture = await createGroupedFixture(request, true);
    const options = await assignmentOptions(request, fixture.quest.id);
    const companion = options.agents.find(
      (entry) =>
        entry.capabilityIds.includes("write_draft") &&
        entry.capabilityIds.includes("read_library"),
    )!;
    expect(companion).toBeTruthy();
    const endpoint = `/api/crew/${companion.id}`;
    try {
      if (companion.defaultHarnessId !== "mock") {
        expect(
          (
            await request.patch(endpoint, {
              data: { version: companion.version, defaultHarnessId: "mock" },
            })
          ).ok(),
        ).toBeTruthy();
      }
      await page.goto(`/quests/${fixture.quest.id}`);
      await page.getByRole("button", { name: "Assign simulation" }).click();
      const dialog = page.getByRole("dialog", { name: "Assign simulation" });
      await expect(
        dialog.getByRole("checkbox", { name: "Include task notes" }),
      ).toBeChecked();
      await expect(
        dialog.getByRole("checkbox", { name: "Include parent quest context" }),
      ).toBeChecked();
      await expect(
        dialog.getByRole("checkbox", { name: "Include project context" }),
      ).toBeChecked();

      await dialog
        .getByRole("checkbox", { name: "Include task notes" })
        .press("Space");
      await dialog
        .getByRole("checkbox", { name: "Include parent quest context" })
        .press("Space");
      await dialog
        .getByRole("checkbox", { name: "Include project context" })
        .press("Space");
      await expect(
        dialog.getByRole("checkbox", { name: "Include task notes" }),
      ).not.toBeChecked();
      await expect(
        dialog.getByRole("checkbox", { name: "Include parent quest context" }),
      ).not.toBeChecked();
      await expect(
        dialog.getByRole("checkbox", { name: "Include project context" }),
      ).not.toBeChecked();
      await dialog
        .getByLabel("Goal")
        .fill("Draft a bounded delegation result.");
      await dialog
        .getByRole("checkbox", { name: fixture.item!.title })
        .press("Space");

      const preflight = page.waitForResponse(
        (response) =>
          response
            .url()
            .endsWith(`/api/quests/${fixture.quest.id}/runs/preflight`) &&
          response.request().method() === "POST",
      );
      await dialog
        .getByRole("button", { name: "Review assignment", exact: true })
        .press("Enter");
      const preflightResponse = await preflight;
      const preflightRequest = preflightResponse.request().postDataJSON();
      expect(preflightRequest).toMatchObject({
        includeQuestNotes: false,
        context: { quest: false, project: false },
        items: [{ id: fixture.item!.id, version: fixture.item!.version }],
      });
      await expect(
        dialog.getByRole("heading", { name: "Review assignment" }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("heading", { name: "Review assignment" }),
      ).toBeFocused();

      await dialog
        .getByRole("button", { name: "Edit assignment" })
        .press("Enter");
      await expect(
        dialog.getByRole("checkbox", { name: "Include task notes" }),
      ).not.toBeChecked();
      await expect(
        dialog.getByRole("checkbox", { name: "Include parent quest context" }),
      ).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    } finally {
      const { agent } = await (await request.get(endpoint)).json();
      if (agent.defaultHarnessId !== companion.defaultHarnessId) {
        expect(
          (
            await request.patch(endpoint, {
              data: {
                version: agent.version,
                defaultHarnessId: companion.defaultHarnessId,
              },
            })
          ).ok(),
        ).toBeTruthy();
      }
      await archiveFixture(request, fixture.project);
    }
  });
});
