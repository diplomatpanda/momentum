import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test("assistant tasks require explicit approval and commit once", async ({
  baseURL,
  request,
}) => {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !databaseUrl ||
      !isLocalTestTarget(databaseUrl),
    "Requires a disposable local workspace.",
  );
  const sql = postgres(databaseUrl!);
  const headers = { Origin: new URL(baseURL!).origin };
  const title = "Assistant test " + randomUUID();
  const created = await request.post("/api/projects", {
    headers,
    data: { requestId: randomUUID(), name: title },
  });
  expect(created.status()).toBe(201);
  const { project } = await created.json();
  const path = "/quests/projects/" + project.id;
  const turns: string[] = [];
  try {
    const preview = await request.get("/api/assistant", { params: { path } });
    expect(await preview.json()).toEqual({
      context: { label: title, canCreateTasks: true },
    });

    async function propose(tasks: { title: string; notes: string }[]) {
      const data = {
        action: "send",
        requestId: randomUUID(),
        path,
        message: "Plan this project",
      };
      const queued = await request.post("/api/assistant", { headers, data });
      expect(queued.status()).toBe(202);
      const { turn } = await queued.json();
      turns.push(turn.id);
      const retried = await request.post("/api/assistant", { headers, data });
      expect((await retried.json()).turn.id).toBe(turn.id);
      const premature = await request.post("/api/assistant", {
        headers,
        data: { action: "apply", id: turn.id },
      });
      expect(premature.status()).toBe(409);
      // Fixture only. The provider contract is tested independently.
      await sql`UPDATE workspace_assistant_turns SET status='completed',
        reply='Here are the tasks.', tasks=${sql.json(tasks)}, finished_at=now()
        WHERE id=${turn.id}`;
      return turn.id as string;
    }

    const id = await propose([
      { title: "Outline the work", notes: "Confirm the scope." },
      { title: "Review the result", notes: "" },
    ]);
    const approval = { action: "apply", id };
    const denied = await request.post("/api/assistant", {
      headers: { Origin: "https://other.invalid" },
      data: approval,
    });
    expect(denied.status()).toBe(403);
    expect(
      await sql`SELECT id FROM quests WHERE project_id=${project.id}`,
    ).toHaveLength(0);

    const decisions = await Promise.all(
      [0, 1].map(() =>
        request.post("/api/assistant", { headers, data: approval }),
      ),
    );
    for (const response of decisions) {
      expect(response.status()).toBe(200);
      expect((await response.json()).turn.applied).toBe(true);
    }
    expect(
      await sql`SELECT title FROM quests WHERE project_id=${project.id}
      ORDER BY title`,
    ).toEqual([{ title: "Outline the work" }, { title: "Review the result" }]);

    const stale = await propose([{ title: "Stale proposal", notes: "" }]);
    await sql`UPDATE projects SET version=version+1 WHERE id=${project.id}`;
    const staleApproval = await request.post("/api/assistant", {
      headers,
      data: { action: "apply", id: stale },
    });
    expect(staleApproval.status()).toBe(409);
    expect(
      await sql`SELECT id FROM quests WHERE project_id=${project.id}`,
    ).toHaveLength(2);
  } finally {
    for (const id of turns)
      await sql`DELETE FROM workspace_assistant_turns WHERE id=${id}`;
    await sql.end();
  }
});
