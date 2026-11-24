import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { prepareReviewedCanonicalPlan } from "../scripts/vault/reviewed-canonical-plan.mjs";

const run = promisify(execFile);
const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const pilot = path.join(repo, "docs", "vault-audit", "pilot.json");
const dryRun = path.join(repo, "scripts", "vault", "dry-run.mjs");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("reviewed canonical codec revalidates a snapshot and stays writer-inert", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-reviewed-plan-"));
  const snapshot = path.join(root, "vault");
  await cp(fixture, snapshot, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifestFile = path.join(root, "private.json");
  const portableFile = path.join(root, "portable.json");
  await run(process.execPath, [
    dryRun,
    "--snapshot",
    snapshot,
    "--pilot",
    pilot,
    "--private-output",
    manifestFile,
    "--portable-output",
    portableFile,
  ]);
  const manifestBytes = await readFile(manifestFile);
  const manifest = JSON.parse(manifestBytes);
  const plan = await prepareReviewedCanonicalPlan({
    snapshot,
    manifestBytes,
    manifestChecksum: sha(manifestBytes),
    approvedSnapshot: {
      fingerprint: manifest.source.fingerprint,
      files: manifest.source.files,
      exclusions: manifest.source.exclusions,
    },
    selection: ["projects/Project Alpha.md"],
  });
  assert.equal(plan.status, "review-required");
  assert.equal(plan.writerAuthorized, false);
  assert.equal(plan.syntheticWriterCompatible, false);
  assert.equal(plan.revalidateBeforeWrite, true);
  assert.ok(plan.entries.some((entry) => entry.entryKind === "project"));
  assert.ok(
    plan.entries.every(
      (entry) => entry.sourcePath === "projects/Project Alpha.md",
    ),
  );
});

test("reviewed canonical codec rejects stale approval and implicit or unsafe selection", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-reviewed-plan-"));
  const snapshot = path.join(root, "vault");
  await cp(fixture, snapshot, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifestFile = path.join(root, "private.json");
  const portableFile = path.join(root, "portable.json");
  await run(process.execPath, [
    dryRun,
    "--snapshot",
    snapshot,
    "--pilot",
    pilot,
    "--private-output",
    manifestFile,
    "--portable-output",
    portableFile,
  ]);
  const manifestBytes = await readFile(manifestFile);
  const manifest = JSON.parse(manifestBytes);
  const base = {
    snapshot,
    manifestBytes,
    manifestChecksum: sha(manifestBytes),
    approvedSnapshot: {
      fingerprint: manifest.source.fingerprint,
      files: manifest.source.files,
      exclusions: manifest.source.exclusions,
    },
  };
  await assert.rejects(
    () => prepareReviewedCanonicalPlan({ ...base, selection: [] }),
    /invalid-selection/,
  );
  await assert.rejects(
    () =>
      prepareReviewedCanonicalPlan({
        ...base,
        selection: ["../projects/Project Alpha.md"],
      }),
    /invalid-selection-path/,
  );
  await assert.rejects(
    () =>
      prepareReviewedCanonicalPlan({
        ...base,
        selection: ["attachments/README.txt"],
      }),
    /selection-has-no-canonical-records/,
  );
});
