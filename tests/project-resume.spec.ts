import { isLocalTestTarget } from "./local-test-target";
import { expect, test } from "@playwright/test";
import type { Project, ProjectView, Quest } from "../lib/workspace";
import { nextActionableQuest } from "../lib/workspace";

test("ranks PostgreSQL timestamps with and without fractional seconds", () => {
  const earlier = {
    id: "earlier",
    status: "in_progress",
    updatedAt: "2026-11-24 16:25:52+00",
  } as const;
  const current = {
    ...earlier,
    id: "current",
    updatedAt: "2026-11-24 16:25:52.07+00",
  };
  expect(nextActionableQuest([earlier as Quest, current as Quest])?.id).toBe(
    current.id,
  );
});

test("recovers an exact checkpoint and ranks actionable quests after a pause", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Continuity ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as { project: Project };
  const endpoint = `/api/projects/${project.id}`;
  const path = `/quests/projects/${project.id}`;
  async function addQuest(
    title: string,
    status: Quest["status"],
    blockedReason?: string,
  ) {
    const response = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        title,
        projectId: project.id,
        blockedReason,
      },
    });
    expect(response.status()).toBe(201);
    const { quest } = (await response.json()) as { quest: Quest };
    if (status !== "ready") {
      expect(
        (
          await request.patch(`/api/quests/${quest.id}`, {
            data: { version: quest.version, status },
          })
        ).ok(),
      ).toBeTruthy();
    }
    return quest;
  }
  const returning = await browser.newContext({ baseURL });
  try {
    await page.goto(path);
    const resume = page.getByRole("region", { name: "Resume", exact: true });
    await expect(resume.getByText("No previous session yet")).toBeVisible();
    await addQuest("Earlier task in progress", "in_progress");
    const candidate = await addQuest("Current task in progress", "in_progress");
    await addQuest("Latest ready task", "ready");
    await addQuest(
      "Blocked in progress",
      "in_progress",
      "Waiting on a reference",
    );
    await addQuest("Needs review", "review");

    await page.reload();
    const opener = resume.getByRole("button", { name: "Save checkpoint" });
    await opener.focus();
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Project checkpoint" });
    const lastDecision = "  Keep the first draft.\nReview the reference.  ";
    const nextAction = "  Compare two source links.  ";
    await expect(dialog.getByLabel("Last decision")).toBeFocused();
    await dialog.getByLabel("Last decision").fill(lastDecision);
    await dialog.getByLabel("Next action").fill(nextAction);
    await dialog
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    await expect(resume.getByText("Saved a checkpoint.")).toBeVisible();
    await expect(
      resume.getByRole("button", { name: "Edit checkpoint" }),
    ).toBeFocused();
    const saved = (await (await request.get(endpoint)).json()) as ProjectView;
    expect(saved.project.checkpoint).toMatchObject({
      lastDecision,
      nextAction,
    });
    const paused = await request.patch(endpoint, {
      data: { version: saved.project.version, state: "paused" },
    });
    expect(paused.ok()).toBeTruthy();

    const other = await returning.newPage();
    await other.clock.setFixedTime(
      new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    );
    await other.goto(path);
    await other.reload();
    const recap = other.getByRole("region", { name: "Resume", exact: true });
    await expect(
      recap.getByText("Your saved next action", { exact: true }),
    ).toBeVisible();
    await expect(
      recap.getByRole("heading", {
        name: "Suggested from the quest queue",
        exact: true,
      }),
    ).toBeVisible();
    expect(await recap.locator("dd").allTextContents()).toEqual([
      lastDecision,
      nextAction,
    ]);
    await expect(recap.locator("ol li")).toHaveCount(5);
    await expect(recap.locator("ol li").first()).toContainText("Paused");
    const next = recap.getByRole("link", {
      name: candidate.title,
      exact: true,
    });
    await expect(next).toHaveAttribute("href", `/quests/${candidate.id}`);
    await expect(recap.getByText("In progress", { exact: true })).toBeVisible();
    await recap
      .getByRole("button", { name: "Resume project", exact: true })
      .click();
    await expect(recap.getByText("Resumed the project.")).toBeVisible();
    await expect(recap.getByRole("status")).toHaveText(
      "Project is now active.",
    );
    await expect(
      recap.getByRole("heading", { name: "Resume", exact: true }),
    ).toBeFocused();
    const resumed = (await (await request.get(endpoint)).json()) as ProjectView;
    expect(resumed.project.state).toBe("active");
    expect(resumed.project.checkpoint).toEqual(saved.project.checkpoint);
    expect(
      resumed.events.filter(({ type }) => type === "project_resumed"),
    ).toHaveLength(1);
    await next.click();
    await expect(other).toHaveURL(new RegExp(`/quests/${candidate.id}$`));
  } finally {
    await returning.close();
    const { project: current } = (await (
      await request.get(endpoint)
    ).json()) as ProjectView;
    if (current.state !== "archived") {
      await request.patch(endpoint, {
        data: { version: current.version, state: "archived" },
      });
    }
  }
});

test("shows the latest checkpoint beside a stale draft before an explicit retry", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const created = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Checkpoint ${crypto.randomUUID()}`,
    },
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: Project };
  const endpoint = `/api/projects/${project.id}`;
  const path = `/quests/projects/${project.id}`;
  const other = await browser.newContext({ baseURL });
  const savedCheckpoint = {
    lastDecision: "Use the saved outline",
    nextAction: "Check the saved reference",
  };
  const draft = {
    lastDecision: "Keep my draft outline",
    nextAction: "Find my draft reference",
  };
  async function read() {
    return (await (await request.get(endpoint)).json()) as ProjectView;
  }
  try {
    const first = await other.newPage();
    await Promise.all([first.goto(path), page.goto(path)]);
    const opener = page.getByRole("button", {
      name: "Save checkpoint",
      exact: true,
    });
    await opener.focus();
    await opener.press("Enter");
    const stale = page.getByRole("dialog", { name: "Project checkpoint" });
    const decision = stale.getByLabel("Last decision");
    const action = stale.getByLabel("Next action");
    await expect(decision).toBeFocused();
    await decision.fill(draft.lastDecision);
    await action.fill(draft.nextAction);

    await first
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    const editor = first.getByRole("dialog", { name: "Project checkpoint" });
    await editor.getByLabel("Last decision").fill(savedCheckpoint.lastDecision);
    await editor.getByLabel("Next action").fill(savedCheckpoint.nextAction);
    await editor
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    await expect(editor).toBeHidden();

    await stale
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    await expect(stale.getByRole("alert")).toContainText(
      "This project changed",
    );
    const latest = stale.getByRole("region", {
      name: "Latest saved checkpoint",
    });
    await expect(latest).toContainText(savedCheckpoint.lastDecision);
    await expect(latest).toContainText(savedCheckpoint.nextAction);
    await expect(decision).toHaveValue(draft.lastDecision);
    await expect(action).toHaveValue(draft.nextAction);
    const beforeRetry = await read();
    expect(beforeRetry.project.checkpoint).toMatchObject(savedCheckpoint);
    expect(
      beforeRetry.events.filter(({ type }) => type === "checkpoint_saved"),
    ).toHaveLength(1);

    const retry = stale.getByRole("button", {
      name: "Save my checkpoint",
      exact: true,
    });
    await retry.focus();
    await retry.press("Enter");
    await expect(stale).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Edit checkpoint" }),
    ).toBeFocused();
    const replay = await request.patch(endpoint, {
      data: { version: beforeRetry.project.version, checkpoint: draft },
    });
    expect(replay.status()).toBe(409);
    const afterRetry = await read();
    expect(afterRetry.project.checkpoint).toMatchObject(draft);
    expect(
      afterRetry.events.filter(({ type }) => type === "checkpoint_saved"),
    ).toHaveLength(2);
  } finally {
    await other.close();
    const { project: current } = await read();
    await request.patch(endpoint, {
      data: { version: current.version, state: "archived" },
    });
  }
});

test("keeps a checkpoint draft visible when its project is archived elsewhere", async ({
  page,
  baseURL,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const created = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Archive checkpoint ${crypto.randomUUID()}`,
    },
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: Project };
  const endpoint = `/api/projects/${project.id}`;
  try {
    await page.goto(`/quests/projects/${project.id}`);
    await page
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Project checkpoint" });
    const decision = dialog.getByLabel("Last decision");
    await decision.fill("Unsubmitted decision");
    const archived = await request.patch(endpoint, {
      data: { version: project.version, state: "archived" },
    });
    expect(archived.ok()).toBeTruthy();
    const { project: latest } = (await archived.json()) as { project: Project };
    await dialog
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
    await expect(dialog.getByRole("alert")).toContainText(
      "This project changed",
    );
    await expect(
      dialog.getByText("Restore the project before saving your checkpoint."),
    ).toBeVisible();
    const retry = dialog.getByRole("button", {
      name: "Save my checkpoint",
      exact: true,
    });
    await expect(retry).toBeDisabled();
    await expect(decision).toHaveValue("Unsubmitted decision");

    expect(
      (
        await request.patch(endpoint, {
          data: { version: latest.version, action: "restore" },
        })
      ).ok(),
    ).toBeTruthy();
    await dialog.getByRole("button", { name: "Check project state" }).click();
    await expect(retry).toBeEnabled();
    await expect(decision).toHaveValue("Unsubmitted decision");
    await retry.click();
    await expect(dialog).toBeHidden();
    await expect(
      page
        .getByRole("region", { name: "Resume", exact: true })
        .getByText("Unsubmitted decision"),
    ).toBeVisible();
  } finally {
    const { project: current } = (await (
      await request.get(endpoint)
    ).json()) as ProjectView;
    if (current.state !== "archived") {
      await request.patch(endpoint, {
        data: { version: current.version, state: "archived" },
      });
    }
  }
});
