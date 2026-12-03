import { expect, test, type APIRequestContext } from "@playwright/test";
import { createHash } from "node:crypto";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; version: number; state: string };
type Milestone = { id: string; version: number };
type Quest = { id: string; version: number };

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Completion evidence requires a disposable database targeted by the browser.",
  );
});

async function createProject(request: APIRequestContext): Promise<Project> {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M19 evidence ${crypto.randomUUID()}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

async function createMilestone(
  request: APIRequestContext,
  projectId: string,
): Promise<Milestone> {
  const response = await request.post(`/api/projects/${projectId}/milestones`, {
    data: { requestId: crypto.randomUUID(), title: "Release evidence" },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).milestone as Milestone;
}

async function createDoneQuest(
  request: APIRequestContext,
  projectId: string,
  milestoneId: string,
  title: string,
): Promise<Quest> {
  const created = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      projectId,
      milestoneId,
      title,
    },
  });
  expect(created.status()).toBe(201);
  const quest = (await created.json()).quest as Quest;
  const completed = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, status: "done" },
  });
  expect(completed.status()).toBe(200);
  return (await completed.json()).quest as Quest;
}

async function evidenceCounts(
  sql: ReturnType<typeof postgres>,
  projectId: string,
  runId: string,
) {
  const [counts] = await sql`
    SELECT
      (SELECT count(*)::int FROM project_events WHERE project_id=${projectId}) AS events,
      (SELECT count(*)::int FROM agent_runs WHERE id=${runId}) AS runs,
      (SELECT count(*)::int FROM run_events WHERE run_id=${runId}) AS run_events,
      (SELECT count(*)::int FROM run_artifacts WHERE run_id=${runId}) AS artifacts
  `;
  return counts;
}

test("persists factual evidence once and keeps archived history read-only", async ({
  page,
  request,
}) => {
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const project = await createProject(request);
  const milestone = await createMilestone(request, project.id);
  const firstQuest = await createDoneQuest(
    request,
    project.id,
    milestone.id,
    "Verify the release notes",
  );
  const acceptedQuest = await createDoneQuest(
    request,
    project.id,
    milestone.id,
    "Accept the release artifact",
  );
  const runId = crypto.randomUUID();
  const acceptedEventId = crypto.randomUUID();
  const revisionEventId = crypto.randomUUID();
  const acceptanceEventId = crypto.randomUUID();
  const legacyEventId = crypto.randomUUID();
  const requestIds = [crypto.randomUUID(), crypto.randomUUID()];
  const artifactBody = "Synthetic M19 accepted artifact without citations.";
  const artifactChecksum = createHash("sha256")
    .update(artifactBody)
    .digest("hex");

  try {
    const checkpoint = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: project.version,
        checkpoint: {
          lastDecision: "Keep the accepted release artifact.",
          nextAction: "Publish the verified notes.",
        },
      },
    });
    expect(checkpoint.status()).toBe(200);

    // This is the pre-trail event shape the browser must continue to label as
    // a prior completion, without inventing current membership or evidence.
    await sql`
      INSERT INTO project_events(id,project_id,event_type,payload,created_at)
      VALUES(
        ${legacyEventId},${project.id},'milestone_updated',
        ${sql.json({
          milestoneId: milestone.id,
          title: { from: "Release evidence", to: "Release evidence" },
          completed: { from: false, to: true },
        })},
        now() - interval '1 second'
      )
    `;

    const [agent] = await sql`
      SELECT id FROM agents WHERE owner_key='local' AND template_id='scout'
      ORDER BY id LIMIT 1
    `;
    expect(agent).toBeTruthy();
    await sql`
      INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,model,finished_at
      ) VALUES(
        ${runId},${acceptedQuest.id},${agent.id},${crypto.randomUUID()},
        'draft','completed','accepted',${sql.json({
          goal: "Synthetic evidence only.",
          questTitle: "Accept the release artifact",
          questNotes: null,
          items: [],
          capabilityIds: [],
        })},'opencode','synthetic/m19',now()
      )
    `;
    await sql`
      INSERT INTO run_artifacts(id,run_id,body,checksum)
      VALUES(${crypto.randomUUID()},${runId},${artifactBody},${artifactChecksum})
    `;
    await sql`
      INSERT INTO run_events(id,run_id,sequence,type,payload,request_id)
      VALUES
        (${revisionEventId},${runId},1,'changes_requested',${sql.json({
          revision: "Tighten the release notes.",
        })},${requestIds[0]}),
        (${acceptanceEventId},${runId},2,'accepted',${sql.json({
          accepted: true,
        })},${requestIds[1]})
    `;
    await sql`
      INSERT INTO project_events(id,project_id,event_type,payload,created_at)
      VALUES(${acceptedEventId},${project.id},'run_accepted',${sql.json({
        questId: acceptedQuest.id,
        runId,
      })},now())
    `;

    const completion = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: true } },
    );
    expect(completion.status()).toBe(200);

    const beforeRead = await evidenceCounts(sql, project.id, runId);
    const projectEvents = await sql`
      SELECT id, event_type, payload
      FROM project_events
      WHERE project_id=${project.id}
      ORDER BY created_at, id
    `;
    const legacyEvent = projectEvents.find(({ id }) => id === legacyEventId);
    expect(legacyEvent).toMatchObject({
      event_type: "milestone_updated",
      payload: {
        milestoneId: milestone.id,
        completed: { from: false, to: true },
      },
    });
    const acceptedEvent = projectEvents.find(
      ({ id }) => id === acceptedEventId,
    );
    expect(acceptedEvent).toMatchObject({
      event_type: "run_accepted",
      payload: { questId: acceptedQuest.id, runId },
    });
    expect(projectEvents.filter(({ id }) => id === legacyEventId)).toHaveLength(
      1,
    );
    expect(
      projectEvents.filter(({ id }) => id === acceptedEventId),
    ).toHaveLength(1);
    const runEvents = await sql`
      SELECT sequence, type, payload
      FROM run_events
      WHERE run_id=${runId}
      ORDER BY sequence
    `;
    expect(runEvents.map(({ type }) => type)).toEqual([
      "changes_requested",
      "accepted",
    ]);
    const [artifact] = await sql`
      SELECT body, checksum FROM run_artifacts WHERE run_id=${runId}
    `;
    expect(artifact).toEqual({
      body: artifactBody,
      checksum: artifactChecksum,
    });
    const [runSnapshot] = await sql`
      SELECT status, review_state FROM agent_runs WHERE id=${runId}
    `;
    expect(runSnapshot).toEqual({
      status: "completed",
      review_state: "accepted",
    });
    const groupedQuests = await sql`
      SELECT id, status, milestone_id
      FROM quests
      WHERE id IN (${firstQuest.id}, ${acceptedQuest.id})
      ORDER BY id
    `;
    expect(groupedQuests).toEqual(
      expect.arrayContaining([
        { id: firstQuest.id, status: "done", milestone_id: milestone.id },
        { id: acceptedQuest.id, status: "done", milestone_id: milestone.id },
      ]),
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/quests/projects/${project.id}`);
    await expect(page).toHaveURL(new RegExp(`/quests/projects/${project.id}$`));
    expect(await evidenceCounts(sql, project.id, runId)).toEqual(beforeRead);
    await page.reload();
    expect(await evidenceCounts(sql, project.id, runId)).toEqual(beforeRead);

    const archived = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version + 1, state: "archived" },
    });
    expect(archived.status()).toBe(200);
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/quests/projects/${project.id}$`));
    const [archivedProject] = await sql`
      SELECT state FROM projects WHERE id=${project.id}
    `;
    expect(archivedProject.state).toBe("archived");
    expect(
      await sql`SELECT body, checksum FROM run_artifacts WHERE run_id=${runId}`,
    ).toEqual([artifact]);
    expect(
      await sql`SELECT status, review_state FROM agent_runs WHERE id=${runId}`,
    ).toEqual([runSnapshot]);
    expect(await evidenceCounts(sql, project.id, runId)).toEqual({
      ...beforeRead,
      events: beforeRead.events + 1,
    });
  } finally {
    try {
      // Archive only this synthetic project and remove only this synthetic run;
      // no shared Crew rows or unrelated history are touched.
      await sql`
        DELETE FROM agent_runs
        WHERE id=${runId} AND owner_key='local' AND model='synthetic/m19'
      `;
      await sql`
        UPDATE projects
        SET state='archived',
            archived_from_state=CASE
              WHEN state='archived' THEN archived_from_state ELSE state END,
            version=version+1
        WHERE id=${project.id} AND owner_key='local'
      `;
    } finally {
      await sql.end();
    }
  }
});
