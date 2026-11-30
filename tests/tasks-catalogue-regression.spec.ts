import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

function id() {
  return crypto.randomUUID();
}

test.describe.configure({ mode: "serial" });

test("seeded task origin and checkpoint archive remain usable", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const requestId = id();
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId,
      name: "Catalogue regression " + requestId.slice(0, 8),
      description: "Disposable browser regression project",
    },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const projectBody = (await projectResponse.json()) as {
    project: { id: string; version: number; name: string };
  };
  const project = projectBody.project;
  const taskTitle = "Origin task " + requestId.slice(0, 8);
  const taskResponse = await request.post("/api/tasks", {
    data: {
      requestId: id(),
      title: taskTitle,
      projectId: project.id,
      notes: "Task origin regression",
    },
  });
  expect(taskResponse.ok()).toBeTruthy();
  const task = ((await taskResponse.json()) as { task: { id: string } }).task;

  try {
    const latestBeforeCheckpoint = await request.get(
      "/api/projects/" + project.id,
    );
    const latestProject = (await latestBeforeCheckpoint.json()) as {
      project: { version: number };
    };
    const checkpointResponse = await request.patch(
      "/api/projects/" + project.id,
      {
        data: {
          version: latestProject.project.version,
          checkpoint: {
            lastDecision: "Seeded decision",
            nextAction: "Seeded next action",
          },
        },
      },
    );
    expect(
      checkpointResponse.ok(),
      await checkpointResponse.text(),
    ).toBeTruthy();

    await page.goto(
      "/tasks?taskQuery=" +
        encodeURIComponent(taskTitle) +
        "&project=" +
        encodeURIComponent(project.name),
    );
    await expect(
      page.getByRole("searchbox", { name: "Search tasks" }),
    ).toHaveValue(taskTitle);
    await page
      .getByRole("button", { name: taskTitle + " " + project.name })
      .click();
    const taskHref = await page
      .getByRole("link", { name: "Open task" })
      .getAttribute("href");
    expect(taskHref).toContain("/tasks/" + task.id);
    expect(taskHref).toContain("?from=search");
    const expectedReturn = new URLSearchParams({
      taskQuery: taskTitle,
      project: project.name,
    }).toString();
    expect(taskHref).toContain(encodeURIComponent("/tasks?" + expectedReturn));

    const checkpointHistory = await request.get(
      "/api/projects/" + project.id + "?checkpointHistory=1",
    );
    expect(checkpointHistory.ok()).toBeTruthy();
    const historyBody = (await checkpointHistory.json()) as {
      items: Array<{ payload: { nextAction?: string } }>;
      nextCursor: unknown;
    };
    expect(
      historyBody.items.some(
        (item) => item.payload.nextAction === "Seeded next action",
      ),
    ).toBeTruthy();
  } finally {
    const latest = await request.get("/api/projects/" + project.id);
    const current = latest.ok()
      ? ((await latest.json()) as { project: { version: number } }).project
      : null;
    if (current) {
      await request.patch("/api/projects/" + project.id, {
        data: { version: current.version, state: "archived" },
      });
    }
  }
});

test("new-task focus renders only quests from the latest coordinator receipt", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database from the desktop test project.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const requestId = crypto.randomUUID();
  const assistantRequestId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  const focusedTaskId = crypto.randomUUID();
  const decoyTaskId = crypto.randomUUID();
  const focusedTitle = "Coordinator focus " + focusedTaskId.slice(0, 8);
  const decoyTitle = "Coordinator decoy " + decoyTaskId.slice(0, 8);
  const scope = {
    goal: "Coordinator focus fixture",
    sourceRefs: [],
    proposalVersion: 1,
    immutableArtifactChecksum: "a".repeat(64),
    selectionFingerprint: "b".repeat(64),
    fixtureRevision: "m17-coordinator-fixture-v1",
    destination: "mock",
  };
  const runScope = { kind: "assistant_coordinator", ...scope };
  try {
    const [movement] = await sql`
      SELECT id FROM agents WHERE template_id='movement'
    `;
    await sql`
      INSERT INTO assistant_requests
        (id,owner_key,request_id,kind,question,scope,fingerprint,destination)
      VALUES
        (${assistantRequestId},'local',${requestId},'coordinator',${scope.goal},
         ${sql.json(scope)},${"c".repeat(64)},'mock')
    `;
    await sql`
      INSERT INTO quests
        (id,owner_key,request_id,title,notes,status,created_at,updated_at,version)
      VALUES
        (${focusedTaskId},'local',${crypto.randomUUID()},${focusedTitle},'focus fixture','ready',now(),now(),1),
        (${decoyTaskId},'local',${crypto.randomUUID()},${decoyTitle},'decoy fixture','ready',now(),now(),1)
    `;
    await sql`
      INSERT INTO agent_runs
        (id,owner_key,assistant_request_id,agent_id,request_id,run_kind,scenario,
         status,review_state,scope,adapter_id,version)
      VALUES
        (${runId},'local',${assistantRequestId},${movement.id},${crypto.randomUUID()},
         'assistant_coordinator','draft','completed','pending',${sql.json(runScope)},'mock',1)
    `;
    const approvalRequestId = crypto.randomUUID();
    await sql`
      INSERT INTO run_events(id,run_id,sequence,type,payload,request_id)
      VALUES
        (${crypto.randomUUID()},${runId},1,'accepted',${sql.json({
          action: "accept",
          approvalRequestId,
          expectedRunVersion: 1,
          acceptedRunVersion: 2,
        })},${approvalRequestId})
    `;
    await sql`
      UPDATE agent_runs
      SET review_state='accepted', version=2
      WHERE id=${runId}
    `;
    const item = {
      itemId: crypto.randomUUID(),
      kind: "quest",
      targetId: focusedTaskId,
      expectedVersion: null,
      resultingVersion: 1,
    };
    const result = {
      requestId,
      runId,
      acceptedRunVersion: 2,
      proposalVersion: 1,
      immutableArtifactChecksum: "a".repeat(64),
      selectionFingerprint: "b".repeat(64),
      approvalFingerprint: "c".repeat(64),
      selectedItemIds: [item.itemId],
      items: [item],
    };
    await sql`
      INSERT INTO coordinator_apply_results
        (id,owner_key,request_id,run_id,accepted_run_version,proposal_version,
         immutable_artifact_checksum,selection_fingerprint,approval_fingerprint,
         selected_item_ids,expected_items,result,result_checksum)
      VALUES
        (${crypto.randomUUID()},'local',${crypto.randomUUID()},${runId},2,1,
         ${"a".repeat(64)},${"b".repeat(64)},${"c".repeat(64)},
         ${JSON.stringify([item.itemId])}::text::jsonb,
         ${JSON.stringify([item])}::text::jsonb,
         ${JSON.stringify(result)}::text::jsonb,${"d".repeat(64)})
    `;
    await page.goto("/tasks?focus=new");
    await expect(
      page.getByRole("searchbox", { name: "Search tasks" }),
    ).toHaveValue(`__ids:${focusedTaskId}`);
    await expect(page.getByText(focusedTitle, { exact: true })).toBeVisible();
    await expect(page.getByText(decoyTitle, { exact: true })).toHaveCount(0);
  } finally {
    // This test is explicitly gated to a disposable database. Disable the
    // append-only delete guard only for deterministic fixture cleanup.
    await sql`ALTER TABLE coordinator_apply_results DISABLE TRIGGER coordinator_apply_results_no_delete`;
    await sql`DELETE FROM coordinator_apply_results WHERE run_id=${runId}`;
    await sql`ALTER TABLE coordinator_apply_results ENABLE TRIGGER coordinator_apply_results_no_delete`;
    await sql`DELETE FROM agent_runs WHERE id=${runId}`;
    await sql`DELETE FROM assistant_requests WHERE id=${assistantRequestId}`;
    await sql`DELETE FROM quests WHERE id IN (${focusedTaskId},${decoyTaskId})`;
    await sql.end();
  }
});
