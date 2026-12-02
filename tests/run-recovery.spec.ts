import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";
import { verifiedGeneralistHarness } from "./generalist-fixture";

test("shows an unknown outcome and requires cleanup before one explicit retry", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database with the worker stopped.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const questId = crypto.randomUUID();
  const originalId = crypto.randomUUID();
  const checkedAt = new Date(Date.now() + 60_000).toISOString();
  const reason =
    "The workstation lease expired. The provider outcome is unknown.";
  try {
    await sql`INSERT INTO worker_heartbeat(id,checked_at,harnesses)
      VALUES (1,${checkedAt},${sql.json([verifiedGeneralistHarness])})
      ON CONFLICT (id) DO UPDATE SET checked_at=EXCLUDED.checked_at,harnesses=EXCLUDED.harnesses`;
    const [agent] =
      await sql`SELECT id,version FROM agents WHERE template_id='scout'`;
    const goal = "Draft one sentence for the recovery fixture.";
    await sql`INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
      VALUES(${questId},${crypto.randomUUID()},'Recovery fixture','ready',now(),now())`;
    await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,scope,status,adapter_id,cleanup_pending,native_session_id,error_message,next_step_at)
      VALUES(${originalId},${questId},${agent.id},${crypto.randomUUID()},'draft',
        ${sql.json({ goal, questTitle: "Recovery fixture", questNotes: null, items: [], capabilityIds: ["write_draft"] })},
        'blocked','codex',true,${crypto.randomUUID()},${reason},now()+interval '1 day')`;
    await sql`INSERT INTO run_events(id,run_id,sequence,type,payload)
      VALUES(${crypto.randomUUID()},${originalId},1,'harness_started','{}'),
        (${crypto.randomUUID()},${originalId},2,'run_blocked',${sql.json({ reason })})`;

    const draft = {
      requestId: crypto.randomUUID(),
      selection: "generalist",
      questVersion: 1,
      goal,
      includeQuestNotes: false,
      items: [],
    };
    const previewPath = `/api/quests/${questId}/runs/preflight`;
    const commandPath = `/api/runs/${originalId}/commands`;
    const preflight = (version: number) =>
      request.post(previewPath, {
        data: { ...draft, action: "retry", runId: originalId, version },
      });
    expect((await preflight(1)).status()).toBe(409);
    expect((await request.post(previewPath, { data: draft })).status()).toBe(
      409,
    );
    expect(
      (
        await request.post(commandPath, {
          data: {
            action: "retry",
            version: 1,
            requestId: draft.requestId,
            assignment: draft,
          },
        })
      ).status(),
    ).toBe(409);

    await page.goto(`/runs/${originalId}`);
    await expect(
      page.getByRole("heading", { name: "Run stopped" }),
    ).toBeVisible();
    await expect(
      page.getByText(/Last confirmed event.*harness started/),
    ).toBeVisible();
    await expect(
      page.getByText(/Reconnect the runner so it can confirm cleanup/),
    ).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry execution" });
    await expect(retry).toHaveCount(0);

    await sql`UPDATE agent_runs SET cleanup_pending=false,version=version+1 WHERE id=${originalId}`;
    await expect(retry).toBeVisible();
    const response = await preflight(2);
    expect(response.status()).toBe(200);
    const {
      preflight: { fingerprint },
    } = await response.json();
    const data = {
      action: "retry",
      version: 2,
      requestId: draft.requestId,
      assignment: { ...draft, preflightFingerprint: fingerprint },
    };
    const [created, replay] = await Promise.all([
      request.post(commandPath, { data }),
      request.post(commandPath, { data }),
    ]);
    expect(created.status()).toBe(200);
    expect(replay.status()).toBe(200);
    const { run } = await created.json();
    expect((await replay.json()).run.id).toBe(run.id);
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Run stopped" }),
    ).toBeVisible();
    await expect(retry).toHaveCount(0);
    expect((await preflight(2)).status()).toBe(409);
    const attempts =
      await sql`SELECT id,previous_run_id FROM agent_runs WHERE quest_id=${questId} ORDER BY created_at`;
    expect(attempts).toEqual([
      { id: originalId, previous_run_id: null },
      { id: run.id, previous_run_id: originalId },
    ]);
  } finally {
    await sql`DELETE FROM worker_heartbeat WHERE id=1 AND checked_at=${checkedAt}`;
    await sql`DELETE FROM quests WHERE id=${questId}`;
    await sql.end();
  }
});
