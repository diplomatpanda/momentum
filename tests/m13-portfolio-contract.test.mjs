import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { comparePortfolioItems, isTargetWindow } from "../lib/portfolio.ts";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));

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

test("portfolio readiness keeps the exact 0027 marker and active M26 order", async () => {
  const readiness = await readFile(
    join(repositoryRoot, "app", "ready", "route.ts"),
    "utf8",
  );
  assert.match(readiness, /'0027_portfolio'/);
  assert.match(readiness, /'0029_synthetic_import_apply_proof'/);
  assert.match(readiness, /'0031_synthetic_rollback_admission'/);
  assert.match(readiness, /'0032_synthetic_rollback_receipt_proof'/);
  assert.match(readiness, /migration\.length !== 34/);

  const migrations = (await readdir(join(repositoryRoot, "migrations")))
    .filter((name) => /^00(?:2[789]|3[123])_.*\.sql$/.test(name))
    .sort()
    .map((name) => name.slice(0, -4));
  assert.deepEqual(migrations, [
    "0027_portfolio",
    "0028_recurrence",
    "0029_synthetic_import_apply_proof",
    "0031_synthetic_rollback_admission",
    "0032_synthetic_rollback_receipt_proof",
    "0033_m17_coordinator_schema",
  ]);
  assert.equal(
    (await readdir(join(repositoryRoot, "migrations"))).some((name) =>
      /^(0030|0035)_/.test(name),
    ),
    false,
  );
});
