import { readFile } from "node:fs/promises";

const [reference, candidate] = process.argv.slice(2);
if (!reference || !candidate)
  throw new Error(
    "Provide two reports from the same workload and environment.",
  );
const read = async (path) => JSON.parse(await readFile(path, "utf8"));
const before = await read(reference);
const after = await read(candidate);
const checks = [];

function compare(label, first, second, budget = Infinity) {
  if (!Number.isFinite(first) || !Number.isFinite(second))
    throw new Error(`The report is missing comparable samples for ${label}.`);
  checks.push({
    label,
    baselineMs: first,
    candidateMs: second,
    budgetPassed: second <= budget,
    within15Percent: second <= first * 1.15,
  });
}

if (before.datasets && after.datasets) {
  if (before.datasets.length !== after.datasets.length)
    throw new Error("Dataset sizes differ.");
  for (const [index, baseline] of before.datasets.entries()) {
    const current = after.datasets[index];
    if (
      current.size !== baseline.size ||
      current.endpoints.length !== baseline.endpoints.length
    )
      throw new Error("Dataset sizes or endpoint workloads differ.");
    for (const [position, sample] of baseline.endpoints.entries()) {
      const result = current.endpoints[position];
      if (
        result.label !== sample.label ||
        result.count !== sample.count ||
        sample.errors !== 0 ||
        result.errors !== 0
      )
        throw new Error("Endpoint workloads differ or requests failed.");
      const budget =
        sample.label === "capture"
          ? 250
          : sample.label === "assignment"
            ? 500
            : sample.label === "health" || sample.label === "ready"
              ? 150
              : sample.label.startsWith("search-") && baseline.size >= 10_000
                ? baseline.size === 50_000
                  ? 600
                  : 300
                : Infinity;
      compare(
        `${baseline.size}/${sample.label}-${position}`,
        sample.p95Ms,
        result.p95Ms,
        budget,
      );
    }
    if (
      baseline.worker.idlePickupMs != null ||
      current.worker.idlePickupMs != null
    ) {
      const pickup = current.worker.idlePickupMs;
      if (
        !Number.isFinite(pickup) ||
        current.worker.remaining !== 0 ||
        current.worker.completed !== baseline.worker.completed
      )
        throw new Error("Worker completion differs between reports.");
      checks.push({
        label: `${baseline.size}/idle-worker-pickup`,
        baselineMs: baseline.worker.idlePickupMs,
        candidateMs: pickup,
        budgetPassed: pickup <= 2000,
        within15Percent: null,
      });
    }
  }
} else if (before.measurements && after.measurements) {
  if (
    before.measurements.length !== after.measurements.length ||
    before.chromium !== after.chromium
  )
    throw new Error("Browser workloads differ.");
  for (const [index, first] of before.measurements.entries()) {
    const second = after.measurements[index];
    const key = ({ profile, surface, cache }) =>
      `${profile}/${surface}/${cache}`;
    if (key(first) !== key(second)) throw new Error("Browser profiles differ.");
    for (const field of ["timeToFirstByte", "firstContentfulPaint"]) {
      if (first[field].count !== second[field].count)
        throw new Error("Browser sample counts differ.");
      compare(
        `${key(first)}/${field}`,
        first[field].p95Ms,
        second[field].p95Ms,
      );
    }
  }
} else {
  throw new Error("Report types differ.");
}

console.log(JSON.stringify(checks, null, 2));
if (
  checks.some(
    ({ budgetPassed, within15Percent }) =>
      !budgetPassed || within15Percent === false,
  )
)
  process.exitCode = 1;
