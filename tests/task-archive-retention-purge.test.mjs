import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createDisposableDatabase } from "./disposable-database.mjs";

const cutoff = new Date("2026-12-01T00:00:00.000Z");

async function insertTask(sql, archivedAt, options = {}) {
  const id = randomUUID();
  const timestamp = archivedAt ?? new Date("2026-10-01T00:00:00Z");
  await sql`
    INSERT INTO quests
      (id, request_id, title, status, created_at, updated_at, archived_at,
       source_item_id, parent_quest_id)
    VALUES
      (${id}, ${randomUUID()}, ${`retention-${id}`}, 'ready',
       ${timestamp}, ${timestamp}, ${archivedAt},
       ${options.sourceItemId ?? null}, ${options.parentQuestId ?? null})`;
  return id;
}

async function insertLibraryItem(sql) {
  const id = randomUUID();
  await sql`
    INSERT INTO content_items
      (id, request_id, kind, title, body, status, captured_at, created_at, updated_at)
    VALUES
      (${id}, ${randomUUID()}, 'Note', ${`source-${id}`}, 'retention test',
       'active', now(), now(), now())`;
  return id;
}

test(
  "task archive retention purges old unlinked tasks and protects linked tasks",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_task_purge");
    try {
      const oldId = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      const boundaryId = await insertTask(
        database.sql,
        new Date("2026-11-01T00:00:00Z"),
      );
      const youngId = await insertTask(
        database.sql,
        new Date("2026-11-15T00:00:00Z"),
      );
      const activeId = await insertTask(database.sql, null);
      const sourceId = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await database.sql`
        UPDATE quests SET source_item_id=${await insertLibraryItem(database.sql)}
        WHERE id=${sourceId}`;
      const weeklyId = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await database.sql`
        INSERT INTO weekly_weeks (owner_key, week_start, version)
        VALUES ('local', '2026-10-04', 1)`;
      await database.sql`
        INSERT INTO weekly_quest_memberships (owner_key, week_start, quest_id, position)
        VALUES ('local', '2026-10-04', ${weeklyId}, 0)`;
      const parentId = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await insertTask(database.sql, null, { parentQuestId: parentId });
      const linkedId = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await database.sql`
        INSERT INTO quest_library_items (quest_id, item_id)
        VALUES (${linkedId}, ${await insertLibraryItem(database.sql)})`;
      const cascadedId = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await database.sql`
        INSERT INTO quest_events
          (id, owner_key, quest_id, sequence, event_type, payload, created_at)
        VALUES
          (${randomUUID()}, 'local', ${cascadedId}, 1, 'quest_created',
           '{}'::jsonb, now())`;

      const { purgeArchivedTasksInTransaction } =
        await import("../worker-dist/lib/task-archive-retention-purge.js");
      const preview = await database.sql.begin((tx) =>
        purgeArchivedTasksInTransaction(tx, { now: cutoff, dryRun: true }),
      );
      assert.equal(preview.selected, 6);
      assert.equal(preview.eligible, 2);
      assert.equal(preview.protected, 4);
      assert.equal(preview.purged, 0);
      assert.equal(
        (
          await database.sql`
            SELECT id FROM quests WHERE id IN (${oldId}, ${cascadedId})`
        ).length,
        2,
      );

      const result = await database.sql.begin((tx) =>
        purgeArchivedTasksInTransaction(tx, { now: cutoff }),
      );
      assert.equal(result.selected, 2);
      assert.equal(result.eligible, 2);
      assert.equal(result.purged, 2);
      assert.equal(result.protected, 0);
      for (const id of [oldId, cascadedId]) {
        assert.equal(
          (await database.sql`SELECT id FROM quests WHERE id = ${id}`).length,
          0,
        );
      }
      assert.equal(
        (
          await database.sql`
            SELECT id FROM quest_events WHERE quest_id=${cascadedId}`
        ).length,
        0,
      );
      for (const id of [
        boundaryId,
        youngId,
        activeId,
        sourceId,
        weeklyId,
        parentId,
        linkedId,
      ]) {
        assert.equal(
          (await database.sql`SELECT id FROM quests WHERE id = ${id}`).length,
          1,
          `task ${id} should remain`,
        );
      }
      assert.equal(
        (
          await database.sql`
            SELECT operation FROM offline_sync_changes
            WHERE entity_id = ${oldId} AND kind = 'quest'
            ORDER BY sequence DESC LIMIT 1`
        )[0]?.operation,
        "delete",
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "task archive retention skips protected oldest rows and advances across batches",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_task_starvation");
    try {
      const protectedId = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await insertTask(database.sql, null, { parentQuestId: protectedId });
      const eligibleId = await insertTask(
        database.sql,
        new Date("2026-10-02T00:00:00Z"),
      );
      const { purgeArchivedTasksInTransaction } =
        await import("../worker-dist/lib/task-archive-retention-purge.js");
      const first = await database.sql.begin((tx) =>
        purgeArchivedTasksInTransaction(tx, { now: cutoff, batchSize: 1 }),
      );
      assert.equal(first.purged, 1);
      assert.equal(
        (await database.sql`SELECT id FROM quests WHERE id = ${eligibleId}`)
          .length,
        0,
      );
      assert.equal(
        (await database.sql`SELECT id FROM quests WHERE id = ${protectedId}`)
          .length,
        1,
      );
      const second = await database.sql.begin((tx) =>
        purgeArchivedTasksInTransaction(tx, { now: cutoff, batchSize: 1 }),
      );
      assert.equal(second.selected, 0);
      assert.equal(second.purged, 0);
    } finally {
      await database.close();
    }
  },
);

test(
  "task archive retention serializes concurrent runs",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_task_concurrency",
    );
    try {
      await insertTask(database.sql, new Date("2026-10-01T00:00:00Z"));
      const { purgeArchivedTasksInTransaction } =
        await import("../worker-dist/lib/task-archive-retention-purge.js");
      const results = await Promise.all([
        database.sql.begin((tx) =>
          purgeArchivedTasksInTransaction(tx, { now: cutoff }),
        ),
        database.sql.begin((tx) =>
          purgeArchivedTasksInTransaction(tx, { now: cutoff }),
        ),
      ]);
      assert.equal(results[0].purged + results[1].purged, 1);
    } finally {
      await database.close();
    }
  },
);

test(
  "task archive retention dry run is repeatable and leaves rows intact",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_task_dry_run");
    try {
      const id = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      const { purgeArchivedTasksInTransaction } =
        await import("../worker-dist/lib/task-archive-retention-purge.js");
      const result = await database.sql.begin((tx) =>
        purgeArchivedTasksInTransaction(tx, { now: cutoff, dryRun: true }),
      );
      assert.equal(result.selected, 1);
      assert.equal(result.eligible, 1);
      assert.equal(result.protected, 0);
      assert.equal(result.purged, 0);
      assert.equal(
        (await database.sql`SELECT id FROM quests WHERE id = ${id}`).length,
        1,
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "task archive retention skips a task while a restore holds its row lock",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_task_restore");
    try {
      const id = await insertTask(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      const { purgeArchivedTasksInTransaction } =
        await import("../worker-dist/lib/task-archive-retention-purge.js");
      await database.sql.begin(async (restore) => {
        await restore`
          UPDATE quests SET archived_at=NULL, version=version+1
          WHERE id=${id}`;
        const concurrent = await database.sql.begin((tx) =>
          purgeArchivedTasksInTransaction(tx, { now: cutoff }),
        );
        assert.equal(concurrent.purged, 0);
      });
      const final = await database.sql.begin((tx) =>
        purgeArchivedTasksInTransaction(tx, { now: cutoff }),
      );
      assert.equal(final.purged, 0);
      const [restored] =
        await database.sql`SELECT archived_at FROM quests WHERE id=${id}`;
      assert.equal(restored?.archived_at, null);
    } finally {
      await database.close();
    }
  },
);
