import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const { readLiveMovementInput } = await createJiti(
  fileURLToPath(import.meta.url),
  {
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  },
).import("../lib/movement-live-input.ts");

const base = (reviewItemId) => ({
  destination: "opencode",
  requestId: randomUUID(),
  question: "What is the useful next step?",
  sources: [],
  target: null,
  previousRunId: null,
  revisionNote: null,
  ...(reviewItemId ? { reviewItemId } : {}),
});

test("generic Movement input rejects review-only bindings", () => {
  assert.throws(
    () => readLiveMovementInput("guide", base(randomUUID())),
    /unsupported fields/i,
  );
});

test("review Movement input accepts a typed item binding", () => {
  const reviewItemId = randomUUID();
  const input = readLiveMovementInput("guide", base(reviewItemId), {
    allowReviewItem: true,
  });
  assert.equal(input.reviewItemId, reviewItemId);
  assert.deepEqual(input.sources, []);
});

test("review Movement input accepts only a checksum for an optional reader preview", () => {
  const input = readLiveMovementInput(
    "guide",
    {
      ...base(randomUUID()),
      reviewReaderPreview: { contentSha256: "a".repeat(64) },
    },
    { allowReviewItem: true },
  );
  assert.deepEqual(input.reviewReaderPreview, {
    contentSha256: "a".repeat(64),
  });
  assert.throws(
    () =>
      readLiveMovementInput(
        "guide",
        {
          ...base(randomUUID()),
          reviewReaderPreview: { contentSha256: "not-a-checksum" },
        },
        { allowReviewItem: true },
      ),
    /reader preview is invalid/i,
  );
});
