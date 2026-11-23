import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";
import { prepareVaultImportPlan } from "../scripts/vault/preflight.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const fixture = path.join(repo, "tests", "fixtures", "vault-inventory");
const pilot = path.join(repo, "docs", "vault-audit", "pilot.json");
const cli = path.join(repo, "scripts", "vault", "dry-run.mjs");

async function run(vault, root, name, prior = null) {
  const privateOutput = path.join(root, `${name}-private.json`);
  const portableOutput = path.join(root, `${name}-portable.json`);
  const args = [
    cli,
    "--snapshot",
    vault,
    "--pilot",
    pilot,
    "--private-output",
    privateOutput,
    "--portable-output",
    portableOutput,
  ];
  if (prior) args.push("--prior-manifest", prior);
  execFileSync(process.execPath, args, { cwd: repo, stdio: "pipe" });
  return {
    privateOutput,
    privateReport: JSON.parse(await readFile(privateOutput, "utf8")),
  };
}

test("M24 embeds retain order, raw pipe fields, explicit Markdown metadata, and safe widths", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m24-embed-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  await writeFile(
    path.join(vault, "Gallery.md"),
    [
      "---",
      "id: gallery-note",
      "---",
      "![[attachments/tiny.png|First frame]]",
      "![[attachments/tiny.png|100]]",
      "![[attachments/tiny.png|100x200]]",
      "![[attachments/tiny.png|99999]]",
      '![Alt text](<attachments/tiny.png> "Explicit caption")',
      "![[attachments/missing.heic|Unclassified pipe]]",
      "",
    ].join("\n"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const { privateReport } = await run(vault, root, "first");
  const sourceKey = "note:id:gallery-note";
  const attachments = privateReport.attachments.filter(
    ({ sourceKey: key }) => key === sourceKey,
  );
  assert.equal(attachments.length, 6);
  assert.deepEqual(
    attachments.map(
      ({ position, rawPipe, displayWidthPx, altText, caption, status }) => ({
        position,
        rawPipe,
        displayWidthPx,
        altText,
        caption,
        status,
      }),
    ),
    [
      {
        position: 1,
        rawPipe: "First frame",
        displayWidthPx: null,
        altText: null,
        caption: null,
        status: "hashed",
      },
      {
        position: 2,
        rawPipe: "100",
        displayWidthPx: 100,
        altText: null,
        caption: null,
        status: "hashed",
      },
      {
        position: 3,
        rawPipe: "100x200",
        displayWidthPx: null,
        altText: null,
        caption: null,
        status: "hashed",
      },
      {
        position: 4,
        rawPipe: "99999",
        displayWidthPx: null,
        altText: null,
        caption: null,
        status: "hashed",
      },
      {
        position: 5,
        rawPipe: null,
        displayWidthPx: null,
        altText: "Alt text",
        caption: "Explicit caption",
        status: "hashed",
      },
      {
        position: 6,
        rawPipe: "Unclassified pipe",
        displayWidthPx: null,
        altText: null,
        caption: null,
        status: "unresolved",
      },
    ],
  );
  assert.ok(
    attachments.every(({ sourceChecksum }) =>
      /^[a-f0-9]{64}$/.test(sourceChecksum),
    ),
  );
  assert.ok(
    attachments.slice(0, 5).every(({ sha256, size }) => sha256 && size > 0),
  );
  assert.equal(attachments[5].sha256, null);
  assert.equal(attachments[5].size, null);
});

test("replay proposals are occurrence-scoped, bounded, and fail closed for changed or ambiguous assets", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m24-reconcile-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  await writeFile(
    path.join(vault, "Gallery.md"),
    "---\nid: gallery-note\n---\n![[attachments/tiny.png]]\n![[attachments/tiny.png]]\n![[attachments/missing.heic]]\n",
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const first = await run(vault, root, "first");
  const replay = await run(vault, root, "replay", first.privateOutput);
  const replayUnchanged =
    replay.privateReport.replacementProposals.unchanged.filter(
      ({ sourceKey }) => sourceKey === "note:id:gallery-note",
    );
  assert.equal(
    replay.privateReport.replacementProposals.replacements.filter(
      ({ sourceKey }) => sourceKey === "note:id:gallery-note",
    ).length,
    0,
  );
  assert.equal(
    replay.privateReport.replacementProposals.review.filter(
      ({ sourceKey }) => sourceKey === "note:id:gallery-note",
    ).length,
    0,
  );
  assert.equal(replayUnchanged.length, 3);
  assert.equal(replayUnchanged[0].sourceKey, "note:id:gallery-note");
  assert.notEqual(
    replayUnchanged[0].occurrenceLocator,
    replayUnchanged[1].occurrenceLocator,
  );

  await writeFile(
    path.join(vault, "attachments", "tiny.png"),
    Buffer.from("changed fixture bytes"),
  );
  const changed = await run(vault, root, "changed", first.privateOutput);
  const replacements =
    changed.privateReport.replacementProposals.replacements.filter(
      ({ sourceKey }) => sourceKey === "note:id:gallery-note",
    );
  assert.equal(replacements.length, 2);
  assert.equal(
    changed.privateReport.replacementProposals.review.filter(
      ({ sourceKey }) => sourceKey === "note:id:gallery-note",
    ).length,
    0,
  );
  assert.ok(
    replacements.every(
      ({ reason, status, previousSha256, sha256 }) =>
        reason === "changed-checksum" &&
        status === "replacement-proposed" &&
        previousSha256 &&
        sha256 &&
        previousSha256 !== sha256,
    ),
  );

  const manifestBytes = await readFile(changed.privateOutput);
  const manifest = JSON.parse(manifestBytes);
  const tampered = structuredClone(manifest);
  tampered.attachments.find(({ status }) => status === "hashed").sha256 =
    "0".repeat(64);
  const tamperedBytes = Buffer.from(JSON.stringify(tampered, null, 2) + "\n");
  await assert.rejects(
    () =>
      prepareVaultImportPlan({
        snapshot: vault,
        manifestBytes: tamperedBytes,
        manifestChecksum: createHash("sha256")
          .update(tamperedBytes)
          .digest("hex"),
        approvedSnapshot: {
          fingerprint: manifest.source.fingerprint,
          files: manifest.source.files,
          exclusions: manifest.source.exclusions,
        },
      }),
    /attachment-checksum-mismatch/,
  );
  const plan = await prepareVaultImportPlan({
    snapshot: vault,
    manifestBytes,
    manifestChecksum: createHash("sha256").update(manifestBytes).digest("hex"),
    approvedSnapshot: {
      fingerprint: manifest.source.fingerprint,
      files: manifest.source.files,
      exclusions: manifest.source.exclusions,
    },
  });
  assert.deepEqual(plan.replacementProposals, manifest.replacementProposals);
});

test("schema-v1 manifests without M24 additive fields remain readable", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "momentum-m24-v1-compat-"));
  const vault = path.join(root, "vault");
  await cp(fixture, vault, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const current = await run(vault, root, "current");
  const legacy = JSON.parse(await readFile(current.privateOutput, "utf8"));
  delete legacy.replacementProposals;
  for (const attachment of legacy.attachments) {
    delete attachment.position;
    delete attachment.rawPipe;
    delete attachment.altText;
    delete attachment.caption;
    delete attachment.displayWidthPx;
  }
  const manifestBytes = Buffer.from(JSON.stringify(legacy, null, 2) + "\n");
  const plan = await prepareVaultImportPlan({
    snapshot: vault,
    manifestBytes,
    manifestChecksum: createHash("sha256").update(manifestBytes).digest("hex"),
    approvedSnapshot: {
      fingerprint: legacy.source.fingerprint,
      files: legacy.source.files,
      exclusions: legacy.source.exclusions,
    },
  });
  assert.equal(plan.contract.schemaVersion, 1);
  assert.equal(plan.files.length, legacy.source.files.length);
  assert.deepEqual(plan.replacementProposals, {
    unchanged: [],
    replacements: [],
    review: [],
    truncated: false,
  });
});
