import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isLocalTestTarget } from "./local-test-target";
import {
  M16_FRICTION_THRESHOLDS,
  M16_REPETITIONS,
  type M16Journey,
} from "./m16-friction-thresholds";

type Project = { id: string; version: number; state: string; name: string };
type Quest = {
  id: string;
  version: number;
  status: string;
  title: string;
  sourceItemId?: string | null;
};
type LibraryItem = {
  id: string;
  version: number;
  title: string;
  originalUrl?: string | null;
};
type RunDetail = {
  run: {
    id: string;
    status: string;
    reviewState: string | null;
    version: number;
    scope: { items: { id: string; version: number }[] };
  };
  artifact: { body: string; checksum: string } | null;
};
type AssignmentOptions = {
  quest: { id: string; version: number; notes: string };
  agents: {
    id: string;
    version: number;
    capabilityIds: string[];
    templateId?: string;
  }[];
  items: { id: string; version: number }[];
  workerAvailable: boolean;
};

type MetricCounts = {
  durationMs: number;
  taps: number;
  keyboardActivations: number;
  fieldsEntered: number;
  navigationChanges: number;
  offlineRecoveries: number;
  conflictRecoveries: number;
};

type RawMetric = MetricCounts & { segments: Record<string, MetricCounts> };

type AggregateMetric = {
  journey: M16Journey;
  viewport: "phone" | "desktop";
  startScreen: string;
  repetitions: number;
  durationMs: { median: number; p95: number };
  taps: { median: number; max: number };
  keyboardActivations: { median: number; max: number };
  fieldsEntered: { median: number; max: number };
  navigationChanges: { median: number; max: number };
  offlineRecoveries: number;
  conflictRecoveries: number;
  segments: Record<
    string,
    {
      durationMs: { median: number; p95: number };
      taps: { median: number; max: number };
      keyboardActivations: { median: number; max: number };
      fieldsEntered: { median: number; max: number };
      navigationChanges: { median: number; max: number };
    }
  >;
};

const workerOptIn = process.env.MOMENTUM_WORKER_TEST === "1";
const evidenceOptIn = process.env.MOMENTUM_M16_EVIDENCE === "1";
const afterOptIn = process.env.MOMENTUM_M16_AFTER === "1";
const repetitions = Math.max(
  1,
  Math.min(
    5,
    Number.parseInt(
      process.env.MOMENTUM_M16_REPETITIONS ?? String(M16_REPETITIONS),
      10,
    ) || M16_REPETITIONS,
  ),
);

test.use({ screenshot: "off", trace: "off" });

const measuredPages = new WeakSet<Page>();
const fullNavigationChanges = new WeakMap<Page, number>();
const navigationPaths = new WeakMap<Page, string>();

async function evidencePathFor(
  testInfo: { outputPath: (name: string) => string },
  filename: string,
  viewport: "phone" | "desktop",
) {
  const evidenceDir = process.env.MOMENTUM_M16_EVIDENCE_DIR;
  if (!evidenceDir) return testInfo.outputPath(filename);
  await mkdir(evidenceDir, { recursive: true });
  return join(evidenceDir, filename.replace(".json", `-${viewport}.json`));
}

function percentile(values: number[], percentileValue: number) {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.ceil((percentileValue / 100) * sorted.length) - 1,
  );
  return sorted[Math.max(0, index)];
}

function aggregate(
  journey: M16Journey,
  viewport: "phone" | "desktop",
  startScreen: string,
  samples: RawMetric[],
): AggregateMetric {
  const values = (key: keyof MetricCounts) =>
    samples.map((sample) => sample[key]);
  const aggregateCounts = (segmentSamples: MetricCounts[]) => {
    const segmentValues = (key: keyof MetricCounts) =>
      segmentSamples.map((sample) => sample[key]);
    return {
      durationMs: {
        median: percentile(segmentValues("durationMs"), 50),
        p95: percentile(segmentValues("durationMs"), 95),
      },
      taps: {
        median: percentile(segmentValues("taps"), 50),
        max: Math.max(...segmentValues("taps")),
      },
      keyboardActivations: {
        median: percentile(segmentValues("keyboardActivations"), 50),
        max: Math.max(...segmentValues("keyboardActivations")),
      },
      fieldsEntered: {
        median: percentile(segmentValues("fieldsEntered"), 50),
        max: Math.max(...segmentValues("fieldsEntered")),
      },
      navigationChanges: {
        median: percentile(segmentValues("navigationChanges"), 50),
        max: Math.max(...segmentValues("navigationChanges")),
      },
    };
  };
  const segmentNames = [
    ...new Set(samples.flatMap((sample) => Object.keys(sample.segments))),
  ];
  return {
    journey,
    viewport,
    startScreen,
    repetitions: samples.length,
    durationMs: {
      median: percentile(values("durationMs"), 50),
      p95: percentile(values("durationMs"), 95),
    },
    taps: {
      median: percentile(values("taps"), 50),
      max: Math.max(...values("taps")),
    },
    keyboardActivations: {
      median: percentile(values("keyboardActivations"), 50),
      max: Math.max(...values("keyboardActivations")),
    },
    fieldsEntered: {
      median: percentile(values("fieldsEntered"), 50),
      max: Math.max(...values("fieldsEntered")),
    },
    navigationChanges: {
      median: percentile(values("navigationChanges"), 50),
      max: Math.max(...values("navigationChanges")),
    },
    offlineRecoveries: Math.max(...values("offlineRecoveries")),
    conflictRecoveries: Math.max(...values("conflictRecoveries")),
    segments: Object.fromEntries(
      segmentNames.map((name) => [
        name,
        aggregateCounts(
          samples
            .map((sample) => sample.segments[name])
            .filter((segment): segment is MetricCounts => Boolean(segment)),
        ),
      ]),
    ),
  };
}

async function installMeter(page: Page) {
  fullNavigationChanges.set(page, 0);
  navigationPaths.set(page, "");
  page.on("framenavigated", (frame) => {
    if (frame !== page.mainFrame() || !measuredPages.has(page)) return;
    const nextPath =
      new URL(frame.url()).pathname + new URL(frame.url()).search;
    if (nextPath === navigationPaths.get(page)) return;
    fullNavigationChanges.set(page, (fullNavigationChanges.get(page) ?? 0) + 1);
    navigationPaths.set(page, nextPath);
  });
  await page.addInitScript(() => {
    type Meter = {
      taps: number;
      keyboardActivations: number;
      fields: Set<string>;
      navigationChanges: number;
      measuring: boolean;
    };
    const meter: Meter = {
      taps: 0,
      keyboardActivations: 0,
      fields: new Set(),
      navigationChanges: 0,
      measuring: false,
    };
    (window as Window & { __m16?: Meter }).__m16 = meter;
    const fieldKey = (element: HTMLElement) =>
      element.id ||
      element.getAttribute("name") ||
      element.getAttribute("aria-label") ||
      element.tagName;
    document.addEventListener(
      "pointerup",
      (event) => {
        if (!meter.measuring) return;
        const element = (event.target as HTMLElement | null)?.closest(
          "button, a[href], [role=button], select, input, textarea",
        );
        if (element) meter.taps += 1;
      },
      true,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (!meter.measuring || !["Enter", " "].includes(event.key)) return;
        const element = (event.target as HTMLElement | null)?.closest(
          "button, a[href], [role=button], select, input, textarea",
        );
        if (element) meter.keyboardActivations += 1;
      },
      true,
    );
    document.addEventListener(
      "input",
      (event) => {
        if (!meter.measuring) return;
        const element = event.target as HTMLElement | null;
        if (element?.matches("input, textarea"))
          meter.fields.add(fieldKey(element));
      },
      true,
    );
  });
}

async function beginMeasurement(page: Page) {
  measuredPages.add(page);
  fullNavigationChanges.set(page, 0);
  navigationPaths.set(
    page,
    new URL(page.url()).pathname + new URL(page.url()).search,
  );
  await page.evaluate(() => {
    const meter = (
      window as Window & {
        __m16?: {
          taps: number;
          keyboardActivations: number;
          fields: Set<string>;
          navigationChanges: number;
          measuring: boolean;
        };
      }
    ).__m16;
    if (!meter) throw new Error("M16 interaction meter was not installed.");
    meter.taps = 0;
    meter.keyboardActivations = 0;
    meter.fields = new Set();
    meter.navigationChanges = 0;
    meter.measuring = true;
  });
}

async function readMeasurement(
  page: Page,
  durationMs: number,
): Promise<RawMetric> {
  const fullNavigations = fullNavigationChanges.get(page) ?? 0;
  measuredPages.delete(page);
  return page
    .evaluate((duration) => {
      const meter = (
        window as Window & {
          __m16?: {
            taps: number;
            keyboardActivations: number;
            fields: Set<string>;
            navigationChanges: number;
            measuring: boolean;
          };
        }
      ).__m16;
      if (!meter) throw new Error("M16 interaction meter was not installed.");
      meter.measuring = false;
      return {
        durationMs: Math.round(duration),
        taps: meter.taps,
        keyboardActivations: meter.keyboardActivations,
        fieldsEntered: meter.fields.size,
        navigationChanges: meter.navigationChanges,
        offlineRecoveries: 0,
        conflictRecoveries: 0,
        segments: {},
      };
    }, durationMs)
    .then((metric) => ({
      ...metric,
      navigationChanges: metric.navigationChanges + fullNavigations,
    }));
}

async function createProject(
  request: APIRequestContext,
  label: string,
): Promise<Project> {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M16 synthetic ${label} ${crypto.randomUUID().slice(0, 8)}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createQuest(
  request: APIRequestContext,
  projectId: string,
  label: string,
  status: "ready" | "in_progress" = "ready",
  blockedReason?: string,
): Promise<Quest> {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `M16 synthetic ${label} ${crypto.randomUUID().slice(0, 8)}`,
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

async function createLibraryItem(request: APIRequestContext) {
  const response = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: "https://example.test/m16-source",
      context: "M16 synthetic provenance context",
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as LibraryItem;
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
    const { runs } = (await runsResponse.json()) as { runs: { id: string }[] };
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

async function waitForRun(request: APIRequestContext, runId: string) {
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
    `Synthetic M16 run did not complete: ${last?.run.status ?? "missing"}`,
  );
}

async function setGrant(
  request: APIRequestContext,
  agentId: string,
  capabilityId: string,
  enabled: boolean,
) {
  const stateResponse = await request.get(`/api/crew/${agentId}/grants`);
  expect(stateResponse.ok()).toBeTruthy();
  const state = (await stateResponse.json()) as {
    agent: { version: number };
    requested: string[];
  };
  if (state.requested.includes(capabilityId) === enabled) return;
  const response = await request.patch(`/api/crew/${agentId}/grants`, {
    data: { capabilityId, enabled, version: state.agent.version },
  });
  expect(response.ok()).toBeTruthy();
}

async function capture(
  page: Page,
  request: APIRequestContext,
): Promise<RawMetric> {
  const sourceUrl = `https://example.test/m16-capture-${crypto.randomUUID()}`;
  let disconnected = true;
  await page.route("**/api/library**", async (route) => {
    if (route.request().method() !== "POST" || !disconnected) {
      await route.continue();
      return;
    }
    await route.abort("internetdisconnected");
  });
  try {
    await page.goto("/?capture=1");
    const captureDialog = page.getByRole("dialog", { name: "Quick capture" });
    await expect(captureDialog).toBeVisible();
    await captureDialog;
    await beginMeasurement(page);
    const started = performance.now();
    await captureDialog.locator("#capture-input").fill(sourceUrl);
    await captureDialog
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "Queued on this device" }),
    ).toBeVisible();
    disconnected = false;
    await page.getByRole("button", { name: "Capture", exact: true }).click();
    await captureDialog
      .getByText("Queued captures (1)", { exact: true })
      .click();
    await captureDialog.getByRole("button", { name: "Retry sync" }).click();
    await expect(
      captureDialog.getByText("Queued captures", { exact: false }),
    ).toHaveCount(0);
    await captureDialog
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(
      page.getByRole("link", { name: "Open Scratch" }),
    ).toBeVisible();
    const metric = await readMeasurement(page, performance.now() - started);
    metric.offlineRecoveries = 1;
    const listed = await request.get("/api/library?q=m16-capture");
    expect(listed.ok()).toBeTruthy();
    const listedItems = (await listed.json()).items as LibraryItem[];
    const matchingItems = listedItems.filter(
      (candidate) => candidate.originalUrl === sourceUrl,
    );
    expect(matchingItems).toHaveLength(1);
    const item = matchingItems[0];
    if (afterOptIn) {
      await beginMeasurement(page);
      const directStarted = performance.now();
      await page.getByRole("link", { name: "Open Scratch" }).click();
      await page.locator(`a[href="/library/${item!.id}"]`).click();
      await page.getByRole("button", { name: "Make task" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/quests\\?new=quest&sourceItemId=${item!.id}$`),
      );
      const dialog = page.getByRole("dialog", { name: "New task" });
      await expect(dialog).toBeVisible();
      const directMetric = await readMeasurement(
        page,
        performance.now() - directStarted,
      );
      metric.segments.captureToQuestDraft = directMetric;
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await page.goto("/?capture=1");
      await expect(captureDialog).toBeVisible();
      await request.patch(`/api/library/${item!.id}`, {
        data: { version: item!.version, status: "archived" },
      });
      return metric;
    }
    await beginMeasurement(page);
    const followupStarted = performance.now();
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Library", exact: true }),
    ).toBeVisible();
    await page.locator(`a[href="/library/${item!.id}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/library/${item!.id}$`));
    await expect(
      page.getByRole("heading", { name: item!.title, level: 1 }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Make task" }).click();
    const dialog = page.getByRole("dialog", { name: "Make task" });
    await dialog.getByLabel("Title").fill("M16 synthetic source quest");
    await dialog.getByRole("button", { name: "Create task" }).click();
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]+$/);
    const createdQuestId = new URL(page.url()).pathname.slice("/tasks/".length);
    const createdQuest = await request.get(`/api/quests/${createdQuestId}`);
    expect(createdQuest.ok()).toBeTruthy();
    expect(
      ((await createdQuest.json()) as { quest: Quest }).quest.sourceItemId,
    ).toBe(item.id);
    metric.segments.savedToQuestDraft = await readMeasurement(
      page,
      performance.now() - followupStarted,
    );
    await page.goto("/?capture=1");
    await expect(captureDialog).toBeVisible();
    await request.patch(`/api/library/${item!.id}`, {
      data: { version: item!.version, status: "archived" },
    });
    return metric;
  } finally {
    await page.unroute("**/api/library**");
  }
}

async function resume(
  page: Page,
  request: APIRequestContext,
): Promise<RawMetric> {
  const project = await createProject(request, "resume");
  const candidate = await createQuest(
    request,
    project.id,
    "next actionable",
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
    const current = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project as Project;
    const checkpoint = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: current.version,
        checkpoint: {
          lastDecision: "Keep the synthetic draft.",
          nextAction: "Compare the synthetic sources.",
        },
      },
    });
    expect(checkpoint.ok()).toBeTruthy();
    const paused = (await checkpoint.json()).project as Project;
    const pausedResponse = await request.patch(`/api/projects/${project.id}`, {
      data: { version: paused.version, state: "paused" },
    });
    expect(pausedResponse.ok()).toBeTruthy();
    const activeAgain = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project as Project;
    const activeResponse = await request.patch(`/api/projects/${project.id}`, {
      data: { version: activeAgain.version, state: "active" },
    });
    expect(activeResponse.ok()).toBeTruthy();
    await page.goto(`/quests/projects/${project.id}`);
    const nextTask = page
      .getByRole("region", { name: "Resume", exact: true })
      .getByRole("link", { name: candidate.title, exact: true });
    await expect(nextTask).toBeVisible();
    await beginMeasurement(page);
    const activeResumeStarted = performance.now();
    await nextTask.click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${candidate.id}$`));
    const activeResumeMetric = await readMeasurement(
      page,
      performance.now() - activeResumeStarted,
    );
    await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: (
          (await (await request.get(`/api/projects/${project.id}`)).json())
            .project as Project
        ).version,
        state: "paused",
      },
    });
    await page.goto(`/quests/projects/${project.id}`);
    const resumeRegion = page.getByRole("region", {
      name: "Resume",
      exact: true,
    });
    await expect(
      resumeRegion.getByRole("button", { name: "Resume project" }),
    ).toBeVisible();
    await beginMeasurement(page);
    const started = performance.now();
    await resumeRegion.getByRole("button", { name: "Resume project" }).click();
    await expect(resumeRegion.getByText("Resumed the project.")).toBeVisible();
    await resumeRegion
      .getByRole("link", { name: candidate.title, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${candidate.id}$`));
    const metric = await readMeasurement(page, performance.now() - started);
    await page.goto(`/quests/projects/${project.id}`);
    await expect(
      page.getByRole("heading", { name: project.name }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Edit checkpoint" }),
    ).toBeVisible();
    await beginMeasurement(page);
    const conflictStarted = performance.now();
    await page.getByRole("button", { name: "Edit checkpoint" }).click();
    const conflictDialog = page.getByRole("dialog", {
      name: "Project checkpoint",
    });
    await conflictDialog
      .getByLabel("Last decision")
      .fill("Keep the local synthetic draft.");
    await conflictDialog
      .getByRole("textbox", { name: "Next action", exact: true })
      .fill("Review the local synthetic source.");
    const currentProject = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project as Project;
    const concurrent = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: currentProject.version,
        checkpoint: {
          lastDecision: "Keep the concurrent synthetic draft.",
          nextAction: "Review the concurrent synthetic source.",
        },
      },
    });
    expect(concurrent.ok()).toBeTruthy();
    await conflictDialog
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    await expect(conflictDialog.getByRole("alert")).toContainText(
      "This project changed",
    );
    await expect(
      conflictDialog.getByRole("region", { name: "Latest saved checkpoint" }),
    ).toBeVisible();
    await conflictDialog
      .getByRole("button", { name: "Save my checkpoint", exact: true })
      .click();
    await expect(conflictDialog).toBeHidden();
    const conflictMetric = await readMeasurement(
      page,
      performance.now() - conflictStarted,
    );
    metric.conflictRecoveries = 1;
    metric.segments.staleCheckpointRecovery = conflictMetric;
    metric.segments.activeProjectToTask = activeResumeMetric;
    return metric;
  } finally {
    await archiveProject(request, project.id);
  }
}

async function questBlocker(
  page: Page,
  request: APIRequestContext,
): Promise<RawMetric> {
  const project = await createProject(request, "blocker");
  const quest = await createQuest(
    request,
    project.id,
    "blocked",
    "ready",
    "Waiting for the synthetic decision",
  );
  try {
    await page.goto("/quests");
    await expect(
      page.getByRole("heading", { name: "Tasks", exact: true }),
    ).toBeVisible();
    await beginMeasurement(page);
    const started = performance.now();
    await page
      .getByRole("combobox", { name: "Project filter" })
      .selectOption(project.id);
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    await page
      .getByRole("button", { name: new RegExp(quest.title) })
      .and(page.locator("[aria-expanded]"))
      .click();
    await page.getByRole("link", { name: "Open task" }).click();
    await expect(
      page.getByRole("heading", { name: quest.title }),
    ).toBeVisible();
    await expect(
      page.getByText(/Blocked · Waiting for the synthetic decision/),
    ).toBeVisible();
    return readMeasurement(page, performance.now() - started);
  } finally {
    await archiveProject(request, project.id);
  }
}

async function libraryProvenance(
  page: Page,
  request: APIRequestContext,
): Promise<RawMetric> {
  const project = await createProject(request, "provenance");
  const quest = await createQuest(request, project.id, "linked quest");
  const item = await createLibraryItem(request);
  const linked = await request.post("/api/workspace-links", {
    data: { itemId: item.id, destinationId: quest.id, kind: "quest" },
  });
  expect(linked.ok()).toBeTruthy();
  try {
    await page.goto(`/library/${item.id}`);
    await expect(page.getByRole("heading", { name: item.title })).toBeVisible();
    await beginMeasurement(page);
    const started = performance.now();
    await page.getByRole("link", { name: quest.title, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${quest.id}$`));
    await expect(
      page.getByRole("link", { name: item.title, exact: true }),
    ).toBeVisible();
    return readMeasurement(page, performance.now() - started);
  } finally {
    await archiveProject(request, project.id);
    const current = (
      await (await request.get(`/api/library/${item.id}`)).json()
    ).item as LibraryItem;
    await request.patch(`/api/library/${item.id}`, {
      data: { version: current.version, status: "archived" },
    });
  }
}

async function runReview(
  page: Page,
  request: APIRequestContext,
): Promise<RawMetric> {
  const project = await createProject(request, "run-review");
  const quest = await createQuest(request, project.id, "review quest");
  const item = await createLibraryItem(request);
  const linked = await request.post("/api/workspace-links", {
    data: { itemId: item.id, destinationId: quest.id, kind: "quest" },
  });
  expect(linked.ok()).toBeTruthy();
  let agentId: string | undefined;
  let grants: { agent: { version: number }; requested: string[] } | undefined;
  let projectShortcutMetric: RawMetric | undefined;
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
    agentId = crew.agents.find(({ templateId }) => templateId === "scout")?.id;
    expect(agentId).toBeTruthy();
    const grantsResponse = await request.get(`/api/crew/${agentId}/grants`);
    expect(grantsResponse.ok()).toBeTruthy();
    grants = (await grantsResponse.json()) as {
      agent: { version: number };
      requested: string[];
    };
    await setGrant(request, agentId!, "write_draft", true);
    await setGrant(request, agentId!, "read_library", true);
    const refreshed = await request.get(`/api/quests/${quest.id}/runs`);
    expect(refreshed.ok()).toBeTruthy();
    options = ((await refreshed.json()) as { options: AssignmentOptions })
      .options;
    const agent = options.agents.find(({ id }) => id === agentId);
    expect(agent).toBeTruthy();
    const assignment = {
      requestId: crypto.randomUUID(),
      questVersion: options.quest.version,
      agentId,
      agentVersion: agent!.version,
      harnessId: "mock",
      goal: "Draft a synthetic result for review.",
      includeQuestNotes: true,
      items: [{ id: item.id, version: item.version }],
      capabilityIds: ["write_draft", "read_library"],
      scenario: "draft" as const,
    };
    const path = `/api/quests/${quest.id}/runs`;
    const previewResponse = await request.post(`${path}/preflight`, {
      data: assignment,
    });
    expect(previewResponse.ok()).toBeTruthy();
    const { preflight } = (await previewResponse.json()) as {
      preflight: { fingerprint: string };
    };
    const assigned = await request.post(path, {
      data: { ...assignment, preflightFingerprint: preflight.fingerprint },
    });
    expect(assigned.status()).toBe(201);
    const runId = ((await assigned.json()) as { run: { id: string } }).run.id;
    const completed = await waitForRun(request, runId);
    expect(completed.artifact?.body).toBeTruthy();
    if (afterOptIn) {
      await page.goto(`/quests/projects/${project.id}`);
      const shortcut = page.locator(".workspace-review-shortcut");
      await expect(
        shortcut.getByRole("heading", { name: "Needs review" }),
      ).toBeVisible();
      const reviewLink = shortcut.getByRole("link", {
        name: "Open full review",
        exact: true,
      });
      await expect(reviewLink).toHaveAttribute("href", `/runs/${runId}`);
      await beginMeasurement(page);
      const shortcutStarted = performance.now();
      await reviewLink.click();
      await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`));
      await expect(
        page.getByRole("heading", { name: "Draft to review" }),
      ).toBeVisible();
      projectShortcutMetric = await readMeasurement(
        page,
        performance.now() - shortcutStarted,
      );
    }
    await page.goto("/runs?lane=review&harnessId=mock");
    const openRun = page
      .getByRole("listitem")
      .filter({ hasText: quest.title })
      .getByRole("link", { name: "Open run" });
    await expect(openRun).toBeVisible();
    await beginMeasurement(page);
    const controlsStarted = performance.now();
    if (page.viewportSize()?.width && page.viewportSize()!.width < 700)
      await openRun.tap();
    else await openRun.click();
    await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`));
    await expect(page.getByText("Completed awaiting review")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Draft to review" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Accept result" }),
    ).toBeVisible();
    const controlsMetric = await readMeasurement(
      page,
      performance.now() - controlsStarted,
    );
    await beginMeasurement(page);
    const started = performance.now();
    const revise = page.getByRole("button", { name: "Request changes" });
    await revise.focus();
    await revise.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog
      .getByPlaceholder("What should change in the next draft?")
      .fill("Make the synthetic draft concise.");
    await dialog.getByRole("button", { name: "Review assignment" }).click();
    await dialog.getByRole("button", { name: "Start revision" }).click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname.startsWith("/runs/") && !url.pathname.endsWith(runId),
    );
    const revisionPath = new URL(page.url()).pathname;
    await waitForRun(request, revisionPath.slice("/runs/".length));
    await page.getByRole("button", { name: "Accept result" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: /^Accepted$/ }),
    ).toBeVisible();
    const metric = await readMeasurement(page, performance.now() - started);
    metric.segments.visibleReviewControls = controlsMetric;
    if (projectShortcutMetric)
      metric.segments.projectReviewShortcut = projectShortcutMetric;
    return metric;
  } finally {
    await archiveProject(request, project.id);
    if (agentId && grants) {
      for (const capabilityId of ["write_draft", "read_library"]) {
        await setGrant(
          request,
          agentId,
          capabilityId,
          grants.requested.includes(capabilityId),
        );
      }
    }
    const current = (
      await (await request.get(`/api/library/${item.id}`)).json()
    ).item as LibraryItem;
    await request.patch(`/api/library/${item.id}`, {
      data: { version: current.version, status: "archived" },
    });
  }
}

function assertThresholds(metric: AggregateMetric) {
  const thresholds = M16_FRICTION_THRESHOLDS[metric.journey];
  expect(
    metric.durationMs.p95,
    `${metric.journey} p95 duration`,
  ).toBeLessThanOrEqual(thresholds.maxP95DurationMs);
  expect(metric.taps.max, `${metric.journey} taps`).toBeLessThanOrEqual(
    thresholds.maxTaps,
  );
  expect(
    metric.keyboardActivations.max,
    `${metric.journey} keyboard activations`,
  ).toBeLessThanOrEqual(thresholds.maxKeyboardActivations);
  expect(
    metric.fieldsEntered.max,
    `${metric.journey} entered fields`,
  ).toBeLessThanOrEqual(thresholds.maxFieldsEntered);
  expect(
    metric.navigationChanges.max,
    `${metric.journey} navigation changes`,
  ).toBeLessThanOrEqual(thresholds.maxNavigationChanges);
  expect(metric.offlineRecoveries).toBe(thresholds.offlineRecoveries);
  expect(metric.conflictRecoveries).toBe(thresholds.conflictRecoveries);
}

test.describe("M16-01 friction baseline", () => {
  test.beforeEach(async ({ baseURL }, testInfo) => {
    test.setTimeout(180_000);
    test.skip(
      !evidenceOptIn,
      "Set MOMENTUM_M16_EVIDENCE=1 to run the friction baseline.",
    );
    test.skip(
      !isLocalTestTarget(baseURL),
      "M16 evidence uses a disposable local production database.",
    );
    test.skip(
      !process.env.DATABASE_URL ||
        process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
      "M16 evidence requires equal DATABASE_URL and TEST_DATABASE_URL.",
    );
    test.skip(
      !workerOptIn,
      "M16 run-review evidence requires the opt-in local mock worker.",
    );
    test.skip(
      testInfo.config.workers !== 1,
      "M16 worker-backed evidence requires --workers=1 to isolate Scout grants.",
    );
  });

  test("repeats five fixed journeys and records ranked aggregate friction", async ({
    page,
    request,
  }, testInfo) => {
    await installMeter(page);
    const viewport = testInfo.project.name === "phone" ? "phone" : "desktop";
    const samples: Record<M16Journey, RawMetric[]> = {
      capture: [],
      resume: [],
      questBlocker: [],
      libraryProvenance: [],
      runReview: [],
    };
    for (let index = 0; index < repetitions; index += 1) {
      samples.capture.push(await capture(page, request));
      samples.resume.push(await resume(page, request));
      samples.questBlocker.push(await questBlocker(page, request));
      samples.libraryProvenance.push(await libraryProvenance(page, request));
      samples.runReview.push(await runReview(page, request));
    }
    const starts: Record<M16Journey, string> = {
      capture: "/",
      resume: "/quests/projects/<synthetic-id>",
      questBlocker: "/quests",
      libraryProvenance: "/library/<synthetic-id>",
      runReview: "/runs?lane=review&harnessId=mock",
    };
    const metrics = (Object.keys(samples) as M16Journey[]).map((journey) =>
      aggregate(journey, viewport, starts[journey], samples[journey]),
    );
    metrics.forEach(assertThresholds);
    const tieOrder: M16Journey[] = [
      "capture",
      "resume",
      "questBlocker",
      "libraryProvenance",
      "runReview",
    ];
    metrics.sort((left, right) => {
      const leftScore =
        left.taps.median +
        left.keyboardActivations.median +
        left.navigationChanges.median;
      const rightScore =
        right.taps.median +
        right.keyboardActivations.median +
        right.navigationChanges.median;
      return (
        rightScore - leftScore ||
        tieOrder.indexOf(left.journey) - tieOrder.indexOf(right.journey)
      );
    });
    let payload: Record<string, unknown> = {
      source: "M15 synthetic journey matrix",
      viewport,
      metrics,
    };
    const filename = afterOptIn
      ? "m16-friction-after.json"
      : "m16-friction-baseline.json";
    if (afterOptIn) {
      const evidenceDir = process.env.MOMENTUM_M16_EVIDENCE_DIR;
      if (!evidenceDir)
        throw new Error(
          "MOMENTUM_M16_EVIDENCE_DIR is required for the after comparison.",
        );
      const baselinePath = join(
        evidenceDir,
        `m16-friction-baseline-${viewport}.json`,
      );
      const baseline = JSON.parse(await readFile(baselinePath, "utf8")) as {
        metrics: AggregateMetric[];
      };
      expect(baseline.metrics).toHaveLength(5);
      for (const metric of metrics) {
        const baselineMetric = baseline.metrics.find(
          (candidate) => candidate.journey === metric.journey,
        );
        expect(baselineMetric).toBeTruthy();
      }
      const directCapture = metrics.find(
        (metric) => metric.journey === "capture",
      )?.segments.captureToQuestDraft;
      const projectShortcut = metrics.find(
        (metric) => metric.journey === "runReview",
      )?.segments.projectReviewShortcut;
      expect(directCapture).toMatchObject({
        taps: { max: 1 },
        navigationChanges: { max: 1 },
      });
      expect(projectShortcut).toMatchObject({
        taps: { max: 1 },
        navigationChanges: { max: 1 },
      });
      payload = {
        ...payload,
        phase: "after",
        baseline,
        comparison: metrics.map((metric) => ({
          journey: metric.journey,
          baseline: baseline.metrics.find(
            (candidate) => candidate.journey === metric.journey,
          ),
          after: metric,
        })),
      };
    }
    const evidence = JSON.stringify(payload, null, 2);
    const evidencePath = await evidencePathFor(testInfo, filename, viewport);
    await writeFile(evidencePath, evidence, "utf8");
    await testInfo.attach(filename, {
      path: evidencePath,
      contentType: "application/json",
    });
    expect(metrics).toHaveLength(5);
  });
});
