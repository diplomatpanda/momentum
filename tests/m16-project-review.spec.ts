import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test("project Resume links to the pending review without deciding it", async ({
  baseURL,
  page,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database for project review fixtures.",
  );
  test.setTimeout(30_000);
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const projectId = crypto.randomUUID();
  const questId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const otherProjectId = crypto.randomUUID();
  const otherQuestId = crypto.randomUUID();
  const otherRunId = crypto.randomUUID();
  const staleQuestId = crypto.randomUUID();
  const staleOldRunId = crypto.randomUUID();
  const staleNewRunId = crypto.randomUUID();
  const projectName = `M16 review project ${testInfo.project.name} ${projectId}`;
  const questTitle = `M16 pending review ${projectId}`;
  const otherQuestTitle = `M16 other project review ${otherProjectId}`;
  const staleQuestTitle = `M16 stale review ${staleQuestId}`;
  const scope = {
    goal: "Review the saved fixture result.",
    questTitle,
    questNotes: null,
    items: [],
    capabilityIds: ["write_draft"],
    companion: {
      name: "Fixture Scout",
      role: "Research companion",
      instructions: "Use only the supplied scope.",
      specialties: [],
    },
  };
  try {
    const [agent] = await sql`SELECT id FROM agents WHERE template_id='scout'`;
    expect(agent).toBeTruthy();
    await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
      VALUES(${projectId},${crypto.randomUUID()},${projectName},'active',now(),now())`;
    await sql`INSERT INTO quests(id,request_id,project_id,title,status,created_at,updated_at)
      VALUES(${questId},${crypto.randomUUID()},${projectId},${questTitle},'review',now(),now())`;
    await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,model,finished_at
      ) VALUES(
        ${runId},${questId},${agent.id},${crypto.randomUUID()},'draft','completed',
        'pending',${sql.json(scope)},'mock','fixture/model',now()
      )`;
    await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
      VALUES(${crypto.randomUUID()},${runId},'Fixture result awaiting review.','fixture-checksum')`;
    await sql`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id)
      VALUES(${crypto.randomUUID()},${runId},1,'harness_finished',${sql.json({ fixture: true })},${crypto.randomUUID()})`;
    await sql`INSERT INTO quests(id,request_id,project_id,title,status,created_at,updated_at)
      VALUES(${staleQuestId},${crypto.randomUUID()},${projectId},${staleQuestTitle},'review',now(),now())`;
    await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,model,created_at,finished_at
      ) VALUES(
        ${staleOldRunId},${staleQuestId},${agent.id},${crypto.randomUUID()},'draft','completed',
        'pending',${sql.json({ ...scope, questTitle: staleQuestTitle })},'mock','fixture/model',
        now()-interval '2 minutes',now()-interval '2 minutes'
      )`;
    await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,model,created_at,finished_at
      ) VALUES(
        ${staleNewRunId},${staleQuestId},${agent.id},${crypto.randomUUID()},'draft','failed',
        NULL,${sql.json({ ...scope, questTitle: staleQuestTitle })},'mock','fixture/model',now(),now()
      )`;
    await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
      VALUES(${otherProjectId},${crypto.randomUUID()},'M16 other review project','active',now(),now())`;
    await sql`INSERT INTO quests(id,request_id,project_id,title,status,created_at,updated_at)
      VALUES(${otherQuestId},${crypto.randomUUID()},${otherProjectId},${otherQuestTitle},'review',now(),now())`;
    await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,model,finished_at
      ) VALUES(
        ${otherRunId},${otherQuestId},${agent.id},${crypto.randomUUID()},'draft','completed',
        'pending',${sql.json({ ...scope, questTitle: otherQuestTitle })},'mock','fixture/model',now()
      )`;

    await page.goto(`/quests/projects/${projectId}`);
    await expect(
      page.getByRole("heading", { name: "Needs review" }),
    ).toBeVisible();
    const shortcut = page.locator(".workspace-review-shortcut");
    await expect(
      shortcut.getByText(otherQuestTitle, { exact: true }),
    ).toHaveCount(0);
    await expect(
      shortcut.getByText(staleQuestTitle, { exact: true }),
    ).toHaveCount(0);
    await expect(
      shortcut.locator(`a[href="/runs/${staleOldRunId}"]`),
    ).toHaveCount(0);
    await expect(
      shortcut.locator(`a[href="/runs/${staleNewRunId}"]`),
    ).toHaveCount(0);
    await sql`UPDATE projects
      SET state='paused', checkpoint_at=now(), last_decision='Keep the recorded checkpoint.',
          next_action='Review the pending result.'
      WHERE id=${projectId}`;
    await page.reload();
    await expect(
      page.getByText("Keep the recorded checkpoint.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Review the pending result.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Needs review" }),
    ).toBeVisible();
    const reviewLink = shortcut.getByRole("link", {
      name: "Open full review",
      exact: true,
    });
    await expect(reviewLink).toHaveAttribute("href", `/runs/${runId}`);
    await reviewLink.focus();
    await expect(reviewLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`));
    await expect(
      page.getByRole("heading", { name: "Durable artifact" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Accept result", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Discard result", exact: true }),
    ).toBeVisible();

    await page.goto(`/quests/projects/${projectId}`);
    await expect(
      page.getByRole("heading", { name: "Needs review" }),
    ).toBeVisible();
    const [state] =
      await sql`SELECT status,review_state FROM agent_runs WHERE id=${runId}`;
    expect(state).toEqual({ status: "completed", review_state: "pending" });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await sql`UPDATE projects SET state='archived' WHERE id=${projectId}`;
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Needs review" }),
    ).toHaveCount(0);
  } finally {
    await sql`DELETE FROM quests WHERE id=${questId}`;
    await sql`DELETE FROM quests WHERE id=${staleQuestId}`;
    await sql`DELETE FROM quests WHERE id=${otherQuestId}`;
    await sql`DELETE FROM projects WHERE id=${projectId}`;
    await sql`DELETE FROM projects WHERE id=${otherProjectId}`;
    await sql.end();
  }
});
