import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { currentWorkspaceWeek } from "../lib/weekly-shortlist";
import { isLocalTestTarget } from "./local-test-target";
import type { HideoutWork } from "../lib/hideout-work";

test("capturing a task updates weekly progress without reloading Hideout", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  const url = process.env.TEST_DATABASE_URL;
  test.skip(
    !url || url !== process.env.DATABASE_URL || !isLocalTestTarget(baseURL),
    "Use a disposable local database.",
  );
  const sql = postgres(url!, { max: 1 });
  const title = `Weekly Capture ${crypto.randomUUID()}`;
  const snapshot = await request.get("/api/hideout/work?week=current");
  expect(snapshot.ok()).toBeTruthy();
  const { taskProgress } = (await snapshot.json()) as HideoutWork;
  const progressLabel = (completed: number, total: number) =>
    `${completed} of ${total} ${total === 1 ? "task" : "tasks"} complete`;
  const heading = page.locator(".hideout-week-heading");

  try {
    await page.goto("/");
    await expect(heading).toContainText(
      progressLabel(taskProgress.completed, taskProgress.total),
    );
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await dialog.getByRole("radio", { name: "Task", exact: true }).check();
    await dialog.getByLabel("Title").fill(title);
    await dialog.getByRole("checkbox", { name: "Add to This Week" }).check();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    await expect(
      dialog.getByRole("checkbox", { name: "Add to This Week" }),
    ).toBeChecked();
    if (process.env.MOMENTUM_CAPTURE_SCREENSHOTS === "1") {
      await dialog.screenshot({
        path: testInfo.outputPath("capture-this-week.png"),
      });
    }
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("link", { name: "Open task" })).toBeVisible();
    await expect(heading).toContainText(
      progressLabel(taskProgress.completed, taskProgress.total + 1),
    );
    const card = page
      .locator(".hideout-work-items li")
      .filter({ hasText: title });
    await expect(card).toHaveCount(1);
    await card.getByRole("button", { name: `Mark ${title} done` }).click();
    await expect(heading).toContainText(
      progressLabel(taskProgress.completed + 1, taskProgress.total + 1),
    );
    if (process.env.MOMENTUM_CAPTURE_SCREENSHOTS === "1") {
      await page.screenshot({
        path: testInfo.outputPath("hideout-weekly-progress.png"),
      });
    }
  } finally {
    await sql`DELETE FROM weekly_quest_memberships WHERE quest_id IN (SELECT id FROM quests WHERE title=${title})`;
    await sql`DELETE FROM quests WHERE title=${title}`;
    await sql.end();
  }
});

test("works through weekly tasks, a quest, and agent decisions from Hideout", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  const url = process.env.TEST_DATABASE_URL;
  test.skip(
    !url || url !== process.env.DATABASE_URL || !isLocalTestTarget(baseURL),
    "Use a disposable local database.",
  );
  const sql = postgres(url!, { max: 1 });
  const weekStart = currentWorkspaceWeek();
  const projectId = crypto.randomUUID();
  const groupId = crypto.randomUUID();
  const readyId = crypto.randomUUID();
  const reviewId = crypto.randomUUID();
  const blockedId = crypto.randomUUID();
  const outsideId = crypto.randomUUID();
  const resultId = crypto.randomUUID();
  const approvalRunId = crypto.randomUUID();
  const approvalId = crypto.randomUUID();
  const taskIds = [readyId, reviewId, blockedId, outsideId];

  try {
    const [agent] = await sql`SELECT id FROM agents WHERE template_id='scout'`;
    await sql`INSERT INTO projects(id, request_id, name, state, created_at, updated_at)
      VALUES(${projectId}, ${crypto.randomUUID()}, 'Launch project', 'active', now(), now())`;
    await sql`INSERT INTO quest_groups(id, request_id, project_id, title, created_at, updated_at)
      VALUES(${groupId}, ${crypto.randomUUID()}, ${projectId}, 'Launch checklist', now(), now())`;
    const rows = [
      {
        id: readyId,
        title: "Check the staging site",
        status: "ready",
        quest_group_id: null,
      },
      {
        id: reviewId,
        title: "Draft the release notes",
        status: "review",
        quest_group_id: groupId,
      },
      {
        id: blockedId,
        title: "Send the release notes",
        status: "ready",
        quest_group_id: groupId,
      },
      {
        id: outsideId,
        title: "Prepare next week",
        status: "in_progress",
        quest_group_id: null,
      },
    ].map((row) => ({
      ...row,
      request_id: crypto.randomUUID(),
      project_id: projectId,
      created_at: new Date(),
      updated_at: new Date(),
    }));
    await sql`INSERT INTO quests ${sql(rows, "id", "title", "status", "quest_group_id", "request_id", "project_id", "created_at", "updated_at")}`;
    await sql`INSERT INTO quest_prerequisites(id, request_id, quest_id, prerequisite_quest_id, created_at)
      VALUES(${crypto.randomUUID()}, ${crypto.randomUUID()}, ${blockedId}, ${reviewId}, now())`;
    await sql`INSERT INTO agent_runs(id, request_id, quest_id, agent_id, scenario, status, review_state, scope, adapter_id, finished_at)
      VALUES(${resultId}, ${crypto.randomUUID()}, ${reviewId}, ${agent.id}, 'draft', 'completed', 'pending',
        ${sql.json({ goal: "Draft a summary", items: [], capabilityIds: [] })}, 'mock', now()),
      (${approvalRunId}, ${crypto.randomUUID()}, ${outsideId}, ${agent.id}, 'approval', 'awaiting_approval', NULL,
        ${sql.json({ goal: "Prepare a proposal", items: [], capabilityIds: [] })}, 'mock', NULL)`;
    await sql`INSERT INTO run_artifacts(id, run_id, body, checksum)
      VALUES(${crypto.randomUUID()}, ${resultId}, 'A concise synthetic release summary.', 'fixture-checksum')`;
    await sql`INSERT INTO run_approvals(id, run_id, action, target, status)
      VALUES(${approvalId}, ${approvalRunId}, 'Save a draft', 'Next week plan', 'pending')`;
    const initial = (
      await (await request.get("/api/weekly-shortlist?week=current")).json()
    ).week;
    const weekly = await request.put(
      `/api/weekly-shortlist?date=${weekStart}`,
      {
        data: {
          expectedVersion: initial.version,
          items: [
            ...initial.items.map(
              ({ kind, id }: { kind: string; id: string }) => ({ kind, id }),
            ),
            { kind: "task", id: reviewId },
            { kind: "quest", id: groupId },
            { kind: "task", id: readyId },
          ],
        },
      },
    );
    expect(weekly.ok()).toBeTruthy();

    await page.goto("/");
    const rowsOnPage = page.locator(".hideout-work-items > ol > li").filter({
      hasText: /Prepare next week|Launch checklist|Check the staging site/,
    });
    await expect(rowsOnPage.first()).toContainText("Prepare next week");
    await expect(rowsOnPage.nth(1)).toContainText("Launch checklist");
    await expect(rowsOnPage.nth(2)).toContainText("Check the staging site");
    const directDelegate = page.getByRole("button", {
      name: "Delegate Check the staging site to Crew",
    });
    await expect(directDelegate).toHaveText("");
    const assignmentOptions = (id: string) =>
      page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          response.url().endsWith(`/api/quests/${id}/runs`),
      );
    const readyOptions = assignmentOptions(readyId);
    await directDelegate.press("Enter");
    expect((await (await readyOptions).json()).options.quest.id).toBe(readyId);
    await expect(page.getByRole("dialog", { name: /Assign/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(directDelegate).toBeFocused();
    const quest = page.getByRole("button", { name: /^Launch checklist/ });
    await expect(quest).toHaveAccessibleName(/1 run needs attention/);
    await expect(
      page.getByRole("button", { name: /^Draft the release notes/ }),
    ).toHaveCount(0);
    await quest.press("Enter");
    await expect(
      page.getByRole("button", { name: /^Draft the release notes/ }),
    ).toHaveCount(1);
    const blocked = page.getByRole("button", {
      name: "Mark Send the release notes done",
    });
    await expect(blocked).toBeDisabled();
    await page.getByRole("button", { name: /^Send the release notes/ }).click();
    await expect(
      page.getByRole("link", { name: "Draft the release notes", exact: true }),
    ).toHaveAttribute("href", `/tasks/${reviewId}`);

    const nested = page
      .locator(".hideout-card-task")
      .filter({ hasText: "Send the release notes" });
    await expect(
      nested.getByRole("button", { name: "Remove from this week" }),
    ).toHaveCount(0);
    const blockedOptions = assignmentOptions(blockedId);
    await nested
      .getByRole("button", { name: "Delegate Send the release notes to Crew" })
      .click();
    expect(
      (await (await blockedOptions).json()).options.disabledReason,
    ).toMatch(/prerequisites/i);
    await expect(
      page
        .getByRole("dialog")
        .getByRole("button", { name: "Review assignment" }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");

    const review = page.getByRole("button", {
      name: /Ready to review · Draft the release notes/,
    });
    await review.click();
    await expect(
      page.getByText("A concise synthetic release summary."),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "View run" })).toHaveAttribute(
      "href",
      `/runs/${resultId}`,
    );
    const audit = await new AxeBuilder({ page })
      .include(".hideout-work")
      .analyze();
    expect(audit.violations).toEqual([]);
    const width = testInfo.project.name === "phone" ? 320 : 1366;
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    if (process.env.MOMENTUM_HIDEOUT_SCREENSHOTS === "1")
      await page.screenshot({
        path: testInfo.outputPath("hideout.png"),
        fullPage: true,
      });

    await page.getByRole("button", { name: "Request changes" }).click();
    await expect(page.getByRole("dialog", { name: /Revise/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Accept result" }).click();
    await expect(review).toHaveCount(0);
    await expect(blocked).toBeEnabled();
    await expect(quest).toHaveAccessibleName(/1 of 2 tasks done/);
    const [accepted] =
      await sql`SELECT review_state FROM agent_runs WHERE id=${resultId}`;
    expect(accepted.review_state).toBe("accepted");

    const approval = page.getByRole("button", {
      name: /Needs approval · Prepare next week/,
    });
    await approval.click();
    await expect(page.getByText("Save a draft", { exact: true })).toBeVisible();
    if (testInfo.project.name === "desktop") {
      await page.getByRole("button", { name: "Deny", exact: true }).click();
    } else {
      const denied = await request.post(`/api/runs/${approvalRunId}/commands`, {
        data: {
          action: "deny",
          approvalId,
          version: 1,
          requestId: crypto.randomUUID(),
        },
      });
      expect(denied.ok()).toBeTruthy();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    }
    await expect(approval).toHaveCount(0);

    const done = page.getByRole("button", {
      name: "Mark Check the staging site done",
    });
    await expect(done).toHaveText("");
    await page.route(
      `**/api/tasks/${readyId}`,
      async (route) => {
        const other = await request.patch(`/api/tasks/${readyId}`, {
          data: { version: 1, notes: "Updated in another tab." },
        });
        expect(other.ok()).toBeTruthy();
        await route.continue();
      },
      { times: 1 },
    );
    await done.click();
    await expect(
      page.getByRole("region", { name: "This week" }).getByRole("alert"),
    ).toContainText("This task changed.");
    await expect(done).toBeEnabled();
    await done.press("Enter");
    await expect(done).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "This week" }),
    ).toBeFocused();
    await page.reload();
    await page.locator(".hideout-completed > summary").click();
    await expect(
      page.getByRole("button", { name: /^Check the staging site/ }),
    ).toBeVisible();
    const completed = page
      .locator(".hideout-card-task")
      .filter({ hasText: "Check the staging site" });
    await expect(
      completed.getByRole("button", {
        name: "Delegate Check the staging site to Crew",
      }),
    ).toBeDisabled();
    await completed
      .getByRole("button", { name: /^Check the staging site/ })
      .click();
    await completed
      .getByRole("button", { name: "Remove from this week" })
      .click();
    await expect(completed).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "This week" }),
    ).toBeFocused();
    const [finished] = await sql`SELECT status FROM quests WHERE id=${readyId}`;
    expect(finished.status).toBe("done");
  } finally {
    await sql`DELETE FROM weekly_quest_memberships WHERE week_start=${weekStart}
      AND (quest_id=ANY(${taskIds}::uuid[]) OR quest_group_id=${groupId})`;
    await sql`DELETE FROM quest_prerequisites WHERE quest_id=${blockedId}`;
    await sql`DELETE FROM quests WHERE id=ANY(${taskIds}::uuid[])`;
    await sql`DELETE FROM quest_groups WHERE id=${groupId}`;
    await sql`DELETE FROM projects WHERE id=${projectId}`;
    await sql.end();
  }
});

test("confirms a Crew assignment without leaving Hideout", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  const url = process.env.TEST_DATABASE_URL;
  test.skip(
    !url || url !== process.env.DATABASE_URL || !isLocalTestTarget(baseURL),
    "Use a disposable local database.",
  );
  test.skip(testInfo.project.name !== "desktop", "One shared worker fixture.");
  const sql = postgres(url!, { max: 1 });
  const weekStart = currentWorkspaceWeek();
  const taskId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const title = `Check release packaging ${taskId.slice(0, 8)}`;
  let fixtureHeartbeat: string | undefined;
  const refreshHeartbeat = async () => {
    const now = new Date().toISOString();
    const [fixture] = await sql`
      INSERT INTO worker_heartbeat (id, checked_at, harnesses)
      VALUES (1, ${now}, '[]'::jsonb)
      ON CONFLICT (id) DO UPDATE SET checked_at=EXCLUDED.checked_at
      WHERE worker_heartbeat.checked_at < now() - interval '12 seconds'
      RETURNING id
    `;
    if (fixture) fixtureHeartbeat = now;
  };

  try {
    await sql`INSERT INTO quests (id, request_id, title, status, created_at, updated_at)
      VALUES (${taskId}, ${crypto.randomUUID()}, ${title}, 'ready', now(), now())`;
    await sql`INSERT INTO agents (id, template_id, name, role, purpose, enabled, default_harness_id)
      VALUES (${agentId}, ${`hideout-${agentId}`}, 'Release verifier', 'Scout',
        'Check release packaging.', true, 'mock')`;
    await sql`INSERT INTO agent_grants (agent_id, capability_id, enabled)
      VALUES (${agentId}, 'write_draft', true)`;
    const { week } = await (
      await request.get("/api/weekly-shortlist?week=current")
    ).json();
    const added = await request.post("/api/weekly-shortlist?week=current", {
      data: {
        action: "add",
        item: { kind: "task", id: taskId },
        expectedVersion: week.version,
        weekStart: week.weekStart,
      },
    });
    expect(added.ok()).toBeTruthy();

    await page.goto("/");
    await refreshHeartbeat();
    await page
      .getByRole("button", { name: `Delegate ${title} to Crew` })
      .click();
    const dialog = page.getByRole("dialog", { name: /Assign/ });
    await expect(dialog.getByLabel("Goal")).toHaveValue(title);
    await dialog
      .getByLabel("Goal")
      .fill("Draft a release packaging checklist.");
    await dialog
      .getByRole("combobox", { name: "Companion" })
      .selectOption(agentId);
    await dialog.getByRole("button", { name: "Review assignment" }).click();
    await expect(
      dialog.getByRole("heading", { name: "Review assignment" }),
    ).toBeVisible();
    const runs = () => sql`
      SELECT r.id, r.adapter_id, e.type AS first_event FROM agent_runs r
      LEFT JOIN run_events e ON e.run_id=r.id AND e.sequence=1
      WHERE r.quest_id=${taskId}
    `;
    expect(await runs()).toHaveLength(0);

    await refreshHeartbeat();
    await dialog.getByRole("button", { name: "Start simulated run" }).click();
    const link = page.getByRole("link", { name: "Open delegated run" });
    await expect(link).toBeVisible();
    const result = await runs();
    expect(result).toEqual([
      { id: expect.any(String), adapter_id: "mock", first_event: "queued" },
    ]);
    await expect(link).toHaveAttribute("href", `/runs/${result[0].id}`);
    await expect(page).toHaveURL("/");
  } finally {
    if (fixtureHeartbeat)
      await sql`DELETE FROM worker_heartbeat WHERE id=1 AND checked_at=${fixtureHeartbeat}`;
    await sql`DELETE FROM weekly_quest_memberships WHERE week_start=${weekStart} AND quest_id=${taskId}`;
    await sql`DELETE FROM quests WHERE id=${taskId}`;
    await sql`DELETE FROM agents WHERE id=${agentId}`;
    await sql.end();
  }
});
