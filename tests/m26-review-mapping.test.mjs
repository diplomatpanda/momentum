import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";

const repo = path.resolve(import.meta.dirname, "..");
const cli = path.join(repo, "scripts", "vault", "dry-run.mjs");
const vault = path.join(repo, "tests", "fixtures", "m26-review-mapping-vault");
const pilot = path.join(
  repo,
  "tests",
  "fixtures",
  "m26-review-mapping-pilot.json",
);
const baselineVault = path.join(repo, "tests", "fixtures", "vault-inventory");
const baselinePilot = path.join(repo, "docs", "vault-audit", "pilot.json");

async function run(snapshot, mapping, root, suffix) {
  const privateOutput = path.join(root, `private-${suffix}.json`);
  const portableOutput = path.join(root, `portable-${suffix}.json`);
  execFileSync(
    process.execPath,
    [
      cli,
      "--snapshot",
      snapshot,
      "--pilot",
      mapping,
      "--private-output",
      privateOutput,
      "--portable-output",
      portableOutput,
    ],
    { cwd: repo, stdio: "pipe" },
  );
  return {
    privateReport: JSON.parse(await readFile(privateOutput, "utf8")),
    portableReport: JSON.parse(await readFile(portableOutput, "utf8")),
  };
}

test("M26 synthetic Stage/Priority mapping preserves exact query privately", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-review-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateReport, portableReport } = await run(
    vault,
    pilot,
    root,
    "mapped",
  );
  const supported = privateReport.reviewMappings.find(
    ({ id }) => id === "m8-filtered-review",
  );
  assert.equal(supported.status, "proposed");
  assert.equal(
    supported.source.queryText,
    'LIST FROM "review" WHERE stage = "ready" SORT priority ASC',
  );
  assert.equal(supported.source.disposition, "reference-only");
  assert.deepEqual(
    supported.candidates.map(({ sourcePath, priority }) => [
      sourcePath,
      priority,
    ]),
    [
      ["notes/Book B.md", 1],
      ["notes/Book A.md", 2],
    ],
  );
  assert.equal(privateReport.counts.reviewMappingCandidates, 2);
  assert.equal(privateReport.statuses.reviewMappingsProposed, 1);
  assert.doesNotMatch(
    JSON.stringify(portableReport),
    /LIST FROM|Review dashboard|Book A|Book B|queryText/,
  );
  assert.equal(portableReport.counts.reviewMappings, 2);
  assert.equal(portableReport.counts.reviewMappingCandidates, 2);
  assert.equal(portableReport.counts.reviewMappingUnknownProperties, 1);
});

test("unknown review properties remain reference-only", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-review-unknown-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateReport } = await run(vault, pilot, root, "unknown");
  const unknown = privateReport.reviewMappings.find(
    ({ id }) => id === "m8-unknown-reference",
  );
  assert.equal(unknown.status, "reference-only");
  assert.equal(unknown.reason, "unmapped-property");
  assert.deepEqual(unknown.unknownProperties, ["effort"]);
  assert.deepEqual(unknown.candidates, []);
  assert.equal(unknown.source.disposition, "reference-only");
});

test("default M26 dry-run contract has no mapping fields", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-review-baseline-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateReport, portableReport } = await run(
    baselineVault,
    baselinePilot,
    root,
    "baseline",
  );
  assert.equal(Object.hasOwn(privateReport, "reviewMappings"), false);
  assert.equal(Object.hasOwn(privateReport.counts, "reviewMappings"), false);
  assert.equal(Object.hasOwn(portableReport.counts, "reviewMappings"), false);
  assert.equal(
    Object.hasOwn(portableReport.statuses, "reviewMappingsProposed"),
    false,
  );
});

test("review mapping requires an explicit local owner", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-review-invalid-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const mapping = JSON.parse(await readFile(pilot, "utf8"));
  mapping.reviewMappings[0].owner = "unknown-owner";
  const mappingPath = path.join(root, "invalid.json");
  await writeFile(mappingPath, JSON.stringify(mapping));
  await assert.rejects(
    () => run(vault, mappingPath, root, "invalid"),
    /invalid-review-mapping/,
  );
});
