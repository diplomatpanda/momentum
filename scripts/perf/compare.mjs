import { readFile } from "node:fs/promises";
import { join } from "node:path";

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

export function compareReports(baseline, candidate) {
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
  if (argv[0] === "--control" && argv.length === 3) {
    const before = await load(argv[1]);
    const after = await load(argv[2]);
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
  const repeatIndex = argv.indexOf("--repeat");
  if (repeatIndex >= 0) {
    const count = Number(argv[repeatIndex + 1]);
    const paths = argv.filter(
      (_, index) => index !== repeatIndex && index !== repeatIndex + 1,
    );
    if (!Number.isInteger(count) || count < 2 || paths.length !== 2)
      throw new Error(
        "Usage: compare.mjs --repeat 5 <baseline-dir> <candidate-dir>",
      );
    const files = (directory) =>
      Promise.all(
        Array.from({ length: count }, (_, index) =>
          load(join(directory, `${index + 1}.json`)),
        ),
      );
    const result = compareReports(
      aggregateReports(await files(paths[0])),
      aggregateReports(await files(paths[1])),
    );
    console.log(JSON.stringify(result, null, 2));
    if (!result.passed) process.exitCode = 1;
    return;
  }
  if (argv.length !== 2)
    throw new Error(
      "Provide two reports from the same workload and environment.",
    );
  const result = compareReports(await load(argv[0]), await load(argv[1]));
  console.log(JSON.stringify(result.checks, null, 2));
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1]?.endsWith("compare.mjs"))
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
