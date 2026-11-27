import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { mondayForCivilDate } from "../lib/weekly-shortlist";
import { isLocalTestTarget } from "./local-test-target";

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
  const day = testInfo.project.name === "phone" ? 15 : 8;
  const date = new Date(2040, 4, day, 12);
  const civilDate = `2040-05-${String(day).padStart(2, "0")}`;
  const weekStart = mondayForCivilDate(civilDate);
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
    const weekly = await request.put(
      `/api/weekly-shortlist?date=${civilDate}`,
      {
        data: {
          expectedVersion: 0,
          items: [
            { kind: "task", id: reviewId },
            { kind: "quest", id: groupId },
            { kind: "task", id: readyId },
          ],
        },
      },
    );
    expect(weekly.ok()).toBeTruthy();

    await page.clock.setFixedTime(date);
    await page.goto("/");
    const rowsOnPage = page.locator(".hideout-work-items > ol > li");
    await expect(rowsOnPage.first()).toContainText("Prepare next week");
    await expect(rowsOnPage.nth(1)).toContainText("Launch checklist");
    await expect(rowsOnPage.nth(2)).toContainText("Check the staging site");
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
    await page.getByText("Completed (1)", { exact: true }).click();
    await expect(
      page.getByRole("button", { name: /^Check the staging site/ }),
    ).toBeVisible();
    const [finished] = await sql`SELECT status FROM quests WHERE id=${readyId}`;
    expect(finished.status).toBe("done");
  } finally {
    await sql`DELETE FROM weekly_weeks WHERE week_start=${weekStart}`;
    await sql`DELETE FROM quest_prerequisites WHERE quest_id=${blockedId}`;
    await sql`DELETE FROM quests WHERE id=ANY(${taskIds}::uuid[])`;
    await sql`DELETE FROM quest_groups WHERE id=${groupId}`;
    await sql`DELETE FROM projects WHERE id=${projectId}`;
    await sql.end();
  }
});
