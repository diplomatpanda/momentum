import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { createDisposableDatabase } from "./disposable-database.mjs";

const weekStart = "2026-11-29";
const previousWeekStart = "2026-11-22";

test(
  "a weekly task capture is atomic and replay never re-adds a removed membership",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const database = await createDisposableDatabase("momentum_capture_week");
    const { sql, url } = database;
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = url;
    try {
      const jiti = createJiti(fileURLToPath(import.meta.url), {
        interopDefault: true,
        moduleCache: false,
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      });
      const { createTask } = await jiti.import("../lib/db/tasks.ts");
      const { currentWorkspaceWeek } = await jiti.import(
        "../lib/weekly-shortlist.ts",
      );
      const current = currentWorkspaceWeek();
      const request = {
        requestId: randomUUID(),
        title: "Capture for this week",
        addToThisWeek: true,
      };
      const results = await Promise.all([
        createTask(request),
        createTask(request),
      ]);
      assert.equal(results.filter(({ created }) => created).length, 1);
      const [first, replay] = results;
      assert.equal(first.task.id, replay.task.id);
      const positions = await sql`
        SELECT position FROM weekly_quest_memberships WHERE week_start=${current} AND quest_id=${first.task.id}
      `;
      assert.deepEqual(
        Array.from(positions, ({ position }) => position),
        [0],
      );
      await sql`DELETE FROM weekly_quest_memberships WHERE week_start=${current} AND quest_id=${first.task.id}`;
      assert.equal((await createTask(request)).created, false);
      assert.equal(
        (
          await sql`SELECT 1 FROM weekly_quest_memberships WHERE quest_id=${first.task.id}`
        ).length,
        0,
      );
      await assert.rejects(
        createTask({ ...request, addToThisWeek: false }),
        /different task details/,
      );

      await sql`WITH seeded AS (
        INSERT INTO quests(id, request_id, title, status, created_at, updated_at)
        SELECT gen_random_uuid(), gen_random_uuid(), 'Capacity fixture ' || n, 'ready', now(), now()
        FROM generate_series(1, 25) AS n
        RETURNING id
      )
      INSERT INTO weekly_quest_memberships(week_start, quest_id, position)
      SELECT ${current}, id, row_number() OVER (ORDER BY id) - 1 FROM seeded`;
      const overflow = {
        requestId: randomUUID(),
        title: "Weekly overflow fixture",
        addToThisWeek: true,
      };
      const added = await createTask(overflow);
      assert.equal(added.created, true);
      assert.equal((await createTask(overflow)).created, false);
      const membership = await sql`
        SELECT position FROM weekly_quest_memberships
        WHERE week_start=${current} AND quest_id=${added.task.id}
      `;
      assert.deepEqual(
        Array.from(membership, ({ position }) => position),
        [25],
      );
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      await database.close();
    }
  },
);

test("the workspace week starts Sunday at New York midnight across DST changes", async () => {
  const jiti = createJiti(fileURLToPath(import.meta.url));
  const { currentWorkspaceWeek } = await jiti.import(
    "../lib/weekly-shortlist.ts",
  );
  for (const [instant, expected] of [
    ["2027-03-14T04:59:59Z", "2027-03-07"],
    ["2027-03-14T05:00:00Z", "2027-03-14"],
    ["2027-03-21T03:59:59Z", "2027-03-14"],
    ["2027-03-21T04:00:00Z", "2027-03-21"],
    ["2027-11-07T03:59:59Z", "2027-10-31"],
    ["2027-11-07T04:00:00Z", "2027-11-07"],
    ["2027-11-14T04:59:59Z", "2027-11-07"],
    ["2027-11-14T05:00:00Z", "2027-11-14"],
  ]) {
    assert.equal(currentWorkspaceWeek(new Date(instant)), expected);
  }
});

test("pre-Sunday offline week keys map to the corresponding Sunday", async () => {
  const jiti = createJiti(fileURLToPath(import.meta.url));
  const { rebaseLegacyWeeklyKey } = await jiti.import(
    "../lib/weekly-shortlist.ts",
  );
  assert.equal(rebaseLegacyWeeklyKey("2026-11-30"), "2026-11-29");
  assert.equal(rebaseLegacyWeeklyKey("2026-11-29"), "2026-11-29");
  assert.equal(rebaseLegacyWeeklyKey("not-a-date"), "not-a-date");
});

test(
  "weekly rollover carries only actionable work once and preserves order",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000, concurrency: false },
  async () => {
    const database = await createDisposableDatabase("momentum_weekly_rollover");
    process.env.DATABASE_URL = database.url;
    try {
      const rollover = await new createJiti(fileURLToPath(import.meta.url), {
        interopDefault: true,
        moduleCache: false,
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      }).import("../lib/db/weekly-rollover.ts");
      const ids = Object.fromEntries(
        ["ready", "done", "archived", "project", "group"].map((key) => [
          key,
          randomUUID(),
        ]),
      );
      await database.sql`
        INSERT INTO projects (id, request_id, owner_key, name, state, created_at, updated_at)
        VALUES (${ids.project}, ${randomUUID()}, 'local', 'Rollover project', 'active', now(), now())
      `;
      await database.sql`
        INSERT INTO quest_groups (id, request_id, owner_key, project_id, title, notes, created_at, updated_at)
        VALUES (${ids.group}, ${randomUUID()}, 'local', ${ids.project}, 'Rollover group', '', now(), now())
      `;
      for (const [key, status, archivedAt] of [
        ["ready", "ready", null],
        ["done", "done", null],
        ["archived", "ready", new Date()],
      ]) {
        await database.sql`
          INSERT INTO quests (id, request_id, owner_key, project_id, quest_group_id, title, status, archived_at, created_at, updated_at)
          VALUES (${ids[key]}, ${randomUUID()}, 'local', ${ids.project}, ${key === "ready" ? null : ids.group}, ${key}, ${status}, ${archivedAt}, now(), now())
        `;
      }
      const reviewId = randomUUID();
      const reviewEnrollment = randomUUID();
      await database.sql`
        INSERT INTO content_items
          (id, request_id, owner_key, kind, title, body, captured_at, created_at, updated_at)
        VALUES
          (${reviewId}, ${randomUUID()}, 'local', 'Note', 'Deferred review', 'Review body', now(), now(), now())
      `;
      await database.sql`
        INSERT INTO note_features
          (id, owner_key, content_item_id, review_state, pending_token)
        VALUES (${randomUUID()}, 'local', ${reviewId}, 'deferred', ${reviewEnrollment})
      `;
      await database.sql`INSERT INTO weekly_weeks (week_start, version) VALUES (${previousWeekStart}, 1)`;
      await database.sql`
        INSERT INTO weekly_quest_memberships (week_start, quest_id, position)
        VALUES (${previousWeekStart}, ${ids.ready}, 0), (${previousWeekStart}, ${ids.done}, 1), (${previousWeekStart}, ${ids.archived}, 2)
      `;
      await database.sql`
        INSERT INTO weekly_quest_memberships
          (week_start, review_item_id, review_enrollment_id, position)
        VALUES (${previousWeekStart}, ${reviewId}, ${reviewEnrollment}, 3)
      `;
      await database.sql`INSERT INTO weekly_weeks (week_start, version) VALUES (${weekStart}, 7)`;
      const first = await database.sql.begin((tx) =>
        rollover.rolloverInTransaction(tx, weekStart),
      );
      assert.equal(first.processed, true);
      assert.equal(first.carriedCount, 2);
      const second = await database.sql.begin((tx) =>
        rollover.rolloverInTransaction(tx, weekStart),
      );
      assert.equal(second.processed, false);
      assert.equal(second.carriedCount, 0);
      const rows = await database.sql`
        SELECT quest_id FROM weekly_quest_memberships
        WHERE week_start=${weekStart} ORDER BY position
      `;
      assert.deepEqual(
        rows.map((row) => String(row.quest_id)),
        [ids.ready, "null"],
      );
      const reviewRows = await database.sql`
        SELECT review_enrollment_id FROM weekly_quest_memberships
        WHERE week_start=${weekStart} AND review_item_id=${reviewId}
      `;
      assert.equal(
        String(reviewRows[0].review_enrollment_id),
        reviewEnrollment,
      );
      const receipt = await database.sql`
        SELECT previous_week_start, carried_count, processed_cutoff
        FROM weekly_rollover_receipts WHERE week_start=${weekStart}
      `;
      assert.equal(
        receipt[0].previous_week_start instanceof Date
          ? receipt[0].previous_week_start.toISOString().slice(0, 10)
          : String(receipt[0].previous_week_start),
        previousWeekStart,
      );
      assert.equal(Number(receipt[0].carried_count), 2);
      assert.ok(receipt[0].processed_cutoff);
      const destination = await database.sql`
        SELECT version FROM weekly_weeks WHERE week_start=${weekStart}
      `;
      assert.equal(Number(destination[0].version), 8);
      const jiti = createJiti(fileURLToPath(import.meta.url), {
        moduleCache: false,
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      });
      const { getWeeklyShortlist, recordWeeklyReviewOutcome } =
        await jiti.import("../lib/db/weekly-shortlist.ts");
      assert.equal(
        (await getWeeklyShortlist(weekStart)).week.reviews[0].status,
        "deferred",
      );
      await assert.rejects(
        recordWeeklyReviewOutcome({
          reviewItemId: reviewId,
          weekStart: previousWeekStart,
          position: 3,
          reviewEnrollmentId: reviewEnrollment,
          outcome: "complete",
          requestId: randomUUID(),
        }),
        /no longer current/,
      );
      await recordWeeklyReviewOutcome({
        reviewItemId: reviewId,
        weekStart,
        position: 1,
        reviewEnrollmentId: reviewEnrollment,
        outcome: "complete",
        requestId: randomUUID(),
      });
      const outcomes =
        await database.sql`SELECT week_start::text AS week_start FROM note_review_outcomes WHERE review_item_id=${reviewId}`;
      assert.deepEqual(
        outcomes.map((row) => row.week_start),
        [weekStart],
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "weekly rollover carries 30 tasks once and accepts further edits",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000, concurrency: false },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_weekly_rollover_over",
    );
    process.env.DATABASE_URL = database.url;
    try {
      const rollover = await new createJiti(fileURLToPath(import.meta.url), {
        interopDefault: true,
        moduleCache: false,
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      }).import("../lib/db/weekly-rollover.ts");
      const ids = Array.from({ length: 30 }, () => randomUUID());
      for (const id of ids)
        await database.sql`
          INSERT INTO quests (id, request_id, owner_key, title, status, created_at, updated_at)
          VALUES (${id}, ${randomUUID()}, 'local', ${id}, 'ready', now(), now())
        `;
      await database.sql`INSERT INTO weekly_weeks (week_start, version) VALUES ('2026-11-22', 1)`;
      for (let index = 0; index < ids.length; index++)
        await database.sql`
          INSERT INTO weekly_quest_memberships (week_start, quest_id, position)
          VALUES ('2026-11-22', ${ids[index]}, ${index})
        `;
      const results = await Promise.all([
        database.sql.begin((tx) =>
          rollover.rolloverInTransaction(tx, "2026-11-29"),
        ),
        database.sql.begin((tx) =>
          rollover.rolloverInTransaction(tx, "2026-11-29"),
        ),
      ]);
      assert.equal(results.filter((result) => result.processed).length, 1);
      assert.equal(
        results
          .map((result) => result.carriedCount)
          .sort((a, b) => a - b)
          .join(","),
        "0,30",
      );
      await database.sql`
        DELETE FROM weekly_quest_memberships
        WHERE week_start='2026-11-29' AND quest_id=${ids[0]}
      `;
      const afterRemoval = await database.sql.begin((tx) =>
        rollover.rolloverInTransaction(tx, "2026-11-29"),
      );
      assert.equal(afterRemoval.processed, false);
      assert.equal(afterRemoval.carriedCount, 0);
      const rows = await database.sql`
        SELECT count(*)::int AS count
        FROM weekly_quest_memberships WHERE week_start='2026-11-29'
      `;
      assert.equal(Number(rows[0].count), 29);
      const jiti = createJiti(fileURLToPath(import.meta.url), {
        moduleCache: false,
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      });
      const { getWeeklyShortlist, saveWeeklyShortlist } = await jiti.import(
        "../lib/db/weekly-shortlist.ts",
      );
      const saved = (await getWeeklyShortlist(weekStart)).week;
      const refs = saved.items
        .slice(0, 27)
        .reverse()
        .map(({ id, kind }) => ({ id, kind }));
      const reordered = await saveWeeklyShortlist({
        weekStart,
        expectedVersion: saved.version,
        items: refs,
      });
      assert.equal(reordered.conflict, false);
      assert.deepEqual(
        reordered.week.items.map(({ id }) => id),
        refs.map(({ id }) => id),
      );
      const extended = await saveWeeklyShortlist({
        weekStart,
        expectedVersion: reordered.week.version,
        items: [...refs, { id: ids[0], kind: "task" }],
      });
      assert.equal(extended.conflict, false);
      assert.deepEqual(
        extended.week.items.map(({ id }) => id),
        [...refs.map(({ id }) => id), ids[0]],
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "weekly rollover catches up skipped weeks in chronological order",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000, concurrency: false },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_weekly_rollover_catch",
    );
    process.env.DATABASE_URL = database.url;
    try {
      const rollover = await new createJiti(fileURLToPath(import.meta.url), {
        interopDefault: true,
        moduleCache: false,
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      }).import("../lib/db/weekly-rollover.ts");
      const firstTask = randomUUID();
      const secondTask = randomUUID();
      for (const id of [firstTask, secondTask])
        await database.sql`
          INSERT INTO quests (id, request_id, owner_key, title, status, created_at, updated_at)
          VALUES (${id}, ${randomUUID()}, 'local', ${id}, 'ready', now(), now())
        `;
      await database.sql`INSERT INTO weekly_weeks (week_start, version) VALUES ('2026-11-15', 1)`;
      await database.sql`
        INSERT INTO weekly_quest_memberships (week_start, quest_id, position)
        VALUES ('2026-11-15', ${firstTask}, 0)
      `;
      const first = await database.sql.begin((tx) =>
        rollover.rolloverInTransaction(tx, "2026-11-22"),
      );
      assert.deepEqual(first.processedWeeks, ["2026-11-22"]);
      await database.sql`
        INSERT INTO weekly_quest_memberships (week_start, quest_id, position)
        VALUES ('2026-11-22', ${secondTask}, 1)
      `;
      const catchup = await database.sql.begin((tx) =>
        rollover.rolloverInTransaction(tx, "2026-11-29"),
      );
      assert.deepEqual(catchup.processedWeeks, ["2026-11-29"]);
      const rows = await database.sql`
        SELECT quest_id FROM weekly_quest_memberships
        WHERE week_start='2026-11-29' ORDER BY position
      `;
      assert.deepEqual(
        rows.map((row) => String(row.quest_id)),
        [firstTask, secondTask],
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "weekly rollover records an empty receipt without materializing an empty week",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000, concurrency: false },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_weekly_rollover_empty",
    );
    process.env.DATABASE_URL = database.url;
    try {
      const rollover = await new createJiti(fileURLToPath(import.meta.url), {
        interopDefault: true,
        moduleCache: false,
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      }).import("../lib/db/weekly-rollover.ts");
      const result = await database.sql.begin((tx) =>
        rollover.rolloverInTransaction(tx, "2026-11-29"),
      );
      assert.equal(result.processed, true);
      assert.equal(result.carriedCount, 0);
      const rows = await database.sql`
        SELECT
          (SELECT count(*)::int FROM weekly_weeks WHERE week_start='2026-11-29') AS weeks,
          (SELECT count(*)::int FROM weekly_rollover_receipts WHERE week_start='2026-11-29') AS receipts
      `;
      assert.equal(Number(rows[0].weeks), 0);
      assert.equal(Number(rows[0].receipts), 1);
    } finally {
      await database.close();
    }
  },
);
