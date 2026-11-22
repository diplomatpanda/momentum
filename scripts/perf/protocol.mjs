import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const resources = [
  "webCpus",
  "webMemoryMiB",
  "dbCpus",
  "dbMemoryMiB",
  "workerCpus",
  "driverCpus",
];
const fingerprint = /^[a-f0-9]{64}$/;

export function assertM9Environment(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !["unraid", "workstation"].includes(value.runner) ||
    !["ssh-https", "container-https", "local-https"].includes(value.topology) ||
    typeof value.postgresVersion !== "string" ||
    !/^\d+\.\d+(?:\.\d+)?$/.test(value.postgresVersion) ||
    typeof value.webNodeVersion !== "string" ||
    !/^v\d+\.\d+\.\d+$/.test(value.webNodeVersion) ||
    typeof value.allocationFingerprint !== "string" ||
    !fingerprint.test(value.allocationFingerprint) ||
    resources.some((key) => !Number.isFinite(value[key]) || value[key] <= 0)
  )
    throw new Error(
      "M9 requires the verified rehearsal runtime and allocation.",
    );

  const result = {
    runner: value.runner,
    topology: value.topology,
    postgresVersion: value.postgresVersion,
    webNodeVersion: value.webNodeVersion,
    allocationFingerprint: value.allocationFingerprint,
  };
  for (const key of resources) result[key] = value[key];
  if (Object.keys(value).length !== Object.keys(result).length)
    throw new Error("Unexpected M9 environment metadata.");
  return result;
}

export function assertM9FixtureFingerprint(value) {
  if (typeof value !== "string" || !fingerprint.test(value))
    throw new Error("M9 requires a verified synthetic fixture fingerprint.");
  return value;
}

export function readM9Environment() {
  let value;
  try {
    value = JSON.parse(process.env.MOMENTUM_PERF_ENVIRONMENT ?? "null");
  } catch {
    throw new Error("Invalid M9 environment metadata.");
  }
  return assertM9Environment(value);
}

export function readM9FixtureFingerprint() {
  const expected = assertM9FixtureFingerprint(
    process.env.MOMENTUM_PERF_FIXTURE_SHA256,
  );
  if (expected !== m9FixtureFingerprint())
    throw new Error(
      "M9 fixture fingerprint differs from the benchmark driver.",
    );
  return expected;
}

export function m9FixtureFingerprint() {
  const driver = readFileSync(
    new URL("./benchmark.mjs", import.meta.url),
    "utf8",
  );
  return createHash("sha256")
    .update(driver.replaceAll("\r\n", "\n"))
    .digest("hex");
}
