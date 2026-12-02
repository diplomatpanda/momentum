import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { verifiedGeneralistHarness } from "./generalist-fixture";

test("only eight concurrent assignments are admitted and a full queue still replays", async ({
  baseURL,
  request,
}) => {
  test.skip(
    process.env.MOMENTUM_QUEUE_TEST !== "1" ||
      !baseURL ||
      new URL(baseURL).hostname !== "127.0.0.1" ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Run on an otherwise empty disposable database without its worker.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
  const questIds = Array.from({ length: 12 }, () => crypto.randomUUID());
  try {
    const [count] = await sql`SELECT count(*)::int AS count FROM agent_runs`;
    expect(count.count).toBe(0);
    for (const id of questIds)
      await sql`INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
        VALUES(${id},${crypto.randomUUID()},'Queue fixture','ready',now(),now())`;
    await sql`INSERT INTO worker_heartbeat(id,checked_at,harnesses) VALUES(1,now(),${sql.json([verifiedGeneralistHarness])})
      ON CONFLICT(id) DO UPDATE SET checked_at=now(),harnesses=EXCLUDED.harnesses`;
    const assignments = await Promise.all(
      questIds.map(async (id) => {
        const url = `/api/quests/${id}/runs`;
        const data = {
          requestId: crypto.randomUUID(),
          questVersion: 1,
          selection: "generalist",
          goal: "Exercise the waiting queue.",
          includeQuestNotes: false,
          items: [],
        };
        const response = await request.post(`${url}/preflight`, { data });
        expect(response.ok()).toBeTruthy();
        const { preflight } = await response.json();
        return {
          url,
          data: { ...data, preflightFingerprint: preflight.fingerprint },
        };
      }),
    );
    const results = await Promise.all(
      assignments.map(({ url, data }) => request.post(url, { data })),
    );
    expect(results.map((response) => response.status()).sort()).toEqual([
      ...Array(8).fill(201),
      ...Array(4).fill(429),
    ]);
    const admittedIndex = results.findIndex(
      (response) => response.status() === 201,
    );
    const original = await results[admittedIndex].json();
    const { url, data } = assignments[admittedIndex];
    const replay = await request.post(url, { data });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).run.id).toBe(original.run.id);
    const [waiting] =
      await sql`SELECT count(*)::int AS count FROM agent_runs WHERE status='queued'`;
    expect(waiting.count).toBe(8);
  } finally {
    await sql`DELETE FROM quests WHERE id = ANY(${sql.array(questIds, 2950)}::uuid[])`;
    await sql.end();
  }
});
