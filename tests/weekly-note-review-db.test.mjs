import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

async function importWeekly(url) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  const weekly = await jiti.import("../lib/db/weekly-shortlist.ts");
  return {
    module: weekly,
    restore() {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    },
  };
}

function note(id, title) {
  return {
    id,
    owner: "local",
    request: randomUUID(),
    title,
  };
}

async function insertNote(sql, item) {
  await sql`
    INSERT INTO content_items
      (id, owner_key, request_id, kind, title, body, status, captured_at, created_at, updated_at)
    VALUES
      (${item.id}, ${item.owner}, ${item.request}, 'Note', ${item.title}, ${item.title}, 'active', now(), now(), now())
  `;
}

test(
  "weekly review state is canonical, enrollment-scoped, and excludes ordinary notes",
  { skip: !enabled, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "weekly_note_review_state",
      async ({ sql, url }) => {
        const loaded = await importWeekly(url);
        try {
          const {
            getWeeklyShortlist,
            addWeeklyItem,
            recordWeeklyReviewOutcome,
          } = loaded.module;
          const pending = note(randomUUID(), "Pending review");
          const ordinary = note(randomUUID(), "Ordinary note");
          await insertNote(sql, pending);
          await insertNote(sql, ordinary);
          await sql`
          INSERT INTO note_features (id, owner_key, content_item_id, review_state, pending_token, review_due_on)
          VALUES (${randomUUID()}, 'local', ${pending.id}, 'pending', ${randomUUID()}, CURRENT_DATE)
        `;

          const initial = await getWeeklyShortlist("2026-11-22");
          assert.deepEqual(initial.suggestions, []);
          assert.deepEqual(
            initial.reviewSuggestions.map((item) => item.id),
            [pending.id],
          );
          assert.match(
            initial.reviewSuggestions[0].reason,
            /Due today|Overdue/,
          );

          const added = await addWeeklyItem({
            weekStart: "2026-11-22",
            expectedVersion: 0,
            item: { kind: "review", id: pending.id },
          });
          const selected = added.week.items[0];
          assert.equal(selected.kind, "review");
          assert.equal(selected.status, "pending");
          assert.equal(selected.history.at(-1).outcome, "requeue");

          await recordWeeklyReviewOutcome({
            reviewItemId: pending.id,
            weekStart: "2026-11-22",
            position: selected.weekPosition ?? 0,
            reviewEnrollmentId: selected.reviewEnrollmentId,
            outcome: "complete",
            requestId: randomUUID(),
          });
          const completed = await getWeeklyShortlist("2026-11-22");
          assert.equal(completed.week.items[0].status, "completed");
          assert.equal(
            completed.week.items[0].history.some(
              (entry) => entry.outcome === "complete",
            ),
            true,
          );
          assert.equal(
            (
              await sql`SELECT review_state, pending_token FROM note_features WHERE content_item_id=${pending.id}`
            )[0].review_state,
            "completed",
          );

          const requeued = await addWeeklyItem({
            weekStart: "2026-11-29",
            expectedVersion: 0,
            item: { kind: "review", id: pending.id },
          });
          assert.equal(requeued.week.items[0].status, "pending");
          const oldWeek = await getWeeklyShortlist("2026-11-22");
          assert.equal(oldWeek.week.items[0].status, "completed");
          assert.equal(
            (
              await sql`SELECT review_state FROM note_features WHERE content_item_id=${pending.id}`
            )[0].review_state,
            "pending",
          );

          await assert.rejects(
            loaded.module.saveWeeklyShortlist({
              weekStart: "2026-11-29",
              expectedVersion: requeued.week.version,
              questIds: [],
            }),
            /legacy task-only/i,
          );
          await loaded.module.saveWeeklyShortlist({
            weekStart: "2026-11-29",
            expectedVersion: requeued.week.version,
            items: [],
          });
          assert.equal(
            (
              await sql`SELECT review_state FROM note_features WHERE content_item_id=${pending.id}`
            )[0].review_state,
            "pending",
            "removing a weekly membership must not clear its canonical queue",
          );
        } finally {
          loaded.restore();
        }
      },
    );
  },
);

test(
  "atomic add deduplicates writes and saves quests and reviews beyond 25",
  { skip: !enabled, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "weekly_note_review_add",
      async ({ sql, url }) => {
        const loaded = await importWeekly(url);
        try {
          const { addWeeklyItem, getWeeklyShortlist, saveWeeklyShortlist } =
            loaded.module;
          const taskId = randomUUID();
          await sql`
          INSERT INTO quests (id, owner_key, request_id, title, notes, status, created_at, updated_at)
          VALUES (${taskId}, 'local', ${randomUUID()}, 'Concurrent task', '', 'ready', now(), now())
        `;
          const outcomes = await Promise.allSettled([
            addWeeklyItem({
              weekStart: "2026-12-06",
              expectedVersion: 0,
              item: { kind: "task", id: taskId },
            }),
            addWeeklyItem({
              weekStart: "2026-12-06",
              expectedVersion: 0,
              item: { kind: "task", id: taskId },
            }),
          ]);
          assert.equal(
            outcomes.filter((item) => item.status === "fulfilled").length,
            2,
          );
          assert.equal(
            (await getWeeklyShortlist("2026-12-06")).week.items.length,
            1,
          );

          const ids = Array.from({ length: 25 }, () => randomUUID());
          for (const id of ids)
            await sql`
            INSERT INTO quests (id, owner_key, request_id, title, notes, status, created_at, updated_at)
            VALUES (${id}, 'local', ${randomUUID()}, ${id}, '', 'ready', now(), now())
          `;
          const saved = await saveWeeklyShortlist({
            weekStart: "2026-12-13",
            expectedVersion: 0,
            items: ids.map((id) => ({ kind: "task", id })),
          });
          assert.equal(saved.week.items.length, 25);
          const added = await addWeeklyItem({
            weekStart: "2026-12-13",
            expectedVersion: saved.week.version,
            item: { kind: "task", id: taskId },
          });
          assert.equal(added.week.items.length, 26);
          assert.equal(added.week.items.at(-1).id, taskId);

          const groups = await sql`
            INSERT INTO quest_groups (id, owner_key, request_id, title, created_at, updated_at)
            SELECT gen_random_uuid(), 'local', gen_random_uuid(), 'Weekly group ' || n, now(), now()
            FROM generate_series(1, 26) AS n
            RETURNING id
          `;
          const questRefs = groups.map(({ id }) => ({ kind: "quest", id }));
          const items = [
            ...added.week.items.map(({ kind, id }) => ({ kind, id })),
            ...questRefs.slice(0, 25),
          ];
          const mixed = await saveWeeklyShortlist({
            weekStart: "2026-12-13",
            expectedVersion: added.week.version,
            items,
          });
          assert.equal(mixed.week.items.length, 51);
          const extraQuest = await addWeeklyItem({
            weekStart: "2026-12-13",
            expectedVersion: mixed.week.version,
            item: questRefs.at(-1),
          });
          assert.equal(extraQuest.week.items.length, 52);
          const firstReview = note(randomUUID(), "Review after 26 quests");
          const secondReview = note(randomUUID(), "Review from the editor");
          await insertNote(sql, firstReview);
          await insertNote(sql, secondReview);
          const withReview = await addWeeklyItem({
            weekStart: "2026-12-13",
            expectedVersion: extraQuest.week.version,
            item: { kind: "review", id: firstReview.id },
          });
          const enrollment = withReview.week.items.at(-1);
          assert.equal(enrollment.id, firstReview.id);
          assert.ok(enrollment.reviewEnrollmentId);

          const reorderedItems = [
            { kind: "review", id: secondReview.id },
            ...withReview.week.items.map(({ kind, id }) => ({ kind, id })),
          ];
          const reordered = await saveWeeklyShortlist({
            weekStart: "2026-12-13",
            expectedVersion: withReview.week.version,
            items: reorderedItems,
          });
          assert.deepEqual(
            reordered.week.items.map(({ kind, id }) => ({ kind, id })),
            reorderedItems,
          );
          assert.equal(
            reordered.week.items.at(-1).reviewEnrollmentId,
            enrollment.reviewEnrollmentId,
          );
        } finally {
          loaded.restore();
        }
      },
    );
  },
);
