import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  insertRecoveryRow,
  orderRecoveryRecords,
  readRecoveryGraph,
} from "../scripts/m20-selection-contract.mjs";
import { recoveryRegistry } from "../scripts/m20-selection.mjs";
import { withDisposableDatabase } from "./disposable-database.mjs";

test(
  "selected habit recovery exports and restores the full check-in history",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("habit_selected_recovery", async ({ sql }) => {
      const habitId = randomUUID();
      const now = new Date("2026-12-07T00:00:00.000Z").toISOString();
      await sql`
        INSERT INTO habits
          (id,owner_key,request_id,title,weekdays,state,archived_at,version,created_at,updated_at)
        VALUES
          (${habitId},'local',${randomUUID()},'Read','{MO,WE,FR}','archived',${now},2,${now},${now})
      `;
      for (const [date, completed] of [
        ["2026-11-30", true],
        ["2026-12-02", false],
      ])
        await sql`
          INSERT INTO habit_check_ins
            (id,owner_key,habit_id,check_in_date,completed,version,created_at,updated_at)
          VALUES
            (${randomUUID()},'local',${habitId},${date}::date,${completed},1,${now},${now})
        `;

      const selection = { version: 1, habitIds: [habitId] };
      const registry = await recoveryRegistry({ includeHabits: true });
      const records = await readRecoveryGraph(sql, registry, selection);
      assert.deepEqual(
        records.map(({ type }) => type).sort(),
        ["habit", "habit_check_ins", "habit_check_ins"].sort(),
      );

      const ordered = orderRecoveryRecords(records, registry);
      await sql`DELETE FROM habit_check_ins WHERE habit_id=${habitId}`;
      await sql`DELETE FROM habits WHERE id=${habitId}`;
      for (const row of ordered)
        await insertRecoveryRow(sql, registry.get(row.type), row.data);

      const [habit] = await sql`
        SELECT state,weekdays,archived_at FROM habits WHERE id=${habitId}
      `;
      assert.equal(habit.state, "archived");
      assert.deepEqual(habit.weekdays, ["MO", "WE", "FR"]);
      const checkIns = await sql`
        SELECT check_in_date::text AS date,completed FROM habit_check_ins
        WHERE habit_id=${habitId} ORDER BY check_in_date
      `;
      assert.deepEqual(
        checkIns.map(({ date, completed }) => ({ date, completed })),
        [
          { date: "2026-11-30", completed: true },
          { date: "2026-12-02", completed: false },
        ],
      );
    });
  },
);
