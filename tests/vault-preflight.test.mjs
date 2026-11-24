import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cp,
  link,
  mkdtemp,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";
import {
  prepareVaultImportPlan,
  VaultPreflightError,
} from "../scripts/vault/preflight.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const pilot = path.join(repo, "docs", "vault-audit", "pilot.json");
const dryRun = path.join(repo, "scripts", "vault", "dry-run.mjs");

const checksum = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixtureManifest(vault, root) {
  const privateOutput = path.join(root, "private.json");
  const portableOutput = path.join(root, "portable.json");
  execFileSync(
    process.execPath,
    [
      dryRun,
      "--snapshot",
      vault,
      "--pilot",
      pilot,
      "--private-output",
      privateOutput,
      "--portable-output",
      portableOutput,
    ],
    { cwd: repo, stdio: "pipe" },
  );
  const manifestBytes = await readFile(privateOutput);
  const manifest = JSON.parse(manifestBytes);
  return {
    manifest,
    manifestBytes,
    manifestChecksum: checksum(manifestBytes),
    approvedSnapshot: {
      fingerprint: manifest.source.fingerprint,
      files: manifest.source.files,
      exclusions: manifest.source.exclusions,
    },
  };
}

async function prepare(vault, root, overrides = {}) {
  const selected = await fixtureManifest(vault, root);
  return prepareVaultImportPlan({
    snapshot: vault,
    ...selected,
    ...overrides,
  });
}

function preflightError(action, code) {
  return assert.rejects(action, (error) => {
    assert.ok(error instanceof VaultPreflightError);
    assert.equal(error.code, code);
    return true;
  });
}

test("preflight prepares a bounded fixture plan with raw Markdown and ordered refs", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m26-preflight-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const plan = await prepare(vault, root);
  const embed = plan.files.find(
    ({ sourcePath }) => sourcePath === "notes/Embed Note.md",
  );
  const original = await readFile(
    path.join(vault, "notes", "Embed Note.md"),
    "utf8",
  );

  assert.deepEqual(plan.report, {
    status: "ready",
    files: plan.files.length,
    records: 13,
    markdownSources: plan.files.filter(
      ({ rawMarkdown }) => rawMarkdown !== null,
    ).length,
    rawMarkdownBytes: plan.files.reduce(
      (total, { rawMarkdown }) =>
        total +
        (rawMarkdown === null ? 0 : Buffer.byteLength(rawMarkdown, "utf8")),
      0,
    ),
    attachments: 1,
    unresolved: 2,
  });
  assert.equal(embed.rawMarkdown, original);
  assert.deepEqual(
    embed.attachmentRefs.map(({ occurrenceLocator, rawReference, status }) => ({
      occurrenceLocator,
      rawReference,
      status,
    })),
    [
      {
        occurrenceLocator: "line:5:39",
        rawReference: "![[attachments/tiny.png]]",
        status: "hashed",
      },
    ],
  );
  assert.equal(plan.contract.tool, "momentum-vault-dry-run");
  assert.equal(plan.contract.manifestChecksum.length, 64);
});

test("preflight preserves oversized embed metadata and withholds managed delivery", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m24-asset-limit-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const plan = await prepare(vault, root, { maxAssetBytes: 1 });
  const ref = plan.files.find(
    ({ sourcePath }) => sourcePath === "notes/Embed Note.md",
  ).attachmentRefs[0];
  assert.equal(plan.contract.maxAssetBytes, 1);
  assert.equal(ref.status, "hashed");
  assert.ok(ref.size > 1);
  assert.match(ref.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(ref.delivery, {
    kind: "reference-only",
    reason: "asset-size-limit",
  });
});

test("preflight uses the 128 MiB deployment limit and retains oversized provenance", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m24-deployed-cap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  const deployedLimit = 128 * 1024 * 1024;
  await truncate(path.join(vault, "attachments", "tiny.png"), deployedLimit);
  const selected = await fixtureManifest(vault, root);
  const plan = (maxAssetBytes) =>
    prepareVaultImportPlan({
      snapshot: vault,
      ...selected,
      maxAssetBytes,
    });
  const embed = (prepared) =>
    prepared.files.find(
      ({ sourcePath }) => sourcePath === "notes/Embed Note.md",
    ).attachmentRefs[0];
  const accepted = await plan(deployedLimit);
  assert.equal(accepted.contract.maxAssetBytes, deployedLimit);
  const managed = embed(accepted);
  assert.equal(managed.size, deployedLimit);
  assert.deepEqual(managed.delivery, { kind: "managed" });
  const held = embed(await plan(deployedLimit - 1));
  assert.equal(held.size, managed.size);
  assert.equal(held.sha256, managed.sha256);
  assert.deepEqual(held.delivery, {
    kind: "reference-only",
    reason: "asset-size-limit",
  });
});

test("preflight does not retain unselected Markdown", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-preflight-retain-"),
  );
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  await writeFile(path.join(vault, "malformed.md"), Buffer.from([0xff, 0xfe]));
  t.after(() => rm(root, { recursive: true, force: true }));

  const plan = await prepare(vault, root);
  const unselectedMarkdown = plan.files.find(
    ({ sourcePath }) => sourcePath === "malformed.md",
  );
  assert.equal(unselectedMarkdown.records.length, 0);
  assert.equal(unselectedMarkdown.rawMarkdown, null);
});

test("preflight rejects a mismatched manifest checksum and approved identity", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-preflight-contract-"),
  );
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = await fixtureManifest(vault, root);

  await preflightError(
    () =>
      prepareVaultImportPlan({
        snapshot: vault,
        ...selected,
        manifestChecksum: "0".repeat(64),
      }),
    "manifest-checksum-mismatch",
  );
  await preflightError(
    () =>
      prepareVaultImportPlan({
        snapshot: vault,
        ...selected,
        approvedSnapshot: {
          ...selected.approvedSnapshot,
          fingerprint: "0".repeat(64),
        },
      }),
    "approved-snapshot-mismatch",
  );
  await preflightError(
    () =>
      prepareVaultImportPlan({
        snapshot: vault,
        ...selected,
        approvedSnapshot: {
          ...selected.approvedSnapshot,
          path: fixture,
        },
      }),
    "approved-snapshot-path-mismatch",
  );
  await preflightError(
    () =>
      prepareVaultImportPlan({
        snapshot: vault,
        ...selected,
        maxRawPlanBytes: 1,
      }),
    "raw-plan-size-limit",
  );
  const oversizedManifest = Buffer.alloc(16 * 1024 * 1024 + 1, 32);
  await preflightError(
    () =>
      prepareVaultImportPlan({
        snapshot: vault,
        manifestBytes: oversizedManifest,
        manifestChecksum: checksum(oversizedManifest),
        approvedSnapshot: selected.approvedSnapshot,
      }),
    "manifest-size-limit",
  );
});

test("preflight rejects snapshot changes, path escapes and unintended hardlinks", async (t) => {
  const root = await mkdtemp(
    path.join(tmpdir(), "momentum-m26-preflight-safety-"),
  );
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const selected = await fixtureManifest(vault, root);
  await writeFile(
    path.join(vault, "notes", "Shared Source.md"),
    "changed fixture bytes\n",
  );
  await preflightError(
    () => prepareVaultImportPlan({ snapshot: vault, ...selected }),
    "snapshot-file-identity-changed",
  );

  const escapeManifest = JSON.parse(selected.manifestBytes);
  escapeManifest.source.files[0].path = "../outside.md";
  const escapeBytes = Buffer.from(JSON.stringify(escapeManifest));
  await preflightError(
    () =>
      prepareVaultImportPlan({
        snapshot: vault,
        manifestBytes: escapeBytes,
        manifestChecksum: checksum(escapeBytes),
        approvedSnapshot: selected.approvedSnapshot,
      }),
    "invalid-source-path",
  );

  const hardlinkRoot = path.join(root, "hardlink-vault");
  await cp(fixture, hardlinkRoot, { recursive: true });
  const hardlinkSource = path.join(hardlinkRoot, "notes", "Shared Source.md");
  await link(hardlinkSource, path.join(hardlinkRoot, ".cache", "linked.md"));
  const hardlinkSelected = await fixtureManifest(hardlinkRoot, root);
  await preflightError(
    () =>
      prepareVaultImportPlan({ snapshot: hardlinkRoot, ...hardlinkSelected }),
    "source-hardlink",
  );
});
