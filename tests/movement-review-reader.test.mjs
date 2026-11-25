import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const { approvedReviewReaderUrl } = await createJiti(
  fileURLToPath(import.meta.url),
  {
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  },
).import("../lib/db/movement-review-reader.ts");

test("Review reader embeds only a successful same-source HTTPS preview", () => {
  assert.equal(
    approvedReviewReaderUrl("https://example.com/article", {
      status: "ready",
      sourceUrl: "https://example.com/article",
      finalUrl: "https://example.com/article",
    }),
    "https://example.com/article",
  );
  assert.equal(approvedReviewReaderUrl("http://example.com/a", null), null);
  assert.equal(
    approvedReviewReaderUrl("https://user:pass@example.com/a", null),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl("https://example.com/a", {
      status: "ready",
      sourceUrl: "https://example.com/a",
      finalUrl: "http://example.com/a",
    }),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl("https://example.com/a?access_token=secret", {
      status: "ready",
      sourceUrl: "https://example.com/a?access_token=secret",
      finalUrl: "https://example.com/a?access_token=secret",
    }),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl("https://example.com/token/abc", {
      status: "ready",
      sourceUrl: "https://example.com/token/abc",
      finalUrl: "https://example.com/token/abc",
    }),
    null,
  );
});

test("Review reader fails closed for private and non-web URLs", () => {
  const preview = (sourceUrl, finalUrl) => ({
    status: "ready",
    sourceUrl,
    finalUrl,
  });
  assert.equal(
    approvedReviewReaderUrl(
      "http://127.0.0.1:3000/admin",
      preview("http://127.0.0.1:3000/admin", "https://example.com"),
    ),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl(
      "https://192.168.1.2/private",
      preview("https://192.168.1.2/private", "https://192.168.1.2/private"),
    ),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl(
      "https://momentum.local/item",
      preview("https://momentum.local/item", "https://momentum.local/item"),
    ),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl(
      "javascript:alert(1)",
      preview("javascript:alert(1)", "https://example.com"),
    ),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl(
      "https://example.com/a",
      preview("https://other.example/a", "https://other.example/a"),
    ),
    null,
  );
  assert.equal(
    approvedReviewReaderUrl(
      "https://example.com/a",
      preview("https://example.com/a", "https://example.com:8443/a"),
    ),
    null,
  );
  assert.equal(approvedReviewReaderUrl(null), null);
});
