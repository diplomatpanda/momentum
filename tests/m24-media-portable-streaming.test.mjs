import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  canonicalJson,
  copyFileVerified,
  createSyntheticMediaFixture,
  sha256,
} from "../scripts/m20-export.mjs";
import { makeMediaPortableProjection } from "../scripts/m24-media-portable-profile.mjs";
import { validateMediaPortableBundle } from "../scripts/m24-media-portable-restore.mjs";

test("streamed copy verifies independently and removes only its own partial", async () => {
  const root = await mkdtemp(join(tmpdir(), "momentum-stream-copy-"));
  const source = join(root, "source.bin");
  const target = join(root, "target.bin");
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 17, 0x5a);
  try {
    await writeFile(source, bytes, { flag: "wx" });
    const result = await copyFileVerified(source, target, {
      expectedSha256: sha256(bytes),
      expectedSize: bytes.length,
    });
    assert.deepEqual(result, { size: bytes.length, sha256: sha256(bytes) });
    assert.deepEqual(await readFile(target), bytes);
    await assert.rejects(
      () =>
        copyFileVerified(source, join(root, "bad.bin"), {
          expectedSha256: "0".repeat(64),
          expectedSize: bytes.length,
        }),
      /checksum/i,
    );
    await assert.rejects(() => readFile(join(root, "bad.bin")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("file-backed M24 validation streams records and declared attachment bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "momentum-m24-file-bundle-"));
  try {
    const fixture = createSyntheticMediaFixture();
    const projection = makeMediaPortableProjection({
      fixture,
      generatedAt: "2026-11-23T12:00:00.123456Z",
      sourceItemId: fixture.contentItems[0].id,
      attachmentVersions: Object.fromEntries(
        fixture.attachments.map((attachment, index) => [
          attachment.id,
          index + 1,
        ]),
      ),
    });
    await mkdir(join(root, "attachments"), { mode: 0o700 });
    await writeFile(
      join(root, "records.jsonl"),
      `${projection.rows.map((row) => canonicalJson(row)).join("\n")}\n`,
      { flag: "wx" },
    );
    const written = new Set();
    for (const attachment of projection.manifest.attachments) {
      if (written.has(attachment.sha256)) continue;
      written.add(attachment.sha256);
      const fixtureAttachment = fixture.attachments.find(
        (candidate) => candidate.sha256 === attachment.sha256,
      );
      await writeFile(join(root, attachment.path), fixtureAttachment.bytes, {
        flag: "wx",
      });
    }
    await writeFile(
      join(root, "manifest.json"),
      `${JSON.stringify(projection.manifest, null, 2)}\n`,
      { flag: "wx" },
    );
    await writeFile(join(root, "unexpected.txt"), "nope", { flag: "wx" });
    await assert.rejects(
      () => validateMediaPortableBundle(root),
      /unlisted root entry/i,
    );
    await rm(join(root, "unexpected.txt"));
    const validated = await validateMediaPortableBundle(root);
    assert.equal(validated.manifest.profile.id, "m24.media-portable.v1");
    const first = projection.manifest.attachments[0];
    await writeFile(join(root, first.path), Buffer.from("corrupt"));
    await assert.rejects(
      () => validateMediaPortableBundle(root),
      /checksum|size/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
