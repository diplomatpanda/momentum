import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

import {
  FAMILIES,
  buildFamilyInventory,
} from "../scripts/vault/family-inventory.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const cli = path.join(repo, "scripts", "vault", "family-inventory.mjs");
const hash = (character) => character.repeat(64);

function syntheticInputs() {
  const paths = [
    "notes/linked.md",
    "projects/area.md",
    "projects/tasks.md",
    "journal/2026-11-24.md",
    "reviews/reading.md",
    "memory/decision.md",
    "attachments/gallery.png",
    "people/alex.md",
    "data/export.csv",
    "notes/dashboard.md",
    "misc/unknown.bin",
  ];
  const sourceFiles = paths.map((file, index) => ({
    path: file,
    size: index + 1,
    sha256: hash("abcdef"[index % 6]),
    extension: file.split(".").pop(),
  }));
  const features = new Map([
    ["notes/linked.md", ["wikilinks", "aliases"]],
    ["projects/area.md", ["project", "status"]],
    ["projects/tasks.md", ["tasks", "project"]],
    ["journal/2026-11-24.md", ["journal", "time"]],
    ["reviews/reading.md", []],
    ["memory/decision.md", []],
    ["attachments/gallery.png", []],
    ["people/alex.md", []],
    ["data/export.csv", []],
    ["notes/dashboard.md", ["query", "dataview", "plugin"]],
    ["misc/unknown.bin", []],
  ]);
  const inventory = {
    schemaVersion: 1,
    sourceFingerprint: hash("a"),
    manifest: sourceFiles.map((file) => ({
      ...file,
      features: features.get(file.path),
    })),
    exclusions: {
      entries: [
        { path: ".obsidian", reason: "obsidian" },
        { path: ".trash/deleted.md", reason: "trash" },
      ],
    },
  };
  const dryRun = {
    schemaVersion: 1,
    batch: { id: "synthetic-batch" },
    source: {
      fingerprint: hash("b"),
      files: sourceFiles,
      exclusions: inventory.exclusions.entries,
    },
    relationships: [
      {
        sourcePath: "notes/linked.md",
        relationType: "link",
        rawTarget: "people/alex",
      },
      {
        sourceKey: "note:path:notes/dashboard.md",
        relationType: "embed",
        rawTarget: "attachments/gallery.png",
      },
    ],
    records: [
      {
        kind: "note",
        key: "note:projects/area.md",
        sourcePath: "projects/area.md",
        checksum: sourceFiles[1].sha256,
        contentFamily: "project",
        destination: { type: "project" },
      },
      {
        kind: "task",
        key: "task:projects/tasks.md:4",
        sourcePath: "projects/tasks.md",
        checksum: sourceFiles[2].sha256,
        contentFamily: "task",
        destination: { type: "quest" },
      },
    ],
    unresolved: [
      {
        sourceKey: "note:path:people/alex.md",
        sourcePath: "people/alex.md",
        status: "ambiguous",
        occurrenceLocator: "line:4:8",
      },
      {
        sourceKey: "note:path:people/casey.md",
        sourcePath: "people/casey.md",
        status: "ambiguous",
        occurrenceLocator: "line:4:8",
      },
    ],
  };
  const acquisitionFiles = sourceFiles.map(({ path: file, size, sha256 }) => ({
    path: file,
    size,
    sha256,
  }));
  const acquisition = {
    version: 1,
    fingerprint: createHash("sha256")
      .update(JSON.stringify(acquisitionFiles))
      .digest("hex"),
    files: acquisitionFiles,
  };
  const acquisitionExclusions = {
    version: 1,
    exclusions: [
      { path: ".obsidian", reason: "obsidian" },
      { path: "cache", reason: "cache" },
    ],
  };
  return { inventory, dryRun, acquisition, acquisitionExclusions };
}

test("family accounting covers all M8 families with stable private provenance", () => {
  const input = syntheticInputs();
  const first = buildFamilyInventory(input);
  const second = buildFamilyInventory(input);
  assert.deepEqual(first, second, "classification and keys are deterministic");
  assert.deepEqual(
    first.privateReport.families.map(({ id }) => id),
    FAMILIES.map(({ id }) => id),
  );
  assert.equal(first.privateReport.counts.sourceFiles, 11);
  assert.equal(first.privateReport.counts.derivedRecords, 2);
  assert.equal(first.privateReport.counts.exclusions, 3);
  assert.equal(first.privateReport.counts.unresolved, 2);
  assert.equal(first.privateReport.counts.auditedEntries, 18);
  assert.equal(
    new Set(
      first.privateReport.entries
        .filter((entry) => entry.auditKind === "unresolved")
        .map((entry) => entry.key),
    ).size,
    2,
  );

  const source = (relativePath) =>
    first.privateReport.entries.find(
      (entry) =>
        entry.provenance?.relativePath === relativePath &&
        entry.auditKind === "source",
    );
  assert.equal(source("projects/tasks.md").family, "projects-areas");
  assert.ok(
    source("projects/tasks.md").candidateFamilies.includes("task-lists"),
  );
  assert.equal(source("projects/tasks.md").provisional, true);
  assert.ok(
    source("notes/dashboard.md").candidateFamilies.includes(
      "image-galleries-attachments",
    ),
  );
  assert.equal(
    source("misc/unknown.bin").family,
    "unclassified-ambiguous-excluded",
  );
  assert.equal(
    first.privateReport.entries.filter(
      (entry) => entry.disposition === "excluded",
    ).length,
    3,
  );
  assert.ok(
    first.privateReport.entries.every(
      (entry) =>
        entry.disposition === "unreviewed" || entry.disposition === "excluded",
    ),
  );
});

test("portable accounting contains aggregates only and acquisition is checked", () => {
  const input = syntheticInputs();
  const { portableReport } = buildFamilyInventory(input);
  const text = JSON.stringify(portableReport);
  assert.equal(portableReport.families.length, 11);
  assert.equal(portableReport.counts.sourceFiles, 11);
  assert.ok(!text.includes("projects/tasks.md"));
  assert.ok(!text.includes("synthetic-batch"));
  assert.ok(!text.includes(hash("b")));
  assert.throws(
    () =>
      buildFamilyInventory({
        ...input,
        acquisition: {
          ...input.acquisition,
          files: input.acquisition.files.slice(1),
        },
      }),
    /acquisition-source-set-mismatch/,
  );
  assert.throws(
    () =>
      buildFamilyInventory({
        ...input,
        acquisition: { ...input.acquisition, fingerprint: hash("c") },
      }),
    /acquisition-fingerprint-mismatch/,
  );
  const withSidecar = buildFamilyInventory({
    ...input,
    acquisitionExclusions: input.acquisitionExclusions,
  });
  assert.equal(withSidecar.privateReport.counts.exclusions, 3);
  assert.equal(
    withSidecar.privateReport.entries.filter(
      (entry) => entry.auditKind === "exclusion",
    ).length,
    3,
  );
});

test("CLI writes a private report and safe aggregate once", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-family-inventory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = syntheticInputs();
  const inventoryFile = path.join(root, "inventory.json");
  const snapshot = path.join(root, "snapshot");
  await mkdir(snapshot);
  input.inventory.snapshot = { path: snapshot };
  const dryRunFile = path.join(root, "dry-run.json");
  const acquisitionFile = path.join(root, "acquisition.json");
  const acquisitionExclusionsFile = path.join(
    root,
    "acquisition-exclusions.json",
  );
  const privateFile = path.join(root, "private.json");
  const portableFile = path.join(root, "portable.json");
  await Promise.all([
    writeFile(inventoryFile, JSON.stringify(input.inventory)),
    writeFile(dryRunFile, JSON.stringify(input.dryRun)),
    writeFile(acquisitionFile, JSON.stringify(input.acquisition)),
    writeFile(
      acquisitionExclusionsFile,
      JSON.stringify(input.acquisitionExclusions),
    ),
  ]);
  execFileSync(
    process.execPath,
    [
      cli,
      "--inventory",
      inventoryFile,
      "--dry-run",
      dryRunFile,
      "--acquisition",
      acquisitionFile,
      "--acquisition-exclusions",
      acquisitionExclusionsFile,
      "--private-output",
      privateFile,
      "--portable-output",
      portableFile,
    ],
    { cwd: repo },
  );
  const privateReport = JSON.parse(await readFile(privateFile, "utf8"));
  const portableReport = JSON.parse(await readFile(portableFile, "utf8"));
  assert.equal(
    privateReport.metadata.acquisitionFingerprint,
    input.acquisition.fingerprint,
  );
  assert.equal(portableReport.counts.auditedEntries, 18);
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          cli,
          "--inventory",
          inventoryFile,
          "--dry-run",
          dryRunFile,
          "--private-output",
          path.join(snapshot, "private.json"),
          "--portable-output",
          path.join(root, "portable-2.json"),
        ],
        { cwd: repo, stdio: "pipe" },
      ),
    /output-inside-snapshot/,
  );
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          cli,
          "--inventory",
          inventoryFile,
          "--dry-run",
          dryRunFile,
          "--private-output",
          privateFile,
          "--portable-output",
          path.join(root, "portable-2.json"),
        ],
        { cwd: repo, stdio: "pipe" },
      ),
    /output-exists/,
  );
});
