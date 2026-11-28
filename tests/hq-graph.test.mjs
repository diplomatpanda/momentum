import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  HQ_GRAPH_MIGRATION_FORMAT,
  approveHqGraphMigrationPlan,
  buildHqGraphMigrationPlan,
  publishHqAsset,
  validateHqGraphPlan,
} from "../scripts/vault/hq-graph.mjs";
import { approveHqMigrationPlan } from "../scripts/vault/hq-apply.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");

test("HQ graph plan preserves authored links, unresolved candidates, and repeated gallery order", () => {
  const note = Buffer.from(
    "# Source\n[[Missing]]\n![[img.png]]\n![[img.png]]\n",
  );
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const sourceChecksum = digest(note);
  const imageChecksum = digest(image);
  const canonical = approveHqMigrationPlan({
    format: "momentum-hq-migration-v1",
    version: 1,
    status: "preview",
    writerAuthorized: false,
    batchId: "11111111-1111-4111-8111-111111111111",
    contract: {
      sourceFingerprint: "a".repeat(64),
      manifestChecksum: "b".repeat(64),
      planChecksum: "0".repeat(64),
      batchId: "11111111-1111-4111-8111-111111111111",
    },
    entries: [
      {
        sourceKey: "note:source",
        sourcePath: "Source.md",
        sourceChecksum,
        entryKind: "note",
        mapping: { title: "Source" },
      },
    ],
  });
  const preview = {
    format: "momentum-hq-migration-preview-v1",
    source: { fingerprint: "c".repeat(64) },
    sourceFiles: [
      { path: "Source.md", sha256: sourceChecksum, size: note.length },
      { path: "img.png", sha256: imageChecksum, size: image.length },
    ],
    notes: [{ key: "note:source", path: "Source.md" }],
    dryRunEvidence: {
      relationships: [
        {
          sourceKey: "note:path:source.md",
          sourceChecksum,
          occurrenceLocator: "line:2:0",
          rawReference: "[[Missing]]",
          rawTarget: "Missing",
          relationType: "link",
          status: "unresolved",
          anchorStatus: "none",
          candidates: ["note:missing"],
        },
      ],
      attachments: [0, 1].map((position) => ({
        sourceKey: "note:path:source.md",
        sourceChecksum,
        occurrenceLocator: `line:${position + 3}:0`,
        rawReference: "![[img.png]]",
        rawTarget: "img.png",
        sourcePath: "img.png",
        position,
        status: "hashed",
        sha256: imageChecksum,
        size: image.length,
        caption: position ? "second" : "first",
      })),
    },
  };
  const plan = approveHqGraphMigrationPlan(
    buildHqGraphMigrationPlan(preview, {
      batchId: "22222222-2222-4222-8222-222222222222",
      canonicalPlan: canonical,
    }),
  );
  assert.equal(plan.format, HQ_GRAPH_MIGRATION_FORMAT);
  assert.doesNotThrow(() => validateHqGraphPlan(plan));
  const relations = plan.entries.filter(
    (entry) => entry.entryKind === "relation",
  );
  const galleries = plan.entries.filter(
    (entry) => entry.entryKind === "gallery",
  );
  const attachments = plan.entries.filter(
    (entry) => entry.entryKind === "attachment",
  );
  assert.equal(relations.length, 1);
  assert.deepEqual(relations[0].mapping.candidateSourceKeys, ["note:missing"]);
  assert.equal(relations[0].mapping.targetStatus, "unresolved");
  assert.equal(galleries.length, 2);
  assert.equal(attachments.length, 2);
  assert.deepEqual(
    galleries.map((entry) => entry.mapping.sourcePosition),
    [0, 1],
  );
  assert.deepEqual(
    galleries.map((entry) => entry.mapping.caption),
    ["first", "second"],
  );
  assert.notEqual(attachments[0].destinationId, attachments[1].destinationId);
  assert.equal(attachments[0].mapping.blobChecksum, imageChecksum);
});

test("held graph sources and targets never become canonical destinations", () => {
  const safe = Buffer.from("Safe note\n[[Held]]\n");
  const held = Buffer.from("Sensitive note\n[[Safe]]\n");
  const safeChecksum = digest(safe);
  const heldChecksum = digest(held);
  const canonical = approveHqMigrationPlan({
    format: "momentum-hq-migration-v1",
    version: 1,
    status: "preview",
    writerAuthorized: false,
    batchId: "33333333-3333-4333-8333-333333333333",
    contract: {
      sourceFingerprint: "a".repeat(64),
      manifestChecksum: "b".repeat(64),
      planChecksum: "0".repeat(64),
      batchId: "33333333-3333-4333-8333-333333333333",
    },
    entries: [
      {
        sourceKey: "note:safe",
        sourcePath: "Safe.md",
        sourceChecksum: safeChecksum,
        entryKind: "note",
        mapping: { title: "Safe" },
      },
      {
        sourceKey: "note:held",
        sourcePath: "Credentials/Held.md",
        sourceChecksum: heldChecksum,
        entryKind: "note",
        decision: "unresolved",
        mapping: { sensitiveHold: true },
      },
    ],
  });
  const preview = {
    format: "momentum-hq-migration-preview-v1",
    source: { fingerprint: "c".repeat(64) },
    sourceFiles: [
      { path: "Safe.md", sha256: safeChecksum, size: safe.length },
      { path: "Credentials/Held.md", sha256: heldChecksum, size: held.length },
    ],
    notes: [
      { key: "note:safe", path: "Safe.md" },
      { key: "note:held", path: "Credentials/Held.md", sensitiveReview: true },
    ],
    dryRunEvidence: {
      relationships: [
        {
          sourceKey: "note:path:Credentials/held.md",
          sourceChecksum: heldChecksum,
          occurrenceLocator: "line:2:0",
          rawReference: "[[Safe]]",
          rawTarget: "Safe",
          relationType: "link",
          status: "resolved",
          anchorStatus: "none",
          candidates: ["note:path:safe.md"],
          candidatePaths: ["Safe.md"],
        },
        {
          sourceKey: "note:path:safe.md",
          sourceChecksum: safeChecksum,
          occurrenceLocator: "line:2:0",
          rawReference: "[[Held]]",
          rawTarget: "Held",
          relationType: "link",
          status: "resolved",
          anchorStatus: "none",
          candidates: ["note:path:Credentials/held.md"],
          candidatePaths: ["Credentials/Held.md"],
        },
      ],
      attachments: [],
    },
  };
  const plan = buildHqGraphMigrationPlan(preview, {
    batchId: "44444444-4444-4444-8444-444444444444",
    canonicalPlan: canonical,
  });
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].sourcePath, "Safe.md");
  assert.equal(plan.entries[0].mapping.targetStatus, "unresolved");
  assert.equal(plan.entries[0].mapping.targetItemId, null);
  assert.deepEqual(plan.entries[0].mapping.candidateSourceKeys, [
    "note:path:Credentials/held.md",
  ]);
});

test("managed HQ asset publication is content-addressed, concurrent, and symlink-safe", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-hq-asset-"));
  const symlinkRoot = await mkdtemp(
    path.join(os.tmpdir(), "momentum-hq-asset-link-"),
  );
  const outside = await mkdtemp(
    path.join(os.tmpdir(), "momentum-hq-asset-outside-"),
  );
  const bytes = Buffer.from("verified asset bytes");
  const checksum = digest(bytes);
  try {
    await Promise.all(
      Array.from({ length: 4 }, () => publishHqAsset(root, checksum, bytes)),
    );
    const published = path.join(root, checksum.slice(0, 2), checksum);
    assert.deepEqual(await readFile(published), bytes);
    await assert.rejects(
      () => publishHqAsset(root, checksum, Buffer.from("different bytes")),
      /asset-checksum-mismatch/,
    );
    const bucket = path.join(symlinkRoot, checksum.slice(0, 2));
    await symlink(outside, bucket, "junction");
    await assert.rejects(
      () => publishHqAsset(symlinkRoot, checksum, bytes),
      (error) => error.code === "asset-path-symlink",
    );
    await assert.rejects(() => readFile(path.join(outside, checksum)));
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES") return;
    throw error;
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(symlinkRoot, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
