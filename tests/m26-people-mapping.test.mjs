import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";

const repo = path.resolve(import.meta.dirname, "..");
const dryRun = path.join(repo, "scripts", "vault", "dry-run.mjs");
const peopleMapping = path.join(repo, "scripts", "vault", "people-mapping.mjs");
const vault = path.join(repo, "tests", "fixtures", "vault-inventory");
const baselinePilot = path.join(repo, "docs", "vault-audit", "pilot.json");
const selection = path.join(
  repo,
  "tests",
  "fixtures",
  "m26-people-mapping-selection-v1.json",
);

test("M26 People mapping keeps explicit identity, provenance, and unresolved mentions separate", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-people-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifestPath = path.join(root, "dry-private.json");
  const dryPortablePath = path.join(root, "dry-portable.json");
  const privatePath = path.join(root, "people-private.json");
  const portablePath = path.join(root, "people-portable.json");

  execFileSync(
    process.execPath,
    [
      dryRun,
      "--snapshot",
      vault,
      "--pilot",
      baselinePilot,
      "--private-output",
      manifestPath,
      "--portable-output",
      dryPortablePath,
    ],
    { cwd: repo, stdio: "pipe" },
  );
  execFileSync(
    process.execPath,
    [
      peopleMapping,
      "--manifest",
      manifestPath,
      "--selection",
      selection,
      "--private-output",
      privatePath,
      "--portable-output",
      portablePath,
    ],
    { cwd: repo, stdio: "pipe" },
  );

  const report = JSON.parse(await readFile(privatePath, "utf8"));
  const portable = JSON.parse(await readFile(portablePath, "utf8"));
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.mappingVersion, 1);
  assert.equal(report.people.length, 3);
  assert.deepEqual(report.counts, {
    people: 3,
    aliases: 2,
    organizations: 2,
    interactions: 1,
    linkedWork: 2,
    unresolvedMentions: 2,
  });
  const ada = report.people.find(({ personId }) => personId === "ada-lovelace");
  assert.equal(ada.displayName, "Ada Lovelace");
  assert.deepEqual(
    ada.aliases.map(({ value, source }) => [
      value,
      source.sourcePath,
      source.sourceChecksum,
      source.sourceLocator,
    ]),
    [
      [
        "A. Lovelace",
        "notes/Shared Source.md",
        "d323ae88affd376663673a553b5434e9706f7faa001aae82fcfb6df428da1b57",
        "line:4:0",
      ],
      [
        "Ada L.",
        "notes/Shared Source.md",
        "d323ae88affd376663673a553b5434e9706f7faa001aae82fcfb6df428da1b57",
        "heading:Shared Source",
      ],
    ],
  );
  assert.equal(ada.organization, "Analytical Engines");
  assert.equal(ada.organizationSource.sourceLocator, "line:5:0");
  assert.deepEqual(ada.interactions[0], {
    occurredAt: "2026-01-10",
    summary: "Reviewed the synthetic project brief.",
    channel: "meeting",
    followUpOn: "2026-01-17",
    source: {
      sourcePath: "notes/Shared Source.md",
      sourceChecksum:
        "d323ae88affd376663673a553b5434e9706f7faa001aae82fcfb6df428da1b57",
      sourceLocator: "line:8:0",
    },
  });
  assert.deepEqual(
    ada.linkedWork.map(({ targetSourceKey, targetKind }) => [
      targetSourceKey,
      targetKind,
    ]),
    [
      ["note:path:projects/project alpha.md", "project"],
      [
        "task:bbb60cf32302da6b25738afd7187e016ff56ed97f0c0a10c54a2dcadf3a5eb7b",
        "quest",
      ],
    ],
  );
  assert.deepEqual(
    report.unresolvedMentions.map(
      ({ mention, candidatePersonIds, reason, status }) => ({
        mention,
        candidatePersonIds,
        reason,
        status,
      }),
    ),
    [
      {
        mention: "Alex",
        candidatePersonIds: ["alex-chen", "alex-rivera"],
        reason: "ambiguous-person-mention",
        status: "unresolved",
      },
      {
        mention: "Sam",
        candidatePersonIds: [],
        reason: "unresolved-person-mention",
        status: "unresolved",
      },
    ],
  );
  assert.equal(portable.mappingVersion, 1);
  assert.deepEqual(portable.counts, report.counts);
  assert.match(JSON.stringify(portable), /sourceFingerprint/);
  assert.doesNotMatch(
    JSON.stringify(portable),
    /Ada Lovelace|Analytical Engines|Alex Chen|sourceLocator/,
  );
});

test("People mapping rejects inferred or missing linked work", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-people-map-invalid-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifestPath = path.join(root, "manifest.json");
  const dryPortablePath = path.join(root, "dry-portable.json");
  const invalidSelection = path.join(root, "selection.json");
  const privatePath = path.join(root, "people-private.json");
  const portablePath = path.join(root, "people-portable.json");
  execFileSync(
    process.execPath,
    [
      dryRun,
      "--snapshot",
      vault,
      "--pilot",
      baselinePilot,
      "--private-output",
      manifestPath,
      "--portable-output",
      dryPortablePath,
    ],
    { cwd: repo, stdio: "pipe" },
  );
  const selected = JSON.parse(await readFile(selection, "utf8"));
  selected.people[0].linkedWork = [
    {
      targetSourceKey: "note:path:projects/project alpha.md",
      targetKind: "note",
      source: { path: "notes/Shared Source.md", locator: "line:12:0" },
    },
  ];
  await import("node:fs/promises").then(({ writeFile }) =>
    writeFile(invalidSelection, JSON.stringify(selected)),
  );
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          peopleMapping,
          "--manifest",
          manifestPath,
          "--selection",
          invalidSelection,
          "--private-output",
          privatePath,
          "--portable-output",
          portablePath,
        ],
        { cwd: repo, stdio: "pipe" },
      ),
    /people-mapping failed: invalid-people-target-kind/,
  );
});
