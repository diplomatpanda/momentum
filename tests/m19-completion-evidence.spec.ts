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

test("renders factual evidence once and keeps archived history read-only", async ({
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
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/quests/projects/${project.id}`);
    const trail = page.getByRole("region", { name: "Completion trail" });
    await expect(trail).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/quests/projects/${project.id}$`));
    await expect(page.getByText("Mark complete", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.locator(".milestone-state")).toHaveText("Complete");

    // The legacy entry and the immutable current snapshot are distinct facts.
    await expect(trail.locator("article")).toHaveCount(2);
    await expect(
      trail.getByText("Prior completion", { exact: true }),
    ).toHaveCount(1);
    const currentEntry = trail.locator("article").filter({
      hasText: "Checkpoint saved",
    });
    await expect(currentEntry).toHaveCount(1);
    await expect(currentEntry).toContainText("Publish the verified notes.");
    await expect(currentEntry).toContainText("changes requested");
    await expect(currentEntry).toContainText("accepted");
    await expect(currentEntry).toContainText("Provenance missing");

    // Both grouped quests remain in the snapshot; the accepted evidence is
    // linked once per factual decision/artifact and is never duplicated by a read.
    for (const quest of [firstQuest, acceptedQuest]) {
      await expect(
        currentEntry.getByRole("link", { name: quest.id.slice(0, 8) }),
      ).toHaveCount(1);
    }
    await expect(
      currentEntry.getByRole("link", { name: "Open run" }),
    ).toHaveCount(2);
    await expect(
      currentEntry.getByRole("link", { name: "Open artifact in run" }),
    ).toHaveCount(1);
    await expect(trail).toHaveCount(1);

    await currentEntry.getByRole("link", { name: "Open run" }).first().focus();
    await expect(
      currentEntry.getByRole("link", { name: "Open run" }).first(),
    ).toBeFocused();
    expect(
      await currentEntry
        .getByRole("link", { name: "Open run" })
        .first()
        .evaluate((element) => getComputedStyle(element).outlineWidth),
    ).not.toBe("0px");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(
      await currentEntry
        .getByRole("link", { name: "Open run" })
        .first()
        .evaluate((element) => {
          const style = getComputedStyle(element);
          return (
            matchMedia("(prefers-reduced-motion: reduce)").matches &&
            [style.transitionDuration, style.animationDuration].every((value) =>
              value
                .split(",")
                .every((duration) => Number.parseFloat(duration) <= 0.01),
            )
          );
        }),
    ).toBe(true);

    const afterRead = await evidenceCounts(sql, project.id, runId);
    expect(afterRead).toEqual(beforeRead);
    await page.reload();
    expect(await evidenceCounts(sql, project.id, runId)).toEqual(beforeRead);

    const archived = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version + 1, state: "archived" },
    });
    expect(archived.status()).toBe(200);
    await page.reload();
    const archivedTrail = page.getByRole("region", {
      name: "Completion trail",
    });
    await expect(archivedTrail).toBeVisible();
    await expect(
      archivedTrail.locator("article").filter({ hasText: "Checkpoint saved" }),
    ).toContainText("accepted");
    await expect(
      archivedTrail.getByRole("link", { name: acceptedQuest.id.slice(0, 8) }),
    ).toHaveAttribute("href", `/quests/${acceptedQuest.id}`);
    await expect(
      archivedTrail.getByRole("link", { name: "Open artifact in run" }),
    ).toHaveAttribute("href", `/runs/${runId}`);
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
