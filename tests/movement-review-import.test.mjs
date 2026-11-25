import test from "node:test";
import assert from "node:assert/strict";
import { parseMovementReviewSource } from "../lib/movement-review-import.ts";

test("movement review parser preserves ordered authored entries and checkbox state", () => {
  const source =
    "# This is authored text\n```\n- hidden code bullet\n```\n- [x] First thing https://example.com/read\n2. [ ] Second [[unresolved]]\n* Third\nnot a query: Stage = Ready";
  const result = parseMovementReviewSource(source);
  assert.equal(result.entries.length, 3);
  assert.deepEqual(
    result.entries.map((entry) => [
      entry.position,
      entry.rawText,
      entry.checked,
      entry.unresolvedReference,
    ]),
    [
      [1, "First thing https://example.com/read", true, false],
      [2, "Second [[unresolved]]", false, true],
      [3, "Third", false, false],
    ],
  );
  assert.equal(result.entries[0].originalUrl, "https://example.com/read");
  assert.match(result.sourceChecksum, /^[0-9a-f]{64}$/);
});

test("movement review parser skips fenced bullets and rejects unsafe links", () => {
  const result = parseMovementReviewSource(
    "~~~\n- hidden\n~~~\n- [bad](javascript:alert(1))",
  );
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].originalUrl, null);
  assert.equal(result.entries[0].unresolvedReference, true);
});

test("movement review parser never evaluates query-looking prose", () => {
  const result = parseMovementReviewSource(
    "- Stage = Ready\n- [x] status == 'done'",
  );
  assert.equal(result.entries[0].rawText, "Stage = Ready");
  assert.equal(result.entries[1].rawText, "status == 'done'");
});
