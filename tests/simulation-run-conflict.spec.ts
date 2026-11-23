import { expect, test } from "@playwright/test";
import postgres from "postgres";

test("refreshes a stale direct run decision without retrying or changing the artifact", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !baseURL ||
      new URL(baseURL).hostname !== "127.0.0.1" ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );

  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
  const projectId = crypto.randomUUID();
  const questId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const artifactBody = `Seeded artifact ${runId}`;
  const questTitle = `Stale decision fixture ${runId}`;
  const second = await page.context().newPage();
  let staleCommandCount = 0;
  second.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().endsWith(`/api/runs/${runId}/commands`)
    ) {
      staleCommandCount += 1;
    }
  });

  try {
    const [agent] = await sql`SELECT id,name,role,instructions,specialties
      FROM agents WHERE template_id='scout'`;
    expect(agent).toBeTruthy();
    await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
      VALUES(${projectId},${crypto.randomUUID()},${`Conflict fixture ${runId}`},'active',now(),now())`;
    await sql`INSERT INTO quests(id,request_id,project_id,title,notes,status,created_at,updated_at)
      VALUES(${questId},${crypto.randomUUID()},${projectId},${questTitle},'Seeded review notes','review',now(),now())`;
    await sql`INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,finished_at
      ) VALUES(
        ${runId},${questId},${agent.id},${crypto.randomUUID()},'draft','completed','pending',
        ${sql.json({
          goal: "Review the seeded artifact",
          questTitle,
          questNotes: "Seeded review notes",
          items: [],
          capabilityIds: ["write_draft"],
          companion: {
            name: agent.name,
            role: agent.role,
            instructions: agent.instructions,
            specialties: agent.specialties,
          },
        })},'mock',now()
      )`;
    await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
      VALUES(${crypto.randomUUID()},${runId},${artifactBody},'fixture-checksum')`;

    const runUrl = `/runs/${runId}`;
    await Promise.all([page.goto(runUrl), second.goto(runUrl)]);
    const accept = page.getByRole("button", { name: "Accept result" });
    const staleAccept = second.getByRole("button", { name: "Accept result" });
    await expect(accept).toBeVisible();
    await expect(staleAccept).toBeVisible();

    await accept.focus();
    await accept.press("Enter");
    await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
    await expect(page.locator(".simulation-status")).toBeFocused();

    await staleAccept.focus();
    await staleAccept.press("Enter");
    await expect(
      second.locator(".simulation-run-panel").getByRole("alert"),
    ).toContainText(/advanced|current state|try again/i);
    await expect(staleAccept).toHaveCount(0);
    await expect(second.locator(".simulation-status")).toBeFocused();
    await expect(second.locator(".simulation-artifact")).toHaveText(
      artifactBody,
    );
    expect(staleCommandCount).toBe(1);

    const [savedRun] = await sql`
      SELECT review_state FROM agent_runs WHERE id=${runId}
    `;
    const [savedArtifact] = await sql`
      SELECT body,checksum FROM run_artifacts WHERE run_id=${runId}
    `;
    const acceptedEvents = await sql`
      SELECT id FROM run_events WHERE run_id=${runId} AND type='accepted'
    `;
    expect(savedRun.review_state).toBe("accepted");
    expect(savedArtifact).toEqual({
      body: artifactBody,
      checksum: "fixture-checksum",
    });
    expect(acceptedEvents).toHaveLength(1);
  } finally {
    try {
      await second.close();
    } finally {
      try {
        await sql.begin(async (tx) => {
          await tx`DELETE FROM quests WHERE id=${questId}`;
          await tx`DELETE FROM projects WHERE id=${projectId}`;
        });
      } finally {
        await sql.end();
      }
    }
  }
});
