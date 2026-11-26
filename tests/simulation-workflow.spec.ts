import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Route,
} from "@playwright/test";

type Project = { id: string; version: number; state: string };
type Quest = { id: string; version: number; status: string; title: string };
type Item = { id: string; version: number; title: string };
type Agent = {
  id: string;
  name: string;
  version: number;
  capabilityIds: string[];
};
type AssignmentOptions = {
  quest: { id: string; title: string; version: number; notes: string };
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
    isLatestAttempt: boolean;
  };
  events: { type: string; sequence: number }[];
  artifact: { body: string; checksum: string } | null;
  approval: { id: string; status: string } | null;
};

const workerOptIn = process.env.MOMENTUM_WORKER_TEST === "1";

function localOnly(baseURL: string | undefined) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(
    new URL(baseURL ?? "http://127.0.0.1").hostname,
  );
}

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
  body: ReturnType<typeof assignment>,
) {
  const response = await request.post(`/api/quests/${questId}/runs`, {
    data: body,
  });
  return { response, body: (await response.json()) as { run: { id: string } } };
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
      !workerOptIn || !localOnly(baseURL),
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
      const body = assignment(options, agent);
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
      const body = assignment(options, agent, { scenario: "approval" });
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
          assignment(secondOptions, secondAgent, { scenario: "approval" }),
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
        const retryAssignment = assignment(
          retryOptions,
          chooseAgent(retryOptions),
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

  test("keeps review authoritative, preserves immutable artifacts, and creates revision history", async ({
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const agent = chooseAgent(options);
      const firstAssignment = assignment(options, agent);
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

      const reviseResponse = await request.post(
        `/api/runs/${created.body.run.id}/commands`,
        {
          data: {
            requestId: crypto.randomUUID(),
            version: completed.run.version,
            action: "revise",
            note: "Make the next draft more concise.",
            assignment: {
              ...firstAssignment,
              requestId: undefined,
              questVersion: questAfterRun.version,
              goal: "Draft a more concise simulated result.",
              scenario: "draft",
            },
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

  test("reloads a stale second review client after the first client accepts", async ({
    page,
    request,
  }) => {
    const fixture = await createFixture(request);
    const secondPage = await page.context().newPage();
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const created = await postAssignment(
        request,
        fixture.quest.id,
        assignment(options, chooseAgent(options)),
      );
      const completed = await waitForRun(
        request,
        created.body.run.id,
        (detail) => detail.run.status === "completed",
        "completed two-client review",
      );
      const originalArtifact = completed.artifact?.body;
      expect(originalArtifact).toBeTruthy();

      await Promise.all([
        page.goto(`/runs/${created.body.run.id}`),
        secondPage.goto(`/runs/${created.body.run.id}`),
      ]);
      for (const clientPage of [page, secondPage]) {
        await expect(
          clientPage.getByText("Completed awaiting review", { exact: true }),
        ).toBeVisible({ timeout: 10_000 });
        await expect(
          clientPage.getByRole("button", { name: "Accept result" }),
        ).toBeVisible();
        await expect(
          clientPage.getByRole("button", { name: "Request changes" }),
        ).toBeVisible();
        await expect(
          clientPage.getByRole("button", { name: "Discard result" }),
        ).toBeVisible();
      }

      await page.getByRole("button", { name: "Accept result" }).click();
      await expect(page.getByText("Accepted", { exact: true })).toBeVisible();

      await secondPage.getByRole("button", { name: "Discard result" }).click();
      await expect(
        secondPage.getByText(
          "The simulation advanced. Review its current state and try again.",
          { exact: false },
        ),
      ).toBeVisible();
      await expect(
        secondPage.getByText("Accepted", { exact: true }),
      ).toBeVisible();
      for (const action of [
        "Accept result",
        "Request changes",
        "Discard result",
      ]) {
        await expect(
          secondPage.getByRole("button", { name: action }),
        ).toHaveCount(0);
      }

      const final = await json<RunDetail>(
        await request.get(`/api/runs/${created.body.run.id}`),
      );
      expect(final.run.reviewState).toBe("accepted");
      expect(final.artifact?.body).toBe(originalArtifact);
      await expect(
        page.getByRole("button", { name: "Accept result" }),
      ).toHaveCount(0);
    } finally {
      await secondPage.close();
      await archiveFixture(request, fixture.project);
    }
  });

  test("reloads a stale review and retries the read without stale controls", async ({
    page,
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const body = assignment(options, chooseAgent(options));
      const created = await postAssignment(request, fixture.quest.id, body);
      const completed = await waitForRun(
        request,
        created.body.run.id,
        (detail) => detail.run.status === "completed",
        "completed stale-review run",
      );

      await page.goto(`/runs/${created.body.run.id}`);
      await expect(
        page.getByText("Completed awaiting review", { exact: true }),
      ).toBeVisible({ timeout: 10_000 });

      const fresh = await json<RunDetail>(
        await request.get(`/api/runs/${created.body.run.id}`),
      );
      const accepted = await request.post(
        `/api/runs/${created.body.run.id}/commands`,
        {
          data: {
            requestId: crypto.randomUUID(),
            version: fresh.run.version,
            action: "accept",
          },
        },
      );
      expect(accepted.ok()).toBeTruthy();

      let failRead = true;
      const runPath = `**/api/runs/${created.body.run.id}`;
      const failRefresh = async (route: Route) => {
        if (failRead) {
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: "Read unavailable." }),
          });
        } else {
          await route.continue();
        }
      };
      await page.route(runPath, failRefresh);
      await page.getByRole("button", { name: "Accept result" }).click();
      await expect(
        page.getByText(
          "The simulation advanced. Review its current state and try again.",
          {
            exact: false,
          },
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Accept result" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Try again" }),
      ).toBeVisible();

      failRead = false;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
      await page.unroute(runPath, failRefresh);
      expect(completed.run.reviewState).toBe("pending");
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("only the latest attempt exposes retry and accepts no historical retry", async ({
    page,
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
      const options = await assignmentOptions(request, fixture.quest.id);
      const first = await postAssignment(
        request,
        fixture.quest.id,
        assignment(options, chooseAgent(options)),
      );
      const running = await waitForRun(
        request,
        first.body.run.id,
        (detail) =>
          ["queued", "running", "awaiting_approval"].includes(
            detail.run.status,
          ),
        "open first attempt",
      );
      await cancelRun(request, first.body.run.id, running);
      const cancelled = await waitForRun(
        request,
        first.body.run.id,
        (detail) => detail.run.status === "cancelled",
        "cancelled first attempt",
      );

      const retryOptions = await assignmentOptions(request, fixture.quest.id);
      const retryAssignment = assignment(
        retryOptions,
        chooseAgent(retryOptions),
      );
      const retry = await request.post(
        `/api/runs/${cancelled.run.id}/commands`,
        {
          data: {
            requestId: retryAssignment.requestId,
            version: cancelled.run.version,
            action: "retry",
            assignment: retryAssignment,
          },
        },
      );
      expect(retry.ok()).toBeTruthy();
      const latestId = (await retry.json()).run.id as string;
      const latest = await json<RunDetail>(
        await request.get(`/api/runs/${latestId}`),
      );
      expect(latest.run.isLatestAttempt).toBeTruthy();
      const historical = await json<RunDetail>(
        await request.get(`/api/runs/${cancelled.run.id}`),
      );
      expect(historical.run.isLatestAttempt).toBeFalsy();

      const historicalRetry = await request.post(
        `/api/runs/${cancelled.run.id}/commands`,
        {
          data: {
            requestId: crypto.randomUUID(),
            version: historical.run.version,
            action: "retry",
            assignment: retryAssignment,
          },
        },
      );
      expect(historicalRetry.status()).toBe(409);
      expect((await historicalRetry.json()).error).toMatch(/latest attempt/i);

      await page.goto(`/runs/${cancelled.run.id}`);
      await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: /Retry simulation|Retry execution/ }),
      ).toHaveCount(0);
      expect(latestId).not.toBe(cancelled.run.id);
    } finally {
      await archiveFixture(request, fixture.project);
    }
  });

  test("assigns from the quest UI, approves the demo, and stays accessible on mobile", async ({
    page,
    request,
  }) => {
    const fixture = await createFixture(request);
    try {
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
      await dialog.getByLabel("Goal").fill("Review this simulated assignment.");
      const picker = dialog.getByRole("combobox", {
        name: "Companion",
        exact: true,
      });
      await picker.selectOption(
        chooseAgent(await assignmentOptions(request, fixture.quest.id)).id,
      );
      await dialog.getByLabel("Scenario").selectOption("approval");
      await dialog.getByRole("button", { name: "Start simulated run" }).click();
      await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/);
      await expect(
        page.getByText("Awaiting approval", { exact: true }),
      ).toBeVisible({
        timeout: 20_000,
      });
      await page.getByRole("button", { name: "Approve" }).click();
      await expect(
        page.getByText("Completed awaiting review", { exact: true }),
      ).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.getByRole("heading", { name: "Durable artifact" }),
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
      await archiveFixture(request, fixture.project);
    }
  });
});
