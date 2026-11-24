#!/usr/bin/env node
/**
 * Owner review boundary for the M26 pilot.
 *
 * This command intentionally operates on the checked-in synthetic fixture only.
 * It never accepts a vault path, opens a database, or performs a workspace
 * write. The resulting review receipt is the explicit input required by the
 * server-side fenced apply/reconcile/rollback APIs.
 */
import { mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const {
  M26_SYNTHETIC_FIXTURE_DESCRIPTOR,
  M26_SYNTHETIC_MANIFEST_CHECKSUM,
  M26_SYNTHETIC_SOURCE_FINGERPRINT,
  M26_SYNTHETIC_PERMISSION_SNAPSHOT,
  M26_PERMISSION_VERSION,
  M26_SOURCE_KIND,
  M26_FIXTURE_REVISION,
  buildSyntheticImportPlan,
  permissionSnapshotChecksum,
  stableJson,
} = await import(pathToFileURL(path.join(root, "lib/m26-synthetic-import.ts")));

function fail(message) {
  throw new Error(`m26-pilot: ${message}`);
}

function parse(argv) {
  const [action, ...rest] = argv;
  if (!["preview", "approve", "reconcile", "rollback"].includes(action))
    fail("action must be preview, approve, reconcile, or rollback");
  const values = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const value = rest[i + 1];
    if (
      !["--output", "--review"].includes(key) ||
      !value ||
      value.startsWith("--")
    )
      fail("use --output PATH and, for follow-up actions, --review PATH");
    if (values[key]) fail("duplicate argument");
    values[key] = value;
  }
  if (!values["--output"]) fail("--output is required");
  if (action !== "preview" && !values["--review"])
    fail("--review is required for follow-up actions");
  return { action, output: values["--output"], review: values["--review"] };
}

function fixtureEntries() {
  return M26_SYNTHETIC_FIXTURE_DESCRIPTOR.map((entry) =>
    entry.decision === "unresolved"
      ? {
          ...entry,
          candidateDestinations: entry.mapping.candidateSourceKeys,
          reasonCode: "ambiguous-link",
          retryClass: "new-review",
        }
      : entry,
  );
}

function safeOutput(filename) {
  const absolute = path.resolve(filename);
  if (absolute === root || absolute.startsWith(`${root}${path.sep}`))
    fail("output must be outside the repository");
  return absolute;
}

async function writeExclusive(filename, value) {
  const absolute = safeOutput(filename);
  await mkdir(path.dirname(absolute), { recursive: true });
  const handle = await open(absolute, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  return absolute;
}

const args = parse(process.argv.slice(2));
const plan = buildSyntheticImportPlan({
  scope: {
    ownerKey: "local",
    sourceKind: M26_SOURCE_KIND,
    fixtureRevision: M26_FIXTURE_REVISION,
    operation: "synthetic-import",
    permissionVersion: M26_PERMISSION_VERSION,
    externalNetwork: false,
    providers: [],
    mounts: [],
    sockets: [],
    secrets: [],
    fixtureRoot: "tests/fixtures/vault-inventory",
    pilotPath: "docs/vault-audit/pilot.json",
  },
  sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
  manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
  entries: fixtureEntries(),
});

let reviewed = {
  action: args.action,
  batch: plan.batch,
  entries: plan.entries,
};
if (args.review) {
  const prior = JSON.parse(await readFile(args.review, "utf8"));
  if (stableJson(prior.batch) !== stableJson(plan.batch))
    fail("review batch does not match the pinned fixture");
  if (
    prior.permissionSnapshotChecksum !==
    permissionSnapshotChecksum(M26_SYNTHETIC_PERMISSION_SNAPSHOT)
  )
    fail("review permission snapshot does not match the pinned fixture");
  reviewed = { ...prior, action: args.action, previousAction: prior.action };
}

const result = {
  formatVersion: 1,
  ownerKey: "local",
  syntheticOnly: true,
  action: args.action,
  status:
    args.action === "preview"
      ? "awaiting-owner-review"
      : "ready-for-server-boundary",
  permissionSnapshot: M26_SYNTHETIC_PERMISSION_SNAPSHOT,
  permissionSnapshotChecksum: permissionSnapshotChecksum(
    M26_SYNTHETIC_PERMISSION_SNAPSHOT,
  ),
  batch: plan.batch,
  entryCount: plan.entries.length,
  unresolvedCount: plan.entries.filter(
    (entry) => entry.decision === "unresolved",
  ).length,
  priorAction: reviewed.previousAction ?? null,
  serverBoundary: "lib/db/m26-import.ts",
};
const written = await writeExclusive(args.output, result);
process.stdout.write(
  `${JSON.stringify({ action: args.action, status: result.status, output: written, batchId: plan.batch.id })}\n`,
);
