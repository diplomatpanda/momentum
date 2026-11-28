import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test.describe("weekly and Movement Review bridge", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL) ||
        !process.env.TEST_DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Use a disposable local database.",
    );
  });

  test("enrolls the same Note, completes both projections, and links to Movement", async ({
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
    const id = crypto.randomUUID();
    try {
      const created = await request.post("/api/library", {
        data: {
          requestId: crypto.randomUUID(),
          text: `Weekly bridge ${id}`,
        },
      });
      expect(created.status()).toBe(201);
      const noteId = (await created.json()).item.id as string;
      const weekDate = new Date();
      weekDate.setUTCDate(
        weekDate.getUTCDate() + 7 * (100 + Math.floor(Math.random() * 10000)),
      );
      weekDate.setUTCDate(
        weekDate.getUTCDate() - ((weekDate.getUTCDay() + 6) % 7),
      );
      const week = weekDate.toISOString().slice(0, 10);
      const added = await request.post(`/api/weekly-shortlist?date=${week}`, {
        data: {
          action: "add",
          expectedVersion: 0,
          item: { kind: "review", id: noteId },
        },
      });
      expect(added.ok()).toBe(true);
      const movement = await request.get(
        `/api/movement/review?item=${encodeURIComponent(noteId)}`,
      );
      expect(movement.ok()).toBe(true);
      const movementItems = (await movement.json()).items;
      const movementItem = movementItems.find(
        (item: { id: string; contentItemId: string }) =>
          item.id === noteId || item.contentItemId === noteId,
      );
      expect(movementItem).toBeTruthy();
      expect(movementItem.contentItemId).toBe(noteId);
      expect(movementItem.state).toBe("pending");

      const body = await (
        await request.get(`/api/weekly-shortlist?date=${week}`)
      ).json();
      const weeklyItem = body.week.items.find(
        (item: { kind: string; id: string }) =>
          item.kind === "review" && item.id === noteId,
      );
      expect(weeklyItem.reviewEnrollmentId).toBeTruthy();
      const outcome = await request.post(`/api/weekly-shortlist?date=${week}`, {
        data: {
          action: "outcome",
          reviewItemId: noteId,
          weekStart: week,
          position: weeklyItem.weekPosition,
          reviewEnrollmentId: weeklyItem.reviewEnrollmentId,
          outcome: "complete",
          requestId: crypto.randomUUID(),
        },
      });
      expect(outcome.ok()).toBe(true);
      const synced = await sql`
        SELECT r.state, m.decision, nf.review_state
        FROM movement_review_items r
        JOIN review_collection_members m ON m.item_id=r.content_item_id
        JOIN note_features nf ON nf.content_item_id=${noteId}
        WHERE r.content_item_id=${noteId}
      `;
      expect(synced[0]).toMatchObject({
        state: "kept",
        decision: "accepted",
        review_state: "completed",
      });
    } finally {
      await sql.end();
    }
  });
});
