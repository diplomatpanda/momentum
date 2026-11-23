import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; version: number; state: string; name: string };
type Quest = {
  id: string;
  version: number;
  status: string;
  title: string;
};
type LibraryItem = {
  id: string;
  version: number;
  title: string;
  body: string;
  originalUrl?: string | null;
};
type RunDetail = {
  run: {
    id: string;
    status: string;
    reviewState: string | null;
    version: number;
    scope: {
      items: { id: string; version: number; title: string; body: string }[];
    };
  };
  artifact: { body: string; checksum: string } | null;
};
type AssignmentOptions = {
  quest: { id: string; version: number; notes: string };
  agents: {
    id: string;
    version: number;
    capabilityIds: string[];
  }[];
  items: { id: string; version: number }[];
  workerAvailable: boolean;
};

const workerOptIn = process.env.MOMENTUM_WORKER_TEST === "1";
const screenshotOptIn = process.env.MOMENTUM_JOURNEY_SCREENSHOTS === "1";
const evidenceOptIn =
  process.env.MOMENTUM_JOURNEY_EVIDENCE === "1" || screenshotOptIn;

type AxeFinding = {
  id: string;
  impact: string | null;
  targets: string[][];
};

type JourneyEvidence = {
  journey: string;
  viewport: { width: number; height: number } | null;
  actions: string[];
  actionCount: number;
  paths: string[];
  states: string[];
  screenshots: string[];
  axeFindings: AxeFinding[];
};

function newEvidence(journey: string, page: Page): JourneyEvidence {
  return {
    journey,
    viewport: page.viewportSize(),
    actions: [],
    actionCount: 0,
    paths: [],
    states: [],
    screenshots: [],
    axeFindings: [],
  };
}

function sanitizedPath(page: Page) {
  return new URL(page.url()).pathname.replace(
    /[0-9a-f]{8}-[0-9a-f-]{27,}/gi,
    "<synthetic-id>",
  );
}

async function browserStep(
  page: Page,
  evidence: JourneyEvidence,
  label: string,
  action: () => Promise<void>,
) {
  await test.step(label, action);
  evidence.actions.push(label);
  evidence.actionCount += 1;
  evidence.paths.push(sanitizedPath(page));
}

async function collectAxe(page: Page, evidence: JourneyEvidence) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  evidence.axeFindings.push(
    ...violations.map(({ id, impact, nodes }) => ({
      id,
      impact: impact ?? null,
      targets: nodes.map(({ target }) => target.map(String)),
    })),
  );
}

async function maybeScreenshot(
  page: Page,
  testInfo: TestInfo,
  evidence: JourneyEvidence,
  name: string,
) {
  if (!screenshotOptIn) return;
  const safeName = name.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
  const path = testInfo.outputPath(`${safeName}.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(`${safeName}.png`, { path, contentType: "image/png" });
  evidence.screenshots.push(`${testInfo.project.name}/${safeName}.png`);
}

async function attachEvidence(testInfo: TestInfo, evidence: JourneyEvidence) {
  await testInfo.attach("journey-evidence.json", {
    body: JSON.stringify(evidence, null, 2),
    contentType: "application/json",
  });
}

async function createProject(
  request: APIRequestContext,
  label: string,
): Promise<Project> {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M15 synthetic ${label} ${crypto.randomUUID().slice(0, 8)}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createQuest(
  request: APIRequestContext,
  projectId: string,
  title: string,
  status: "ready" | "in_progress" = "ready",
  blockedReason?: string,
): Promise<Quest> {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `M15 synthetic ${title} ${crypto.randomUUID().slice(0, 8)}`,
      projectId,
      blockedReason,
    },
  });
  expect(response.status()).toBe(201);
  let quest = (await response.json()).quest as Quest;
  if (status !== "ready") {
    const moved = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: quest.version, status },
    });
    expect(moved.ok()).toBeTruthy();
    quest = (await moved.json()).quest as Quest;
  }
  return quest;
}

async function createLibraryItem(
  request: APIRequestContext,
): Promise<LibraryItem> {
  const sourceUrl = "https://example.test/m15-source";
  const response = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: sourceUrl,
      context: "M15 synthetic provenance context",
    },
  });
  expect(response.status()).toBe(201);
  const item = (await response.json()).item as LibraryItem;
  expect(item.originalUrl).toBe(sourceUrl);
  return item;
}

async function archiveProject(request: APIRequestContext, projectId: string) {
  const response = await request.get(`/api/projects/${projectId}`);
  if (!response.ok()) return;
  const view = (await response.json()) as {
    project: Project;
    quests: { id: string }[];
  };
  for (const quest of view.quests) {
    const runsResponse = await request.get(`/api/quests/${quest.id}/runs`);
    if (!runsResponse.ok()) continue;
    const { runs } = (await runsResponse.json()) as {
      runs: { id: string }[];
    };
    for (const run of runs) {
      const detailResponse = await request.get(`/api/runs/${run.id}`);
      if (!detailResponse.ok()) continue;
      const detail = (await detailResponse.json()) as RunDetail;
      const action = ["queued", "running", "awaiting_approval"].includes(
        detail.run.status,
      )
        ? "cancel"
        : detail.run.status === "completed" &&
            detail.run.reviewState === "pending"
          ? "discard"
          : null;
      if (action) {
        await request.post(`/api/runs/${run.id}/commands`, {
          data: {
            action,
            version: detail.run.version,
            requestId: crypto.randomUUID(),
          },
        });
      }
    }
  }
  if (view.project.state !== "archived") {
    await request.patch(`/api/projects/${projectId}`, {
      data: { version: view.project.version, state: "archived" },
    });
  }
}

async function waitForRun(
  request: APIRequestContext,
  runId: string,
): Promise<RunDetail> {
  const deadline = Date.now() + 30_000;
  let last: RunDetail | null = null;
  while (Date.now() < deadline) {
    const response = await request.get(`/api/runs/${runId}`);
    expect(response.ok()).toBeTruthy();
    last = (await response.json()) as RunDetail;
    if (last.run.status === "completed") return last;
    if (["failed", "blocked", "cancelled"].includes(last.run.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Synthetic M15 run did not complete: ${last?.run.status ?? "missing"}`,
  );
}

async function getGrantState(request: APIRequestContext, agentId: string) {
  const response = await request.get(`/api/crew/${agentId}/grants`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as {
    agent: { version: number };
    requested: string[];
  };
}

async function setGrant(
  request: APIRequestContext,
  agentId: string,
  capabilityId: string,
  enabled: boolean,
) {
  const state = await getGrantState(request, agentId);
  if (state.requested.includes(capabilityId) === enabled) return;
  const response = await request.patch(`/api/crew/${agentId}/grants`, {
    data: {
      capabilityId,
      enabled,
      version: state.agent.version,
    },
  });
  expect(response.ok()).toBeTruthy();
}

test.describe("M15-01 journey evidence", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !evidenceOptIn,
      "M15-01 is an opt-in evidence driver; set MOMENTUM_JOURNEY_EVIDENCE=1.",
    );
    test.skip(
      !isLocalTestTarget(baseURL),
      "M15 evidence uses a disposable local production database.",
    );
    test.skip(
      !process.env.DATABASE_URL ||
        process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
      "M15 evidence requires equal DATABASE_URL and TEST_DATABASE_URL.",
    );
  });

  test("captures offline, retries, and confirms the saved state", async ({
    page,
  }, testInfo) => {
    const evidence = newEvidence("capture-offline", page);
    let disconnected = true;
    await page.route("**/api/library**", async (route) => {
      if (route.request().method() !== "POST" || !disconnected) {
        await route.continue();
        return;
      }
      await route.abort("internetdisconnected");
    });
    try {
      await browserStep(page, evidence, "Open quick capture", async () => {
        await page.goto("/capture");
        await expect(
          page.getByRole("heading", { name: "Save something for later" }),
        ).toBeVisible();
      });
      await browserStep(
        page,
        evidence,
        "Enter a synthetic source URL",
        async () => {
          await page
            .getByLabel("What did you find?")
            .fill("https://example.test/m15-capture");
        },
      );
      await browserStep(
        page,
        evidence,
        "Submit while the Library is offline",
        async () => {
          await page.getByRole("button", { name: "Save to Library" }).click();
          await expect(page.getByRole("status")).toContainText(
            "Queued on this device",
          );
          evidence.states.push("queued on this device");
        },
      );
      await maybeScreenshot(page, testInfo, evidence, "capture-queued");
      disconnected = false;
      await browserStep(
        page,
        evidence,
        "Retry after reconnecting",
        async () => {
          await page.getByRole("button", { name: "Retry save" }).click();
          await expect(page.getByRole("status")).toContainText(
            "Saved to Library",
          );
          evidence.states.push("saved to Library");
        },
      );
      await maybeScreenshot(page, testInfo, evidence, "capture-saved");
      await browserStep(
        page,
        evidence,
        "Archive the synthetic capture with Undo",
        async () => {
          await page.getByRole("button", { name: "Undo" }).click();
          await expect(page.getByRole("status")).toContainText(
            "Capture archived",
          );
          evidence.states.push("capture archived through Undo");
        },
      );
      await collectAxe(page, evidence);
    } finally {
      await page.unroute("**/api/library**");
    }
    await attachEvidence(testInfo, evidence);
  });

  test("resumes a paused project and opens its next actionable quest", async ({
    page,
    request,
  }, testInfo) => {
    const evidence = newEvidence("project-resume", page);
    const project = await createProject(request, "resume");
    const candidate = await createQuest(
      request,
      project.id,
      "next actionable quest",
      "in_progress",
    );
    await createQuest(
      request,
      project.id,
      "manual blocker",
      "in_progress",
      "Waiting for a synthetic source",
    );
    try {
      const projectPath = `/quests/projects/${project.id}`;
      await browserStep(
        page,
        evidence,
        "Open the project overview",
        async () => {
          await page.goto(projectPath);
          await expect(
            page.getByRole("heading", { name: project.name }),
          ).toBeVisible();
        },
      );
      await browserStep(
        page,
        evidence,
        "Save the factual checkpoint",
        async () => {
          const resume = page.getByRole("region", {
            name: "Resume",
            exact: true,
          });
          await resume.getByRole("button", { name: "Save checkpoint" }).click();
          const dialog = page.getByRole("dialog", {
            name: "Project checkpoint",
          });
          await dialog
            .getByLabel("Last decision")
            .fill("Keep the synthetic first draft.");
          await dialog
            .getByLabel("Next action")
            .fill("Compare the synthetic source links.");
          await dialog
            .getByRole("button", { name: "Save checkpoint", exact: true })
            .click();
          await expect(resume.getByText("Saved a checkpoint.")).toBeVisible();
        },
      );
      const latest = (await (
        await request.get(`/api/projects/${project.id}`)
      ).json()) as {
        project: Project;
      };
      const paused = await request.patch(`/api/projects/${project.id}`, {
        data: { version: latest.project.version, state: "paused" },
      });
      expect(paused.ok()).toBeTruthy();
      await browserStep(
        page,
        evidence,
        "Return to the paused project",
        async () => {
          await page.reload();
          const resume = page.getByRole("region", {
            name: "Resume",
            exact: true,
          });
          await expect(
            page.getByText("Paused", { exact: true }).first(),
          ).toBeVisible();
          await expect(
            resume.getByRole("link", { name: candidate.title, exact: true }),
          ).toBeVisible();
          evidence.states.push("paused with checkpoint and next quest");
        },
      );
      await maybeScreenshot(page, testInfo, evidence, "resume-paused");
      await browserStep(
        page,
        evidence,
        "Resume the project and open its quest",
        async () => {
          const resume = page.getByRole("region", {
            name: "Resume",
            exact: true,
          });
          await resume.getByRole("button", { name: "Resume project" }).click();
          await expect(resume.getByText("Resumed the project.")).toBeVisible();
          await resume
            .getByRole("link", { name: candidate.title, exact: true })
            .click();
          await expect(page).toHaveURL(new RegExp(`/quests/${candidate.id}$`));
          evidence.states.push("project resumed");
        },
      );
      await collectAxe(page, evidence);
    } finally {
      await archiveProject(request, project.id);
    }
    await attachEvidence(testInfo, evidence);
  });

  test("opens a manual blocker from the quest board", async ({
    page,
    request,
  }, testInfo) => {
    const evidence = newEvidence("quest-blocker", page);
    const project = await createProject(request, "blocker");
    const quest = await createQuest(
      request,
      project.id,
      "blocked quest",
      "ready",
      "Waiting for the synthetic decision",
    );
    try {
      await browserStep(
        page,
        evidence,
        "Open the quest board and filter to the project",
        async () => {
          await page.goto("/quests");
          await expect(
            page.getByRole("heading", { name: "Quest board" }),
          ).toBeVisible();
          await page
            .getByRole("combobox", { name: "Project filter" })
            .selectOption(project.id);
          await page.getByRole("button", { name: "List", exact: true }).click();
          await expect(
            page.getByRole("link", { name: new RegExp(quest.title) }),
          ).toBeVisible();
          evidence.states.push("manual blocker visible on board");
        },
      );
      await maybeScreenshot(page, testInfo, evidence, "quest-blocker");
      await browserStep(
        page,
        evidence,
        "Open the blocked quest from the board",
        async () => {
          await page
            .getByRole("link", { name: new RegExp(quest.title) })
            .click();
          await expect(
            page.getByRole("heading", { name: quest.title }),
          ).toBeVisible();
          await expect(
            page.getByText(/Blocked · Waiting for the synthetic decision/),
          ).toBeVisible();
          evidence.states.push("manual blocker understood on detail");
        },
      );
      await collectAxe(page, evidence);
    } finally {
      await archiveProject(request, project.id);
    }
    await attachEvidence(testInfo, evidence);
  });

  test("inspects Library provenance and returns to linked quest", async ({
    page,
    request,
  }, testInfo) => {
    const evidence = newEvidence("library-provenance", page);
    const project = await createProject(request, "provenance");
    const quest = await createQuest(request, project.id, "linked quest");
    const item = await createLibraryItem(request);
    const linked = await request.post("/api/workspace-links", {
      data: { itemId: item.id, destinationId: quest.id, kind: "quest" },
    });
    expect(linked.ok()).toBeTruthy();
    try {
      await browserStep(
        page,
        evidence,
        "Open the saved Library source",
        async () => {
          await page.goto(`/library/${item.id}`);
          await expect(
            page.getByRole("heading", { name: item.title }),
          ).toBeVisible();
          await expect(
            page.getByRole("link", { name: "Open original URL" }),
          ).toHaveAttribute("href", "https://example.test/m15-source");
          await expect(
            page.getByRole("heading", { name: "Used in" }),
          ).toBeVisible();
          evidence.states.push("original URL and linked work visible");
        },
      );
      await maybeScreenshot(page, testInfo, evidence, "library-provenance");
      await browserStep(
        page,
        evidence,
        "Return to the canonical linked quest",
        async () => {
          await page
            .getByRole("link", { name: quest.title, exact: true })
            .click();
          await expect(page).toHaveURL(new RegExp(`/quests/${quest.id}$`));
          await expect(
            page.getByRole("heading", { name: "Library" }),
          ).toBeVisible();
          await expect(
            page.getByRole("link", { name: item.title, exact: true }),
          ).toBeVisible();
          evidence.states.push("quest retains canonical Library link");
        },
      );
      await collectAxe(page, evidence);
    } finally {
      await archiveProject(request, project.id);
      await request.patch(`/api/library/${item.id}`, {
        data: { version: item.version, status: "archived" },
      });
    }
    await attachEvidence(testInfo, evidence);
  });

  test("reviews a simulated artifact with selected sources and accepts it", async ({
    page,
    request,
    baseURL,
  }, testInfo) => {
    test.skip(
      !workerOptIn,
      "M15 run review evidence requires the opt-in local mock worker.",
    );
    expect(isLocalTestTarget(baseURL)).toBeTruthy();
    const evidence = newEvidence("run-review", page);
    const project = await createProject(request, "run-review");
    const quest = await createQuest(request, project.id, "review quest");
    const item = await createLibraryItem(request);
    const linked = await request.post("/api/workspace-links", {
      data: { itemId: item.id, destinationId: quest.id, kind: "quest" },
    });
    expect(linked.ok()).toBeTruthy();
    let agentProfile: { id: string; templateId: string } | undefined;
    let initialGrants:
      { agent: { version: number }; requested: string[] } | undefined;
    try {
      const optionsResponse = await request.get(`/api/quests/${quest.id}/runs`);
      expect(optionsResponse.ok()).toBeTruthy();
      let { options } = (await optionsResponse.json()) as {
        options: AssignmentOptions;
      };
      expect(options.workerAvailable).toBeTruthy();
      const crewResponse = await request.get("/api/crew");
      expect(crewResponse.ok()).toBeTruthy();
      const crew = (await crewResponse.json()) as {
        agents: { id: string; templateId: string }[];
      };
      agentProfile = crew.agents.find(
        ({ templateId }) => templateId === "scout",
      );
      expect(agentProfile).toBeTruthy();
      initialGrants = await getGrantState(request, agentProfile!.id);
      await setGrant(request, agentProfile!.id, "write_draft", true);
      await setGrant(request, agentProfile!.id, "read_library", true);
      const refreshedOptions = await request.get(
        `/api/quests/${quest.id}/runs`,
      );
      expect(refreshedOptions.ok()).toBeTruthy();
      options = (
        (await refreshedOptions.json()) as { options: AssignmentOptions }
      ).options;
      const agent = options.agents.find(({ id }) => id === agentProfile!.id);
      expect(agent).toBeTruthy();
      const assignment = {
        requestId: crypto.randomUUID(),
        questVersion: options.quest.version,
        agentId: agent!.id,
        agentVersion: agent!.version,
        harnessId: "mock",
        goal: "Draft a small synthetic result for review.",
        includeQuestNotes: true,
        items: [{ id: item.id, version: item.version }],
        capabilityIds: ["write_draft", "read_library"],
        scenario: "draft" as const,
      };
      const path = `/api/quests/${quest.id}/runs`;
      const preview = await request.post(`${path}/preflight`, {
        data: assignment,
      });
      expect(preview.ok()).toBeTruthy();
      const { preflight } = (await preview.json()) as {
        preflight: { fingerprint: string };
      };
      const assigned = await request.post(path, {
        data: { ...assignment, preflightFingerprint: preflight.fingerprint },
      });
      expect(assigned.status()).toBe(201);
      const runId = ((await assigned.json()) as { run: { id: string } }).run.id;
      const completed = await waitForRun(request, runId);
      expect(completed.artifact?.body).toBeTruthy();
      expect(completed.run.scope.items).toHaveLength(1);
      evidence.states.push(
        "completed awaiting review with one selected source",
      );

      await browserStep(
        page,
        evidence,
        "Open the completed run review",
        async () => {
          await page.goto(`/runs/${runId}`);
          await expect(
            page.getByText("Completed awaiting review"),
          ).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Durable artifact" }),
          ).toBeVisible();
          await expect(
            page.getByText("Supplied Library sources", { exact: true }),
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Accept result" }),
          ).toBeVisible();
        },
      );
      await maybeScreenshot(page, testInfo, evidence, "run-review");
      await browserStep(
        page,
        evidence,
        "Accept the reviewed artifact",
        async () => {
          await page.getByRole("button", { name: "Accept result" }).click();
          await expect(
            page.getByText("Accepted", { exact: true }),
          ).toBeVisible();
          evidence.states.push("artifact accepted explicitly");
        },
      );
      await collectAxe(page, evidence);
    } finally {
      await archiveProject(request, project.id);
      if (agentProfile && initialGrants) {
        for (const capabilityId of ["write_draft", "read_library"]) {
          await setGrant(
            request,
            agentProfile.id,
            capabilityId,
            initialGrants.requested.includes(capabilityId),
          );
        }
      }
      await request.patch(`/api/library/${item.id}`, {
        data: { version: item.version, status: "archived" },
      });
    }
    await attachEvidence(testInfo, evidence);
  });
});
