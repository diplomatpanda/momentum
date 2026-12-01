import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSafeBenchmarkDatabase,
  percentile,
  request,
  summarize,
  validateSearchPayload,
} from "../scripts/perf/benchmark.mjs";
import {
  aggregateReports,
  aggregateStrictReports,
  compareReports,
  compareStrictReports,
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

test("benchmark search rejects incomplete successful HTTP responses", async (t) => {
  const complete = {
    library: [],
    projects: [],
    quests: [],
    libraryUnavailable: false,
    workspaceUnavailable: false,
  };
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ...complete, libraryUnavailable: true }),
  );
  await assert.rejects(
    request("http://127.0.0.1", "/api/search", undefined, {
      validate: validateSearchPayload,
    }),
    { code: "library_unavailable" },
  );
  fetch.mock.mockImplementation(async () => Response.json(complete));
  await request("http://127.0.0.1", "/api/search", undefined, {
    validate: validateSearchPayload,
  });
});

test("benchmark requests can return a parsed preflight payload", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ preflight: { fingerprint: "a".repeat(64) } }),
  );
  const response = await request(
    "http://127.0.0.1",
    "/api/quests/example/runs/preflight",
    undefined,
    { parseJson: true },
  );
  assert.equal(response.payload.preflight.fingerprint, "a".repeat(64));
});

test("M9 rehearsal only accepts the two disposable database names", () => {
  const m9 = { rehearsal: true, m9: true };
  for (const name of ["momentum_perf", "momentum_m9_rehearsal"]) {
    assert.equal(
      assertSafeBenchmarkDatabase(`postgres://database/${name}`, m9).pathname,
      `/${name}`,
    );
  }
  for (const host of ["database", "127.0.0.1"]) {
    assert.throws(
      () => assertSafeBenchmarkDatabase(`postgres://${host}/other`, m9),
      /disposable/,
    );
  }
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

const strictEnvironment = {
  runner: "workstation",
  topology: "local-https",
  webCpus: 2,
  webMemoryMiB: 2048,
  dbCpus: 2,
  dbMemoryMiB: 2048,
  workerCpus: 1,
  driverCpus: 1,
  postgresVersion: "16.4",
  webNodeVersion: "v22.14.0",
  allocationFingerprint: "e".repeat(64),
};

function strictApiReport({
  commit = "a".repeat(40),
  captureP95 = 100,
  captureP99 = 120,
  worker = {},
} = {}) {
  const endpoint = (label, count, p95Ms = 100, p99Ms = 120) => ({
    label,
    count,
    errors: 0,
    p95Ms,
    p99Ms,
  });
  return {
    protocol: 9,
    benchmark: "momentum-m6-01",
    commit,
    node: "v22.14.0",
    base: "loopback",
    fixtureFingerprint: "f".repeat(64),
    fixture: { prefix: "M6BENCH", shapeVersion: 3 },
    environment: strictEnvironment,
    datasets: [1000, 10_000, 50_000].map((size) => ({
      size,
      endpoints: [
        endpoint("health", 20),
        endpoint("ready", 20),
        endpoint("page-hideout", 10),
        endpoint("page-library", 10),
        endpoint("search-title", 20),
        endpoint("search-url", 20),
        endpoint("search-body", 20),
        endpoint("search-composite", 20),
        endpoint("search-empty", 20),
        {
          ...endpoint("capture", 100, captureP95, captureP99),
          freshTiming: endpoint("fresh", 100),
          replayTiming: endpoint("replay", 10),
        },
        endpoint("assignment", 8),
      ],
      worker: {
        completed: 20,
        batchCompleted: 8,
        remaining: 0,
        idlePickupMs: 100,
        idlePickup: { count: 12, errors: 0, p95Ms: 100, p99Ms: 120 },
        idlePickupSampleCount: 12,
        ...worker,
      },
      database: { count: { p95Ms: 4 } },
    })),
  };
}

test("M9 strict mode requires protocol 9, provenance, and complete API samples", () => {
  const baseline = strictApiReport();
  const candidate = strictApiReport({ commit: "b".repeat(40) });
  assert.equal(compareStrictReports(baseline, candidate).passed, true);
  assert.throws(
    () => compareStrictReports({ ...baseline, protocol: 8 }, candidate),
    /protocol 9/,
  );
  assert.throws(
    () =>
      compareStrictReports(
        { ...baseline, fixtureFingerprint: undefined },
        candidate,
      ),
    /fixture fingerprint/,
  );
  assert.throws(
    () =>
      compareStrictReports(
        baseline,
        strictApiReport({ worker: { remaining: 1 } }),
      ),
    /fully drained/,
  );
});

test("M9 strict control is reciprocal, exact-revision, and does not reject a baseline budget breach", () => {
  const before = strictApiReport({ captureP95: 300, captureP99: 600 });
  const after = strictApiReport({ captureP95: 330, captureP99: 650 });
  const result = compareStrictReports(before, after, { control: true });
  assert.equal(result.passed, true);
  assert.throws(
    () =>
      compareStrictReports(
        before,
        strictApiReport({ commit: "b".repeat(40) }),
        { control: true },
      ),
    /exact source SHA/,
  );
  const unstable = compareStrictReports(
    before,
    strictApiReport({ captureP95: 400, captureP99: 800 }),
    { control: true },
  );
  assert.equal(unstable.passed, false);
});

test("M9 strict repeats require five exact reports and retain diagnostic timings", () => {
  const reports = Array.from({ length: 5 }, () => strictApiReport());
  const aggregate = aggregateStrictReports(reports);
  assert.equal(aggregate.aggregation.runs, 5);
  assert.deepEqual(aggregate.datasets[0].database, { count: { p95Ms: 4 } });
  assert.throws(
    () => aggregateStrictReports(reports.slice(0, 4)),
    /exactly five/,
  );
  assert.throws(
    () =>
      aggregateStrictReports([
        ...reports.slice(0, 4),
        strictApiReport({ commit: "b".repeat(40) }),
      ]),
    /one exact source revision/,
  );
});

function strictBrowserReport({
  revision = "a".repeat(40),
  sampleCount = 30,
} = {}) {
  const measurements = ["desktop", "mobile"].flatMap((profile) =>
    ["hideout", "quests", "library"].flatMap((surface) =>
      ["cold", "warm"].map((cache) => ({
        profile,
        surface,
        cache,
        timeToFirstByte: {
          count: sampleCount,
          errors: 0,
          p95Ms: 100,
          p99Ms: 120,
        },
        firstContentfulPaint: {
          count: sampleCount,
          errors: 0,
          p95Ms: 120,
          p99Ms: 140,
        },
      })),
    ),
  );
  return {
    protocol: 9,
    revision,
    node: "v22.14.0",
    chromium: "141.0.7390.0",
    sampleCount,
    fixtureFingerprint: "f".repeat(64),
    fixture: { size: 10_000, quests: 8, shapeVersion: 3 },
    environment: strictEnvironment,
    measurements,
  };
}

test("M9 strict browser mode rejects partial or undersampled series", () => {
  const baseline = strictBrowserReport();
  assert.equal(
    compareStrictReports(
      baseline,
      strictBrowserReport({ revision: "b".repeat(40) }),
    ).passed,
    true,
  );
  assert.throws(
    () =>
      compareStrictReports(baseline, strictBrowserReport({ sampleCount: 29 })),
    /30 samples/,
  );
  assert.throws(
    () =>
      compareStrictReports(baseline, {
        ...strictBrowserReport(),
        measurements: baseline.measurements.slice(0, 11),
      }),
    /12 series/,
  );
});
