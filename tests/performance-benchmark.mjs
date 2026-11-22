import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSafeBenchmarkDatabase,
  percentile,
  request,
  summarize,
} from "../scripts/perf/benchmark.mjs";
import {
  aggregateReports,
  compareReports,
  median,
} from "../scripts/perf/compare.mjs";

test("performance summaries use deterministic percentile interpolation", () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([4, 1, 3, 2], 0.95), 3.85);
  assert.deepEqual(summarize([4, 1, 3, 2], 1), {
    count: 4,
    errors: 1,
    p50Ms: 2.5,
    p95Ms: 3.85,
    p99Ms: 3.97,
    minMs: 1,
    maxMs: 4,
  });
});

test("empty performance samples remain explicit", () => {
  assert.deepEqual(summarize([], 2), {
    count: 0,
    errors: 2,
    p50Ms: null,
    p95Ms: null,
    p99Ms: null,
    minMs: null,
    maxMs: null,
  });
});

test("a benchmark request consumes its response before returning", async (t) => {
  const readBody = t.mock.fn(async () => new ArrayBuffer(0));
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    arrayBuffer: readBody,
  }));
  await request("http://127.0.0.1:3000", "/health");
  assert.equal(readBody.mock.callCount(), 1);
});

test("benchmark database guard only accepts loopback admin URLs", () => {
  assert.equal(
    assertSafeBenchmarkDatabase("postgres://localhost/postgres").hostname,
    "localhost",
  );
  assert.throws(
    () => assertSafeBenchmarkDatabase("postgres://db.example/postgres"),
    /loopback/,
  );
  assert.throws(
    () => assertSafeBenchmarkDatabase("postgres://127.0.0.1/production"),
    /disposable/,
  );
  assert.equal(
    assertSafeBenchmarkDatabase("postgres://database/momentum_perf", {
      rehearsal: true,
    }).hostname,
    "database",
  );
  assert.throws(
    () =>
      assertSafeBenchmarkDatabase("postgres://database/momentum", {
        rehearsal: true,
      }),
    /disposable/,
  );
});

test("repeat comparisons aggregate run-level p95 and p99 by median", () => {
  const report = (p95Ms, p99Ms) => ({
    datasets: [
      {
        size: 10_000,
        endpoints: [{ label: "capture", count: 100, errors: 0, p95Ms, p99Ms }],
        worker: { completed: 8, remaining: 0, idlePickupMs: 100 },
      },
    ],
  });
  assert.equal(median([10, 40, 20, 30, 50]), 30);
  const baseline = aggregateReports([
    report(100, 120),
    report(110, 130),
    report(90, 110),
  ]);
  const candidate = aggregateReports([
    report(105, 125),
    report(115, 135),
    report(95, 115),
  ]);
  const result = compareReports(baseline, candidate);
  assert.equal(baseline.aggregation.runs, 3);
  assert.equal(result.passed, true);
  assert.equal(result.checks[0].within15Percent, true);
  assert.equal(result.checks[0].budgetP95Passed, true);
  assert.equal(result.checks[0].budgetP99Passed, true);
});

test("repeat comparisons retain the capture p99 absolute budget", () => {
  const report = (p95Ms, p99Ms) => ({
    datasets: [
      {
        size: 10_000,
        endpoints: [{ label: "capture", count: 100, errors: 0, p95Ms, p99Ms }],
        worker: { completed: 8, remaining: 0, idlePickupMs: 100 },
      },
    ],
  });
  const result = compareReports(
    aggregateReports([report(100, 100), report(100, 100)]),
    aggregateReports([report(100, 501), report(100, 501)]),
  );
  assert.equal(result.passed, false);
  assert.equal(result.checks[0].budgetP99Passed, false);
});

test("repeat comparisons reject failed requests and undrained workers from later runs", () => {
  const report = (errors = 0, remaining = 0) => ({
    datasets: [
      {
        size: 1000,
        endpoints: [
          { label: "capture", errors, count: 100, p95Ms: 50, p99Ms: 75 },
        ],
        worker: { completed: 8 - remaining, remaining, idlePickupMs: 100 },
      },
    ],
  });
  assert.throws(
    () => aggregateReports([report(), report(1)]),
    /requests failed/,
  );
  assert.throws(
    () => aggregateReports([report(), report(0, 1)]),
    /Worker completion differs/,
  );
});
