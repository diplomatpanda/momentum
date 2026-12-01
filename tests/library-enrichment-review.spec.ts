import { expect, test } from "@playwright/test";
import postgres from "postgres";

test("applying confirmed suggestions preserves tags and creates one canonical link", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !baseURL ||
      new URL(baseURL).hostname !== "127.0.0.1" ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use the disposable test database from the desktop test project.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const runId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const suggestionId = crypto.randomUUID();
  let itemId: string | undefined;
  try {
    const created = await request.post("/api/library", {
      data: {
        text: "Library review fixture " + runId,
        requestId: crypto.randomUUID(),
      },
    });
    expect(created.status()).toBe(201);
    const { item } = await created.json();
    itemId = item.id as string;
    const itemUrl = "/api/library/" + itemId;
    const tagged = await request.patch(itemUrl, {
      data: {
        version: item.version,
        title: item.title,
        context: item.userComment,
        tags: ["user-tag"],
      },
    });
    expect(tagged.status()).toBe(200);
    const version = (await tagged.json()).item.version as number;
    const [agent] = await sql`SELECT id FROM agents WHERE template_id='scout'`;
    const candidate = {
      id: projectId,
      name: "Review fixture " + projectId,
      state: "active",
    };
    await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
      VALUES(${projectId},${crypto.randomUUID()},${candidate.name},'active',now(),now())`;
    await sql`INSERT INTO agent_runs(id,agent_id,request_id,scenario,status,scope,adapter_id,run_kind,content_item_id,review_state,finished_at)
      VALUES(${runId},${agent.id},${crypto.randomUUID()},'draft','completed','{}','opencode-go','library_enrichment',${itemId},'pending',now())`;
    await sql`INSERT INTO library_suggestions(id,content_item_id,run_id,item_version,suggestion_json,project_candidates,generated_at)
      VALUES(${suggestionId},${itemId},${runId},${version},${sql.json({
        summary: "A simulated result awaiting review.",
        tags: [
          { label: "research", reason: "Confirmed evidence." },
          { label: "leave-out", reason: "Unselected." },
        ],
        projects: [{ projectId, reason: "Confirmed link." }],
      })},${sql.json([candidate])},now())`;
    const suggestions = await request.get(itemUrl + "/suggestion");
    expect((await suggestions.json()).suggestions[0]).toMatchObject({
      id: suggestionId,
      status: "completed",
      generatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    const endpoint = itemUrl + "/suggestion/" + suggestionId;
    const apply = {
      requestId: crypto.randomUUID(),
      action: "apply",
      confirmed: true,
      selectedTags: ["research"],
      selectedProjectIds: [projectId],
      itemVersion: version,
      suggestionVersion: 1,
    };
    expect(
      (
        await request.post(endpoint, { data: { ...apply, confirmed: false } })
      ).status(),
    ).toBe(409);
    expect(
      (
        await request.post(endpoint, {
          data: { ...apply, itemVersion: version - 1 },
        })
      ).status(),
    ).toBe(409);
    expect(
      (
        await request.post(endpoint, {
          data: { ...apply, selectedTags: ["injected"] },
        })
      ).status(),
    ).toBe(409);
    const rejection = await request.post(endpoint, {
      data: {
        ...apply,
        requestId: crypto.randomUUID(),
        action: "reject-option",
        optionKey: "tag:leave-out",
        reason: "Too generic",
      },
    });
    expect(rejection.status(), await rejection.text()).toBe(200);
    expect(
      (await (await request.get(itemUrl + "/suggestion")).json()).rejected,
    ).toContain("tag:leave-out");
    expect(
      (
        await request.post(endpoint, {
          data: { ...apply, selectedTags: ["leave-out"] },
        })
      ).status(),
    ).toBe(409);
    const applied = await request.post(endpoint, { data: apply });
    expect(applied.status(), await applied.text()).toBe(200);
    expect((await request.post(endpoint, { data: apply })).status()).toBe(200);
    const result = await request.get(itemUrl);
    expect((await result.json()).item.tags).toEqual(["research", "user-tag"]);
    expect(
      await sql`SELECT project_id FROM project_library_items WHERE item_id=${itemId}`,
    ).toEqual([{ project_id: projectId }]);
    const [decisions] =
      await sql`SELECT count(*)::int AS count FROM run_events WHERE run_id=${runId} AND type='suggestion_applied'`;
    expect(decisions.count).toBe(1);
    const undo = {
      action: "undo",
      requestId: crypto.randomUUID(),
      suggestionVersion: 2,
    };
    expect(
      (
        await request.post(endpoint, {
          data: { ...undo, suggestionVersion: 1 },
        })
      ).status(),
    ).toBe(409);
    const undone = await request.post(endpoint, { data: undo });
    expect(undone.status(), await undone.text()).toBe(200);
    expect((await request.post(endpoint, { data: undo })).status()).toBe(200);
    expect((await (await request.get(itemUrl)).json()).item.tags).toEqual([
      "user-tag",
    ]);
    expect(
      await sql`SELECT project_id FROM project_library_items WHERE item_id=${itemId}`,
    ).toHaveLength(0);
  } finally {
    if (itemId) await request.delete("/api/library/" + itemId);
    await sql`DELETE FROM agent_runs WHERE id=${runId}`;
    await sql`DELETE FROM projects WHERE id=${projectId}`;
    await sql.end();
  }
});
