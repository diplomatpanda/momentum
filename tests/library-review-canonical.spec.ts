import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("sending an existing Note to Movement Review reuses its canonical ID", async ({
  baseURL,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
  const requestId = randomUUID();
  const created = await request.post("/api/library", {
    data: {
      requestId,
      text: `Canonical review ${requestId}`,
      tags: ["resource"],
    },
  });
  expect(created.status()).toBe(201);
  const { item } = await created.json();
  const first = await request.post(`/api/library/${item.id}/review`, {
    data: { requestId: randomUUID() },
  });
  expect(first.ok()).toBe(true);
  const firstReview = await first.json();
  const second = await request.post(`/api/library/${item.id}/review`, {
    data: { requestId: randomUUID() },
  });
  expect(second.ok()).toBe(true);
  expect((await second.json()).reviewId).toBe(firstReview.reviewId);
  const review = await request.get(
    `/api/movement/review/${firstReview.reviewId}`,
  );
  expect(review.ok()).toBe(true);
  expect((await review.json()).item.contentItemId).toBe(item.id);
  const detail = await request.get(`/api/library/${item.id}`);
  expect((await detail.json()).item.id).toBe(item.id);
});
