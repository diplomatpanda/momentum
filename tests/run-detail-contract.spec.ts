import { expect, test } from "@playwright/test";
import postgres from "postgres";

const createdAt = "2025-11-01T01:02:03.000Z";

for (const kind of ["quest", "library_enrichment"] as const) {
  test(`reads stored ${kind} output without crossing its owner boundary`, async ({
    request,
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
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const target = crypto.randomUUID();
    const run = crypto.randomUUID();
    const review = crypto.randomUUID();
    const quest = kind === "quest";
    try {
      const [timestamp] = await sql<
        { text: string }[]
      >`SELECT ${createdAt}::timestamptz::text AS text`;
      const [agent] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      if (quest) {
        await sql`INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
          VALUES(${target},${crypto.randomUUID()},'Review test quest','ready',now(),now())`;
      } else {
        await sql`INSERT INTO content_items(id,request_id,kind,title,body,captured_at,created_at,updated_at)
          VALUES(${target},${crypto.randomUUID()},'Note','Review test item','Sample',now(),now(),now())`;
      }
      await sql`INSERT INTO agent_runs(id,agent_id,request_id,run_kind,quest_id,content_item_id,scenario,status,scope)
        VALUES(${run},${agent.id},${crypto.randomUUID()},${kind},${quest ? target : null},${quest ? null : target},'draft','failed',
          ${sql.json({ goal: "Review fixture", questTitle: "Review test quest" })})`;
      const url = `/api/runs/${run}`;
      const empty = await request.get(url);
      expect(empty.ok()).toBe(true);
      expect(await empty.json()).toMatchObject({
        events: [],
        artifact: null,
        [quest ? "approval" : "suggestion"]: null,
      });
      for (const sequence of [2, 1]) {
        await sql`INSERT INTO run_events(id,run_id,sequence,type,payload,created_at)
          VALUES(${crypto.randomUUID()},${run},${sequence},'fixture',${sql.json({ sequence })},${createdAt})`;
      }
      await sql`INSERT INTO run_artifacts(id,run_id,body,checksum,created_at)
        VALUES(${crypto.randomUUID()},${run},'Draft body','fixture-checksum',${createdAt})`;
      if (quest) {
        await sql`INSERT INTO run_approvals(id,run_id,action,target,status,created_at)
          VALUES(${review},${run},'fixture action','fixture target','pending',${createdAt})`;
      } else {
        await sql`INSERT INTO library_suggestions(id,content_item_id,run_id,item_version,created_at)
          VALUES(${review},${target},${run},1,${createdAt})`;
      }
      const saved = await request.get(url);
      expect(saved.ok()).toBe(true);
      expect(saved.headers()["cache-control"]).toBe("no-store");
      const detail = await saved.json();
      expect(detail.events).toEqual(
        [1, 2].map((sequence) => ({
          sequence,
          type: "fixture",
          payload: { sequence },
          createdAt: timestamp.text,
        })),
      );
      expect(detail.artifact).toEqual({
        body: "Draft body",
        checksum: "fixture-checksum",
        createdAt: timestamp.text,
      });
      if (quest) {
        expect(detail.approval).toEqual({
          id: review,
          action: "fixture action",
          target: "fixture target",
          status: "pending",
          createdAt: timestamp.text,
          decidedAt: null,
        });
        expect(detail).not.toHaveProperty("suggestion");
      } else {
        expect(detail.suggestion).toEqual({
          id: review,
          status: "pending",
          version: 1,
          createdAt: timestamp.text,
          structured: null,
          projectCandidates: [],
          existingTags: [],
          existingProjects: [],
        });
        expect(detail).not.toHaveProperty("approval");
      }
      await sql`UPDATE agent_runs SET owner_key='other-test-owner' WHERE id=${run}`;
      expect((await request.get(url)).status()).toBe(404);
      expect(
        (await request.get(`/api/runs/${crypto.randomUUID()}`)).status(),
      ).toBe(404);
    } finally {
      try {
        if (quest) await sql`DELETE FROM quests WHERE id=${target}`;
        else await sql`DELETE FROM content_items WHERE id=${target}`;
      } finally {
        await sql.end();
      }
    }
  });
}
