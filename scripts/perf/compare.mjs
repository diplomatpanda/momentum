import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  assertM9Environment,
  assertM9FixtureFingerprint,
} from "./protocol.mjs";

export function median(values) {
  if (!values.length) throw new Error("Cannot aggregate an empty sample set.");
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function budget(label, size, metric) {
  if (metric === "p99Ms") {
    return label === "capture" ? 500 : Infinity;
  }
  if (label === "health" || label === "ready") return 150;
  if (label === "capture") return 250;
  if (label === "assignment") return 500;
  if (label.startsWith("search-") && size >= 10_000)
    return size >= 50_000 ? 600 : 300;
  return Infinity;
}

function compareMetric(label, size, first, second) {
  if (!Number.isFinite(first.p95Ms) || !Number.isFinite(second.p95Ms))
    throw new Error(
      `The report is missing comparable p95 samples for ${label}.`,
    );
  const p95Within15Percent = second.p95Ms <= first.p95Ms * 1.15;
  const p99Comparable =
    Number.isFinite(first.p99Ms) && Number.isFinite(second.p99Ms);
  const p99Budget = budget(first.label ?? label, size, "p99Ms");
  const p99BudgetPassed =
    p99Budget === Infinity || (p99Comparable && second.p99Ms <= p99Budget);
  return {
    label,
    baselineP95Ms: first.p95Ms,
    candidateP95Ms: second.p95Ms,
    baselineP99Ms: first.p99Ms,
    candidateP99Ms: second.p99Ms,
    budgetP95Ms: budget(first.label ?? label, size, "p95Ms"),
    budgetP99Ms: p99Budget,
    budgetP95Passed:
      second.p95Ms <= budget(first.label ?? label, size, "p95Ms"),
    budgetP99Passed: p99BudgetPassed,
    p95Within15Percent,
    p99Comparable,
    within15Percent: p95Within15Percent,
  };
}

const M9_PROTOCOL = 9;
const M9_REPEAT_COUNT = 5;
const API_SAMPLE_COUNTS = {
  health: 20,
  ready: 20,
  "page-*": 10,
  "search-*": 20,
  capture: 100,
  assignment: 8,
};
const M9_API_LABELS = [
  "health",
  "ready",
  "page-hideout",
  "page-library",
  "search-title",
  "search-url",
  "search-body",
  "search-composite",
  "search-empty",
  "capture",
  "assignment",
];
const M9_API_SIZES = [1000, 10_000, 50_000];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}

function same(value, other) {
  return JSON.stringify(canonical(value)) === JSON.stringify(canonical(other));
}

function strictRevision(report) {
  const revision = report.commit ?? report.revision;
  if (!/^[a-f0-9]{40}$/i.test(revision ?? ""))
    throw new Error(
      "M9 reports require an exact 40-character source revision.",
    );
  if (report.commit && report.revision && report.commit !== report.revision)
    throw new Error("M9 report commit and revision metadata differ.");
  return revision.toLowerCase();
}

function strictKind(report) {
  if (Array.isArray(report.datasets)) return "api";
  if (Array.isArray(report.measurements)) return "browser";
  throw new Error("M9 report workload type is missing.");
}

function strictMetadata(report, kind) {
  if (report.protocol !== M9_PROTOCOL)
    throw new Error("M9 strict mode requires performance protocol 9.");
  strictRevision(report);
  assertM9FixtureFingerprint(report.fixtureFingerprint);
  const environment = assertM9Environment(report.environment);
  if (!report.fixture || typeof report.fixture !== "object")
    throw new Error("M9 reports require fixture provenance metadata.");
  if (kind === "api" && typeof report.node !== "string")
    throw new Error("M9 API reports require the Node runtime version.");
  if (
    kind === "browser" &&
    (typeof report.chromium !== "string" || typeof report.node !== "string")
  )
    throw new Error("M9 browser reports require Chromium and driver versions.");
  return {
    protocol: report.protocol,
    kind,
    fixtureFingerprint: report.fixtureFingerprint.toLowerCase(),
    environment,
    fixture: report.fixture,
    workload: report.workload ?? null,
    config: report.config ?? null,
    budgets: report.budgets ?? null,
    node: report.node ?? null,
    chromium: report.chromium ?? null,
    sampleCount: report.sampleCount ?? null,
    base: report.base ?? null,
  };
}

function assertStrictWorker(worker, size) {
  if (!worker || worker.skipped)
    throw new Error(`M9 worker measurement is incomplete for dataset ${size}.`);
  if (worker.remaining !== 0)
    throw new Error(
      `M9 worker batch is not fully drained for dataset ${size}.`,
    );
  if (worker.batchCompleted !== 8 || worker.completed !== 20)
    throw new Error(
      `M9 worker assignments or idle runs did not complete for dataset ${size}.`,
    );
  if (!Number.isFinite(worker.idlePickupMs))
    throw new Error(
      `M9 worker idle pickup sample is missing for dataset ${size}.`,
    );
  if (
    !worker.idlePickup ||
    worker.idlePickup.count !== 12 ||
    worker.idlePickup.errors !== 0 ||
    !Number.isFinite(worker.idlePickup.p95Ms) ||
    !Number.isFinite(worker.idlePickup.p99Ms) ||
    worker.idlePickupSampleCount !== 12
  )
    throw new Error(
      `M9 worker idle pickup samples are incomplete for dataset ${size}.`,
    );
}

function expectedApiCount(label) {
  if (label in API_SAMPLE_COUNTS) return API_SAMPLE_COUNTS[label];
  if (label.startsWith("page-")) return API_SAMPLE_COUNTS["page-*"];
  if (label.startsWith("search-")) return API_SAMPLE_COUNTS["search-*"];
  return null;
}

function assertStrictApi(report) {
  if (report.fixture.shapeVersion !== 3)
    throw new Error("M9 API reports require fixture shape version 3.");
  if (!report.datasets.length)
    throw new Error("M9 API report has no datasets.");
  if (
    !same(
      report.datasets.map((dataset) => dataset.size),
      M9_API_SIZES,
    )
  )
    throw new Error("M9 API dataset sizes are incomplete.");
  for (const dataset of report.datasets) {
    if (
      !Number.isInteger(dataset.size) ||
      dataset.size < 1 ||
      !Array.isArray(dataset.endpoints)
    )
      throw new Error("M9 API dataset workload is incomplete.");
    if (
      !same(
        dataset.endpoints.map((endpoint) => endpoint.label),
        M9_API_LABELS,
      )
    )
      throw new Error(
        `M9 API endpoint workload is incomplete for ${dataset.size}.`,
      );
    for (const endpoint of dataset.endpoints) {
      const expected = expectedApiCount(endpoint.label);
      if (expected == null || endpoint.count !== expected)
        throw new Error(
          `M9 API sample count is incomplete for ${dataset.size}/${endpoint.label}.`,
        );
      if (
        endpoint.errors !== 0 ||
        !Number.isFinite(endpoint.p95Ms) ||
        !Number.isFinite(endpoint.p99Ms)
      )
        throw new Error(
          `M9 API samples contain errors or missing percentiles for ${dataset.size}/${endpoint.label}.`,
        );
      if (endpoint.label === "capture") {
        for (const [metric, count] of [
          [endpoint.freshTiming, 100],
          [endpoint.replayTiming, 10],
        ]) {
          if (metric?.count !== count || metric.errors !== 0)
            throw new Error("M9 capture diagnostics are incomplete.");
        }
      }
    }
    assertStrictWorker(dataset.worker, dataset.size);
  }
}

function assertStrictBrowser(report) {
  if (report.sampleCount !== 30 || report.measurements.length !== 12)
    throw new Error(
      "M9 browser reports require all 12 series with 30 samples each.",
    );
  if (
    report.fixture.shapeVersion !== 3 ||
    report.fixture.size !== 10_000 ||
    report.fixture.quests !== 8
  )
    throw new Error(
      "M9 browser reports require the 10k fixture with eight quests.",
    );
  const expected = ["desktop", "mobile"].flatMap((profile) =>
    ["hideout", "quests", "library"].flatMap((surface) =>
      ["cold", "warm"].map((cache) => `${profile}/${surface}/${cache}`),
    ),
  );
  for (const [index, measurement] of report.measurements.entries()) {
    const label = `${measurement.profile}/${measurement.surface}/${measurement.cache}`;
    if (label !== expected[index])
      throw new Error("M9 browser workload ordering differs.");
    for (const field of ["timeToFirstByte", "firstContentfulPaint"]) {
      const sample = measurement[field];
      if (
        !sample ||
        sample.count !== 30 ||
        sample.errors !== 0 ||
        !Number.isFinite(sample.p95Ms) ||
        !Number.isFinite(sample.p99Ms)
      )
        throw new Error(
          `M9 browser samples are incomplete for ${label}/${field}.`,
        );
    }
  }
}

function assertStrictReport(report) {
  const kind = strictKind(report);
  strictMetadata(report, kind);
  if (kind === "api") assertStrictApi(report);
  else assertStrictBrowser(report);
  return kind;
}

function strictChecks(baseline, candidate, control) {
  const checks = [];
  if (baseline.datasets) {
    for (const [index, firstDataset] of baseline.datasets.entries()) {
      const secondDataset = candidate.datasets[index];
      for (const [position, first] of firstDataset.endpoints.entries()) {
        const second = secondDataset.endpoints[position];
        const check = compareMetric(
          `${firstDataset.size}/${first.label}-${position}`,
          firstDataset.size,
          first,
          second,
        );
        if (control) {
          check.budgetP95Passed = true;
          check.budgetP99Passed = true;
        }
        checks.push(check);
      }
      const firstWorker = firstDataset.worker;
      const secondWorker = secondDataset.worker;
      const firstIdleP95 =
        firstWorker.idlePickup?.p95Ms ?? firstWorker.idlePickupMs;
      const secondIdleP95 =
        secondWorker.idlePickup?.p95Ms ?? secondWorker.idlePickupMs;
      checks.push({
        label: `${firstDataset.size}/idle-worker-pickup`,
        baselineP95Ms: firstIdleP95,
        candidateP95Ms: secondIdleP95,
        baselineP99Ms: null,
        candidateP99Ms: null,
        budgetP95Ms: 2000,
        budgetP99Ms: 2000,
        budgetP95Passed: secondIdleP95 <= 2000,
        budgetP99Passed: true,
        p95Within15Percent: null,
        p99Comparable: false,
        within15Percent: null,
      });
    }
  } else {
    for (const [index, firstMeasurement] of baseline.measurements.entries()) {
      const secondMeasurement = candidate.measurements[index];
      for (const field of ["timeToFirstByte", "firstContentfulPaint"]) {
        const check = compareMetric(
          `${firstMeasurement.profile}/${firstMeasurement.surface}/${firstMeasurement.cache}/${field}`,
          0,
          firstMeasurement[field],
          secondMeasurement[field],
        );
        if (control) {
          check.budgetP95Passed = true;
          check.budgetP99Passed = true;
        }
        checks.push(check);
      }
    }
  }
  return checks;
}

export function compareStrictReports(
  baseline,
  candidate,
  { control = false } = {},
) {
  const baselineKind = assertStrictReport(baseline);
  const candidateKind = assertStrictReport(candidate);
  if (baselineKind !== candidateKind)
    throw new Error("M9 report types differ.");
  const baselineMetadata = strictMetadata(baseline, baselineKind);
  const candidateMetadata = strictMetadata(candidate, candidateKind);
  if (!same(baselineMetadata, candidateMetadata))
    throw new Error(
      "M9 workload, fixture, runtime, or environment metadata differ.",
    );
  if (control && strictRevision(baseline) !== strictRevision(candidate))
    throw new Error("M9 same-revision control requires one exact source SHA.");
  const checks = strictChecks(baseline, candidate, control);
  return {
    mode: "m9-strict",
    protocol: M9_PROTOCOL,
    revision: strictRevision(candidate),
    checks,
    diagnostics: {
      database:
        candidate.datasets?.map((dataset) => dataset.database ?? null) ?? null,
    },
    passed: checks.every(
      ({ budgetP95Passed, budgetP99Passed, within15Percent }) =>
        budgetP95Passed && budgetP99Passed && within15Percent !== false,
    ),
  };
}

export function aggregateStrictReports(reports) {
  if (reports.length !== M9_REPEAT_COUNT)
    throw new Error(
      "M9 repeat comparisons require exactly five reports per side.",
    );
  const kind = reports.map(assertStrictReport)[0];
  const first = reports[0];
  if (reports.some((report) => strictKind(report) !== kind))
    throw new Error("M9 repeat reports must use one workload type.");
  const metadata = strictMetadata(first, kind);
  const revision = strictRevision(first);
  for (const report of reports) {
    if (strictRevision(report) !== revision)
      throw new Error("M9 repeat set must use one exact source revision.");
    if (!same(metadata, strictMetadata(report, kind)))
      throw new Error(
        "M9 repeat reports must use identical workload and environment metadata.",
      );
  }
  if (kind === "api")
    return {
      ...first,
      datasets: first.datasets.map((dataset, datasetIndex) => ({
        ...dataset,
        endpoints: dataset.endpoints.map((endpoint, endpointIndex) => ({
          ...endpoint,
          p95Ms: median(
            reports.map(
              (report) =>
                report.datasets[datasetIndex].endpoints[endpointIndex].p95Ms,
            ),
          ),
          p99Ms: median(
            reports.map(
              (report) =>
                report.datasets[datasetIndex].endpoints[endpointIndex].p99Ms,
            ),
          ),
        })),
        worker: {
          ...dataset.worker,
          idlePickupMs: median(
            reports.map(
              (report) => report.datasets[datasetIndex].worker.idlePickupMs,
            ),
          ),
          idlePickup: {
            ...dataset.worker.idlePickup,
            p95Ms: median(
              reports.map(
                (report) =>
                  report.datasets[datasetIndex].worker.idlePickup.p95Ms,
              ),
            ),
            p99Ms: median(
              reports.map(
                (report) =>
                  report.datasets[datasetIndex].worker.idlePickup.p99Ms,
              ),
            ),
          },
        },
      })),
      aggregation: {
        runs: M9_REPEAT_COUNT,
        statistic: "median run-level p95 and p99",
      },
    };
  return {
    ...first,
    measurements: first.measurements.map((measurement, measurementIndex) => ({
      ...measurement,
      ...Object.fromEntries(
        ["timeToFirstByte", "firstContentfulPaint"].map((field) => [
          field,
          {
            ...measurement[field],
            p95Ms: median(
              reports.map(
                (report) => report.measurements[measurementIndex][field].p95Ms,
              ),
            ),
            p99Ms: median(
              reports.map(
                (report) => report.measurements[measurementIndex][field].p99Ms,
              ),
            ),
          },
        ]),
      ),
    })),
    aggregation: {
      runs: M9_REPEAT_COUNT,
      statistic: "median run-level p95 and p99",
    },
  };
}

export function compareReports(baseline, candidate) {
  if (baseline.protocol === M9_PROTOCOL || candidate.protocol === M9_PROTOCOL)
    throw new Error("M9 reports require --strict comparison.");
  const checks = [];
  if (baseline.datasets && candidate.datasets) {
    if (
      baseline.node !== candidate.node ||
      JSON.stringify(baseline.fixture) !== JSON.stringify(candidate.fixture)
    )
      throw new Error("API runtimes or fixtures differ.");
    if (baseline.datasets.length !== candidate.datasets.length)
      throw new Error("Dataset sizes differ.");
    for (const [index, firstDataset] of baseline.datasets.entries()) {
      const secondDataset = candidate.datasets[index];
      if (firstDataset.size !== secondDataset?.size)
        throw new Error("Dataset sizes differ.");
      if (firstDataset.endpoints.length !== secondDataset.endpoints.length)
        throw new Error("Endpoint workloads differ.");
      for (const [position, first] of firstDataset.endpoints.entries()) {
        const second = secondDataset.endpoints[position];
        if (
          first.label !== second.label ||
          first.count !== second.count ||
          first.errors !== 0 ||
          second.errors !== 0
        )
          throw new Error("Endpoint workloads differ or requests failed.");
        checks.push(
          compareMetric(
            `${firstDataset.size}/${first.label}-${position}`,
            firstDataset.size,
            first,
            second,
          ),
        );
      }
      if (
        firstDataset.worker?.idlePickupMs != null ||
        secondDataset.worker?.idlePickupMs != null
      ) {
        const pickup = secondDataset.worker?.idlePickupMs;
        if (
          !Number.isFinite(pickup) ||
          secondDataset.worker.remaining !== 0 ||
          secondDataset.worker.completed !== firstDataset.worker.completed
        )
          throw new Error("Worker completion differs between reports.");
        checks.push({
          label: `${firstDataset.size}/idle-worker-pickup`,
          baselineP95Ms: firstDataset.worker.idlePickupMs,
          candidateP95Ms: pickup,
          baselineP99Ms: null,
          candidateP99Ms: null,
          budgetP95Ms: 2000,
          budgetP99Ms: 2000,
          budgetP95Passed: pickup <= 2000,
          budgetP99Passed: true,
          p95Within15Percent: null,
          p99Comparable: false,
          within15Percent: null,
        });
      }
    }
  } else if (baseline.measurements && candidate.measurements) {
    if (
      baseline.chromium !== candidate.chromium ||
      baseline.measurements.length !== candidate.measurements.length
    )
      throw new Error("Browser workloads differ.");
    for (const [index, firstMeasurement] of baseline.measurements.entries()) {
      const secondMeasurement = candidate.measurements[index];
      if (
        `${firstMeasurement.profile}/${firstMeasurement.surface}/${firstMeasurement.cache}` !==
        `${secondMeasurement.profile}/${secondMeasurement.surface}/${secondMeasurement.cache}`
      )
        throw new Error("Browser profiles differ.");
      for (const field of ["timeToFirstByte", "firstContentfulPaint"]) {
        const first = firstMeasurement[field];
        const second = secondMeasurement[field];
        if (first.count !== second.count)
          throw new Error("Browser sample counts differ.");
        checks.push(
          compareMetric(
            `${firstMeasurement.profile}/${firstMeasurement.surface}/${firstMeasurement.cache}/${field}`,
            0,
            first,
            second,
          ),
        );
      }
    }
  } else throw new Error("Report types differ.");
  return {
    checks,
    passed: checks.every(
      ({ budgetP95Passed, budgetP99Passed, within15Percent }) =>
        budgetP95Passed && budgetP99Passed && within15Percent !== false,
    ),
  };
}

export function aggregateReports(reports) {
  if (!reports.length) throw new Error("At least one report is required.");
  const first = reports[0];
  for (const report of reports) {
    if (first.commit !== report.commit || first.revision !== report.revision)
      throw new Error("A repeat set must use one source revision.");
    // Validate every run before copying the first run's counts and metadata.
    compareReports(first, report);
  }
  if (first.datasets)
    return {
      ...first,
      datasets: first.datasets.map((dataset, datasetIndex) => ({
        ...dataset,
        endpoints: dataset.endpoints.map((endpoint, endpointIndex) => ({
          ...endpoint,
          p95Ms: median(
            reports.map(
              (report) =>
                report.datasets[datasetIndex].endpoints[endpointIndex].p95Ms,
            ),
          ),
          p99Ms: median(
            reports.map(
              (report) =>
                report.datasets[datasetIndex].endpoints[endpointIndex].p99Ms,
            ),
          ),
        })),
        worker:
          dataset.worker?.idlePickupMs == null
            ? dataset.worker
            : {
                ...dataset.worker,
                idlePickupMs: median(
                  reports.map(
                    (report) =>
                      report.datasets[datasetIndex].worker.idlePickupMs,
                  ),
                ),
              },
      })),
      aggregation: {
        runs: reports.length,
        statistic: "median run-level p95 and p99",
      },
    };
  return {
    ...first,
    measurements: first.measurements.map((measurement, measurementIndex) => ({
      ...measurement,
      timeToFirstByte: {
        ...measurement.timeToFirstByte,
        p95Ms: median(
          reports.map(
            (report) =>
              report.measurements[measurementIndex].timeToFirstByte.p95Ms,
          ),
        ),
        p99Ms: median(
          reports.map(
            (report) =>
              report.measurements[measurementIndex].timeToFirstByte.p99Ms,
          ),
        ),
      },
      firstContentfulPaint: {
        ...measurement.firstContentfulPaint,
        p95Ms: median(
          reports.map(
            (report) =>
              report.measurements[measurementIndex].firstContentfulPaint.p95Ms,
          ),
        ),
        p99Ms: median(
          reports.map(
            (report) =>
              report.measurements[measurementIndex].firstContentfulPaint.p99Ms,
          ),
        ),
      },
    })),
    aggregation: {
      runs: reports.length,
      statistic: "median run-level p95 and p99",
    },
  };
}

async function load(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function main(argv) {
  const strict = argv.includes("--strict");
  const args = argv.filter((argument) => argument !== "--strict");
  if (args[0] === "--control" && args.length === 3) {
    const before = await load(args[1]);
    const after = await load(args[2]);
    if (strict) {
      const forward = compareStrictReports(before, after, { control: true });
      const reverse = compareStrictReports(after, before, { control: true });
      const unstable = forward.checks.filter(
        (check, index) =>
          check.within15Percent === false ||
          reverse.checks[index].within15Percent === false,
      );
      const result = {
        mode: "m9-strict-control",
        protocol: M9_PROTOCOL,
        revision: strictRevision(before),
        stable: unstable.length === 0,
        unstable,
      };
      console.log(JSON.stringify(result, null, 2));
      if (unstable.length) process.exitCode = 1;
      return;
    }
    const revision = before.commit ?? before.revision;
    if (
      !/^[a-f0-9]{40}$/.test(revision ?? "") ||
      revision !== (after.commit ?? after.revision)
    )
      throw new Error(
        "A repeatability control must use the same exact revision.",
      );
    const forward = compareReports(before, after).checks;
    const reverse = compareReports(after, before).checks;
    const unstable = forward.filter(
      (check, index) =>
        check.within15Percent === false ||
        reverse[index].within15Percent === false,
    );
    console.log(
      JSON.stringify(
        { revision, stable: unstable.length === 0, unstable },
        null,
        2,
      ),
    );
    if (unstable.length) process.exitCode = 1;
    return;
  }
  const repeatIndex = args.indexOf("--repeat");
  if (repeatIndex >= 0) {
    const count = Number(args[repeatIndex + 1]);
    const paths = args.filter(
      (_, index) => index !== repeatIndex && index !== repeatIndex + 1,
    );
    if (
      !Number.isInteger(count) ||
      (strict ? count !== M9_REPEAT_COUNT : count < 2) ||
      paths.length !== 2
    )
      throw new Error(
        strict
          ? "Usage: compare.mjs --strict --repeat 5 <baseline-dir> <candidate-dir>"
          : "Usage: compare.mjs --repeat 5 <baseline-dir> <candidate-dir>",
      );
    const files = (directory) =>
      Promise.all(
        Array.from({ length: count }, (_, index) =>
          load(join(directory, `${index + 1}.json`)),
        ),
      );
    const result = strict
      ? compareStrictReports(
          aggregateStrictReports(await files(paths[0])),
          aggregateStrictReports(await files(paths[1])),
        )
      : compareReports(
          aggregateReports(await files(paths[0])),
          aggregateReports(await files(paths[1])),
        );
    console.log(JSON.stringify(result, null, 2));
    if (!result.passed) process.exitCode = 1;
    return;
  }
  if (args.length !== 2 || strict)
    throw new Error(
      strict
        ? "M9 strict mode supports --control or --repeat only."
        : "Provide two reports from the same workload and environment.",
    );
  const result = compareReports(await load(args[0]), await load(args[1]));
  console.log(JSON.stringify(result.checks, null, 2));
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1]?.endsWith("compare.mjs"))
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
