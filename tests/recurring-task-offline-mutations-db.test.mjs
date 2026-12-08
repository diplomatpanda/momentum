import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

function todayUTC() { return new Date().toISOString().slice(0, 10); }
test(
  "offline recurring-task completion replays once and removes the due state",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("recurring_task_offline", async ({ sql, url }) => {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          interopDefault: true,
          moduleCache: false,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const { createRecurringTask } = await jiti.import("../lib/db/recurring-tasks.ts");
        const { POST } = await jiti.import("../app/api/sync/mutations/route.ts");
        const { getOfflineRecord } = await jiti.import("../lib/db/offline-feed.ts");
        const created = await createRecurringTask({
          requestId: randomUUID(),
          title: "Take out compost",
          schedule: {
            timezone: "UTC",
            startDate: todayUTC(),
            endDate: null,
            frequency: "daily",
            interval: 1,
            dueOffsetDays: 0,
          },
        });
        const item = created.recurringTask;
        const occurrence = item.currentOccurrence;
        const [{ epoch }] = await sql.unsafe("SELECT epoch FROM offline_sync_state WHERE id=true");
        const operation = {
          requestId: randomUUID(),
          kind: "recurring_task",
          id: item.id,
          action: "complete",
          baseVersion: item.version,
          base: (await getOfflineRecord(sql, "recurring_task", item.id)).data,
          changes: {
            occurrenceId: occurrence.id,
            occurrenceVersion: occurrence.version,
          },
        };
        async function send(current) {
          const response = await POST(new Request("http://localhost/api/sync/mutations", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ epoch, operations: [current] }),
          }));
          assert.equal(response.status, 200);
          return (await response.json()).results[0];
        }
        const applied = await send(operation);
        assert.equal(applied.status, "applied", JSON.stringify(applied));
        assert.equal(applied.record.data.state, "waiting_to_schedule");
        const replay = await send(operation);
        assert.equal(replay.status, "applied", JSON.stringify(replay));
        const task = await getOfflineRecord(sql, "recurring_task", item.id);
        const completedOccurrence = await getOfflineRecord(sql, "recurring_task_occurrence", occurrence.id);
        assert.equal(task.data.state, "waiting_to_schedule");
        assert.equal(completedOccurrence.data.state, "complete");
        assert.equal(
          Number((await sql.unsafe("SELECT count(*) AS count FROM recurring_task_occurrences WHERE recurring_task_id=$1", [item.id]))[0].count),
          1,
        );
      } finally {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      }
    });
  },
);
