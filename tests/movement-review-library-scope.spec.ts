import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("embedded Library Review stays pending and excludes Scratch captures", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.MOMENTUM_REVIEW_SOURCE_FIXTURE,
    "Use the disposable integration workspace.",
  );
  test.skip(testInfo.project.name !== "desktop", "Exercise storage once.");

  const normalCapture = await request.post("/api/library", {
    data: { requestId: randomUUID(), text: `Library Review ${randomUUID()}` },
  });
  const scratchCapture = await request.post("/api/library", {
    data: {
      requestId: randomUUID(),
      text: `Scratch Review ${randomUUID()}`,
      kind: "Scratch",
    },
  });
  expect(normalCapture.ok()).toBe(true);
  expect(scratchCapture.ok()).toBe(true);
  const normal = (await normalCapture.json()).item;
  const scratch = (await scratchCapture.json()).item;

  const normalReviewResponse = await request.post(
    `/api/library/${normal.id}/review`,
    { data: { requestId: randomUUID() } },
  );
  const scratchReviewResponse = await request.post(
    `/api/library/${scratch.id}/review`,
    { data: { requestId: randomUUID() } },
  );
  expect(normalReviewResponse.ok()).toBe(true);
  expect(scratchReviewResponse.ok()).toBe(true);
  const normalReview = await normalReviewResponse.json();
  const scratchReview = await scratchReviewResponse.json();

  const pending = await request.get(
    "/api/movement/review?scope=library&state=deferred",
  );
  expect(pending.ok()).toBe(true);
  const pendingBody = await pending.json();
  expect(
    pendingBody.items.every(
      (item: { state: string }) => item.state === "pending",
    ),
  ).toBe(true);
  expect(pendingBody.items).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: scratchReview.reviewId }),
    ]),
  );

  const normalDetail = await request.get(
    `/api/movement/review/${normalReview.reviewId}`,
  );
  const normalItem = (await normalDetail.json()).item;
  const kept = await request.post(
    `/api/movement/review/${normalReview.reviewId}/actions`,
    {
      data: {
        requestId: randomUUID(),
        itemVersion: normalItem.version,
        action: "keep",
      },
    },
  );
  expect(kept.ok()).toBe(true);

  const staleSelected = await request.get(
    `/api/movement/review?scope=library&item=${normalReview.reviewId}`,
  );
  expect(staleSelected.ok()).toBe(true);
  expect((await staleSelected.json()).items).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: normalReview.reviewId }),
    ]),
  );
});
