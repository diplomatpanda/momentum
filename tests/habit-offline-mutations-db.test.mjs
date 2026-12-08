import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

test(
  "offline habit check-ins replay once and reject stale edits",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "habit_offline_mutations",
      async ({ sql, url }) => {
        const saved = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        try {
          const jiti = createJiti(fileURLToPath(import.meta.url), {
            interopDefault: true,
            alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
          });
          const { createHabit } = await jiti.import("../lib/db/habits.ts");
          const { POST } = await jiti.import(
            "../app/api/sync/mutations/route.ts",
          );
          const { localCivilDate } = await jiti.import(
            "../lib/weekly-shortlist.ts",
          );
          const today = localCivilDate("America/New_York");
          const habit = await createHabit({
            requestId: randomUUID(),
            title: "Offline reading",
          });
          const [{ epoch }] =
            await sql`SELECT epoch FROM offline_sync_state WHERE id=true`;
          const checkIn = {
            requestId: randomUUID(),
            kind: "habit_check_in",
            id: randomUUID(),
            action: "create",
            baseVersion: 0,
            base: {},
            changes: {
              habitId: habit.habit.id,
              checkInDate: today,
              completed: true,
            },
          };
          async function send(operation) {
            const response = await POST(
              new Request("http://localhost/api/sync/mutations", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ epoch, operations: [operation] }),
              }),
            );
            assert.equal(response.status, 200);
            return (await response.json()).results[0];
          }
          const created = await send(checkIn);
          assert.equal(created.status, "applied", JSON.stringify(created));
          assert.equal(created.record.id, checkIn.id);
          assert.equal(created.record.data.completed, true);
          const replay = await send(checkIn);
          assert.equal(replay.status, "applied", JSON.stringify(replay));
          assert.equal(
            (
              await sql`
              SELECT count(*)::int AS count
              FROM habit_check_ins
              WHERE habit_id=${habit.habit.id} AND check_in_date=${today}::date
            `
            )[0].count,
            1,
          );
          const update = {
            ...checkIn,
            requestId: randomUUID(),
            action: "update",
            baseVersion: created.record.version,
            base: created.record.data,
            changes: { completed: false },
          };
          const changed = await send(update);
          assert.equal(changed.status, "applied", JSON.stringify(changed));
          assert.equal(changed.record.data.completed, false);
          const stale = await send({
            ...update,
            requestId: randomUUID(),
            changes: { completed: true },
          });
          assert.equal(stale.status, "conflict", JSON.stringify(stale));
          assert.equal(stale.record.data.completed, false);
        } finally {
          process.env.DATABASE_URL = saved;
        }
      },
    );
  },
);
