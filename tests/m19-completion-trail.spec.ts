import { expect, test, type APIRequestContext } from "@playwright/test";
import { createHash } from "node:crypto";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; version: number };
type Milestone = { id: string; version: number };
type Quest = { id: string; version: number; status?: string };

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Completion trail browser checks require a disposable database.",
  );
});

async function createProject(request: APIRequestContext) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Trail ${crypto.randomUUID()}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

test("shows available trail links, then truthful unavailable history on phone and desktop", async ({
  request,
  page,
}) => {
  const project = await createProject(request);
  const milestoneResponse = await request.post(
    `/api/projects/${project.id}/milestones`,
    { data: { requestId: crypto.randomUUID(), title: "Ship" } },
  );
  expect(milestoneResponse.status()).toBe(201);
  let milestone = (await milestoneResponse.json()).milestone as Milestone;
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      projectId: project.id,
      milestoneId: milestone.id,
      title: "Verify trail",
    },
  });
  expect(questResponse.status()).toBe(201);
  const quest = (await questResponse.json()).quest as Quest;
  const done = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, status: "done" },
  });
  expect(done.status()).toBe(200);
  const doneQuest = (await done.json()).quest as Quest;
  try {
    await page.goto(`/quests/projects/${project.id}`);
    const trail = page.getByRole("region", { name: "Completion trail" });
    await expect(trail).toHaveCount(0);

    const completion = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: true } },
    );
    expect(completion.status()).toBe(200);
    milestone = (await completion.json()).milestone as Milestone;

    await page.reload();
    await expect(trail).toBeVisible();
    await expect(
      trail.getByRole("link", { name: quest.id.slice(0, 8) }),
    ).toHaveAttribute("href", `/quests/${quest.id}`);
    await expect(page.locator("body")).toHaveJSProperty(
      "scrollWidth",
      await page.evaluate(() => window.innerWidth),
    );

    const regroup = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: doneQuest.version, milestoneId: null },
    });
    expect(regroup.status()).toBe(200);
    const reopen = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: false } },
    );
    expect(reopen.status()).toBe(200);
    await page.reload();
    const unavailableTrail = page.getByRole("region", {
      name: "Completion trail",
    });
    await expect(unavailableTrail).toContainText(
      "historical quest unavailable",
    );
    await expect(
      unavailableTrail.getByRole("link", { name: quest.id.slice(0, 8) }),
    ).toHaveCount(0);

    const archive = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "archived" },
    });
    expect(archive.status()).toBe(200);
    await page.reload();
    await expect(
      page.getByRole("region", { name: "Completion trail" }),
    ).toContainText("historical quest unavailable");
  } finally {
    const current = await (
      await request.get(`/api/projects/${project.id}`)
    ).json();
    if (current.project.state !== "archived") {
      await request.patch(`/api/projects/${project.id}`, {
        data: { version: current.project.version, state: "archived" },
      });
    }
  }
});

test("captures a synthetic non-Mock run_accepted artifact without provider use", async ({
  baseURL,
  request,
  page,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Completion trail evidence fixtures require a disposable database.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const project = await createProject(request);
  let milestone: Milestone | undefined;
  let quest: Quest | undefined;
  const runId = crypto.randomUUID();
  const acceptedEventId = crypto.randomUUID();
  const artifactBody = `Synthetic non-Mock artifact ${testInfo.project.name}`;
  const artifactChecksum = createHash("sha256")
    .update(artifactBody)
    .digest("hex");
  try {
    const milestoneResponse = await request.post(
      `/api/projects/${project.id}/milestones`,
      { data: { requestId: crypto.randomUUID(), title: "Evidence" } },
    );
    expect(milestoneResponse.status()).toBe(201);
    milestone = (await milestoneResponse.json()).milestone as Milestone;
    const questResponse = await request.post("/api/quests", {
      data: {
        requestId: crypto.randomUUID(),
        projectId: project.id,
        milestoneId: milestone.id,
        title: "Accepted evidence",
      },
    });
    expect(questResponse.status()).toBe(201);
    quest = (await questResponse.json()).quest as Quest;
    const done = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: quest.version, status: "done" },
    });
    expect(done.status()).toBe(200);
    const doneQuest = (await done.json()).quest as Quest;
    const [agent] = await sql`SELECT id FROM agents WHERE template_id='scout'`;
    expect(agent).toBeTruthy();
    const scope = {
      goal: "Synthetic evidence only.",
      questTitle: "Accepted evidence",
      questNotes: null,
      items: [],
      capabilityIds: [],
    };
    await sql`INSERT INTO agent_runs(
      id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
      adapter_id,model,finished_at
    ) VALUES(
      ${runId},${quest.id},${agent.id},${crypto.randomUUID()},'draft','completed',
      'accepted',${sql.json(scope)},'opencode','synthetic/model',now()
    )`;
    await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
      VALUES(${crypto.randomUUID()},${runId},${artifactBody},${artifactChecksum})`;
    await sql`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id)
      VALUES(${crypto.randomUUID()},${runId},1,'accepted',${sql.json({ fixture: true })},${crypto.randomUUID()})`;
    await sql`INSERT INTO project_events(id,project_id,event_type,payload,created_at)
      VALUES(${acceptedEventId},${project.id},'run_accepted',${sql.json({ questId: quest.id, runId })},now())`;

    const completion = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: true } },
    );
    expect(completion.status()).toBe(200);
    await page.goto(`/quests/projects/${project.id}`);
    const trail = page.getByRole("region", { name: "Completion trail" });
    await expect(trail).toBeVisible();
    await expect(trail.getByText(/accepted\s*·/)).toBeVisible();
    await expect(trail.getByRole("link", { name: "Open run" })).toHaveAttribute(
      "href",
      `/runs/${runId}`,
    );
    await expect(
      trail.getByRole("link", { name: "Open artifact in run" }),
    ).toHaveAttribute("href", `/runs/${runId}`);
    const [event] = await sql`
      SELECT payload FROM project_events
      WHERE id=${acceptedEventId}
    `;
    expect(event.payload).toEqual(
      expect.objectContaining({ questId: quest.id, runId }),
    );
    const [completionEvent] = await sql`
      SELECT payload FROM project_events
      WHERE project_id=${project.id} AND event_type='milestone_updated'
        AND payload->'completed'->>'to'='true'
      ORDER BY created_at DESC,id DESC LIMIT 1
    `;
    expect(completionEvent.payload.completionTrail.quests[0]).toEqual(
      expect.objectContaining({
        completionEventId: acceptedEventId,
        acceptedArtifact: expect.objectContaining({
          runId,
          checksum: artifactChecksum,
        }),
      }),
    );
    expect(doneQuest.status).toBe("done");
  } finally {
    try {
      await sql.begin(async (tx) => {
        // Only this disposable fixture's run should disappear from Crew history.
        await tx`DELETE FROM agent_runs
          WHERE id=${runId} AND owner_key='local' AND model='synthetic/model'`;
        await tx`UPDATE projects
          SET state='archived',
              archived_from_state=CASE WHEN state='archived' THEN archived_from_state ELSE state END,
              version=version+1
          WHERE id=${project.id}`;
      });
    } finally {
      await sql.end();
    }
  }
});
