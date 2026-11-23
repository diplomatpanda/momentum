import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
  cp,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  exportSyntheticFixture,
  validateBundle,
} from "../scripts/m20-export.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function tempDirectory() {
  return mkdtemp(join(tmpdir(), "momentum-m20-"));
}

async function rewriteManifest(bundle, recordsBytes) {
  const path = join(bundle, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.recordsSha256 = digest(recordsBytes);
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function mutateRecords(bundle, mutate) {
  const path = join(bundle, "records.jsonl");
  const original = await readFile(path);
  const mutated = mutate(original);
  await writeFile(path, mutated);
  await rewriteManifest(bundle, mutated);
}

test("synthetic M20 export is deterministic, lossless, and database-free", async () => {
  const root = await tempDirectory();
  const first = join(root, "first");
  const second = join(root, "second");
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const firstResult = await exportSyntheticFixture(first, {
      generatedAt: "2026-01-04T03:04:05.123456Z",
    });
    const secondResult = await exportSyntheticFixture(second, {
      generatedAt: "2026-01-05T03:04:05.123456Z",
    });
    assert.deepEqual(firstResult.counts, {
      project: 1,
      content_item: 1,
      milestone: 1,
      quest: 1,
      source_link: 2,
      project_event: 2,
      companion: 1,
      attempt: 2,
      artifact: 2,
      attachment: 1,
    });
    assert.equal(
      await readFile(join(first, "records.jsonl"), "utf8"),
      await readFile(join(second, "records.jsonl"), "utf8"),
    );
    const firstManifest = JSON.parse(
      await readFile(join(first, "manifest.json"), "utf8"),
    );
    const secondManifest = JSON.parse(
      await readFile(join(second, "manifest.json"), "utf8"),
    );
    delete firstManifest.generatedAt;
    delete secondManifest.generatedAt;
    assert.deepEqual(firstManifest, secondManifest);

    const lines = (await readFile(join(first, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    const accepted = lines.find(
      (line) =>
        line.type === "attempt" && line.record.reviewState === "accepted",
    );
    const revision = lines.find(
      (line) =>
        line.type === "attempt" &&
        line.record.reviewState === "changes_requested",
    );
    const attachment = lines.find((line) => line.type === "attachment");
    assert.equal(accepted.record.previousRunId, revision.id);
    assert.equal(accepted.record.scope.unresolvedSources.length, 1);
    assert.equal(accepted.record.reviewDecisions[0].type, "accepted");
    assert.equal(
      attachment.record.sourceRefs.length,
      2,
      "one asset may be referenced repeatedly",
    );
  } finally {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    await rm(root, { recursive: true, force: true });
  }
});

test("validator rejects duplicate keys, noncanonical bytes, BOM, CRLF, and altered checksums", async () => {
  const root = await tempDirectory();
  try {
    const cases = [
      [
        "duplicate-key",
        (bytes) => {
          const text = bytes.toString("utf8");
          return Buffer.from(
            text.replace('"record":', '"id":"duplicate","record":"'),
            "utf8",
          );
        },
        /duplicate JSON key|records file checksum/,
      ],
      [
        "noncanonical",
        (bytes) =>
          Buffer.from(bytes.toString("utf8").replace("\n", " \n"), "utf8"),
        /noncanonical JSON record/,
      ],
      [
        "bom",
        (bytes) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]),
        /BOM/,
      ],
      [
        "crlf",
        (bytes) =>
          Buffer.from(bytes.toString("utf8").replaceAll("\n", "\r\n"), "utf8"),
        /LF line endings/,
      ],
      [
        "nonfinite",
        (bytes) =>
          Buffer.from(
            bytes
              .toString("utf8")
              .replace('"estimateMinutes":20', '"estimateMinutes":NaN'),
            "utf8",
          ),
        /invalid JSON value|records file checksum/,
      ],
      [
        "record-checksum",
        (bytes) =>
          Buffer.from(
            bytes
              .toString("utf8")
              .replace(
                /recordSha256":"[a-f0-9]{64}/,
                `recordSha256":"${"0".repeat(64)}`,
              ),
            "utf8",
          ),
        /checksum mismatch/,
      ],
    ];
    for (const [name, mutate, message] of cases) {
      const bundle = join(root, name);
      await exportSyntheticFixture(bundle);
      await mutateRecords(bundle, mutate);
      await assert.rejects(() => validateBundle(bundle), message);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("validator rejects unsafe attachment paths, changed bytes, and symlinks", async (t) => {
  const root = await tempDirectory();
  try {
    const unsafe = join(root, "unsafe");
    await exportSyntheticFixture(unsafe);
    const manifestPath = join(unsafe, "manifest.json");
    const manifestText = await readFile(manifestPath, "utf8");
    await writeFile(
      manifestPath,
      manifestText.replace(
        /attachments\/[a-f0-9]{64}/,
        "attachments/../escape",
      ),
      "utf8",
    );
    await assert.rejects(
      () => validateBundle(unsafe),
      /unsafe attachment path/,
    );

    const changed = join(root, "changed");
    await exportSyntheticFixture(changed);
    const changedManifest = JSON.parse(
      await readFile(join(changed, "manifest.json"), "utf8"),
    );
    const attachmentPath = join(changed, changedManifest.attachments[0].path);
    await writeFile(attachmentPath, Buffer.from("changed bytes\n", "utf8"));
    await assert.rejects(
      () => validateBundle(changed),
      /attachment bytes checksum mismatch/,
    );

    const symlinkBundle = join(root, "symlink");
    await exportSyntheticFixture(symlinkBundle);
    const symlinkManifest = JSON.parse(
      await readFile(join(symlinkBundle, "manifest.json"), "utf8"),
    );
    const symlinkPath = join(
      symlinkBundle,
      symlinkManifest.attachments[0].path,
    );
    const outside = join(root, "outside.bin");
    await writeFile(outside, Buffer.from("outside\n", "utf8"));
    await rm(symlinkPath);
    try {
      await symlink(outside, symlinkPath);
    } catch (error) {
      if (
        process.platform === "win32" &&
        ["EPERM", "EACCES"].includes(error?.code)
      ) {
        t.diagnostic("symlink creation is unavailable on this Windows host");
        return;
      }
      throw error;
    }
    await assert.rejects(
      () => validateBundle(symlinkBundle),
      /regular non-symlink/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
