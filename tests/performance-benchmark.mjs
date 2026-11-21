import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSafeBenchmarkDatabase,
  percentile,
  summarize,
} from "../scripts/perf/benchmark.mjs";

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
