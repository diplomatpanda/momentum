import test from "node:test";
import assert from "node:assert/strict";
import { comparePortfolioItems, isTargetWindow } from "../lib/portfolio.ts";

const item = (id, priority, targetStartDate, updatedAt) => ({
  id,
  priority,
  targetStartDate,
  targetEndDate: null,
  updatedAt,
});

test("target windows are date-only, inclusive, and ordered", () => {
  assert.equal(
    isTargetWindow({ start: "2026-11-23", end: "2026-11-23" }),
    true,
  );
  assert.equal(isTargetWindow({ start: "2026-02-29", end: null }), false);
  assert.equal(
    isTargetWindow({ start: "2026-12-01", end: "2026-11-30" }),
    false,
  );
  assert.equal(
    isTargetWindow({ start: null, end: null, timezone: "America/New_York" }),
    false,
  );
  assert.equal(isTargetWindow({ start: null, end: "2026-11-30" }), true);
});

test("portfolio priority order is deterministic", () => {
  const urgent = item("urgent", 4, null, "2026-11-01T00:00:00.000Z");
  const high = item("high", 3, "2026-11-01", "2026-11-20T00:00:00.000Z");
  const medium = item("medium", 2, "2026-11-01", "2026-11-21T00:00:00.000Z");
  assert.deepEqual(
    [medium, urgent, high]
      .sort((a, b) => comparePortfolioItems(a, b, "priority"))
      .map((row) => row.id),
    ["urgent", "high", "medium"],
  );
});
