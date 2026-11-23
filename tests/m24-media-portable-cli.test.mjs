import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSyntheticMediaFixture, sha256 } from "../scripts/m20-export.mjs";
import {
  mediaPortableGalleryFailureCode,
  parseMediaPortableGalleryArgs,
  publishMediaPortableProjection,
  readSelectedMediaGallery,
} from "../scripts/m24-media-portable-read.mjs";
import {
  makeMediaPortableProjection,
  validateMediaPortableProjection,
} from "../scripts/m24-media-portable-profile.mjs";

const GENERATED_AT = "2026-11-23T12:00:00.123456Z";

async function writeAssets(root, fixture) {
  const written = new Set();
  for (const attachment of fixture.attachments) {
    if (written.has(attachment.sha256)) continue;
    const directory = join(root, attachment.sha256.slice(0, 2));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, attachment.sha256), attachment.bytes, {
      flag: "wx",
      mode: 0o600,
    });
    written.add(attachment.sha256);
  }
}

function projectionFor(fixture) {
  return makeMediaPortableProjection({
    fixture,
    generatedAt: GENERATED_AT,
    sourceItemId: fixture.contentItems[0].id,
    attachmentVersions: Object.fromEntries(
      fixture.attachments.map((attachment, index) => [
        attachment.id,
        index + 4,
      ]),
    ),
  });
}

test(
  "M24 gallery publisher writes a named recovery manifest once and refuses overwrite",
  { skip: process.platform !== "linux" },
  async () => {
    const fixture = createSyntheticMediaFixture();
    const projection = projectionFor(fixture);
    const root = await mkdtemp(join(tmpdir(), "m24-media-cli-root-"));
    const assets = await mkdtemp(join(tmpdir(), "m24-media-cli-assets-"));
    const parent = join(root, "nested");
    const out = join(parent, "gallery");
    await mkdir(parent, { mode: 0o700 });
    await writeAssets(assets, fixture);
    try {
      const result = await publishMediaPortableProjection(projection, {
        exportRoot: root,
        out,
        assetRoot: assets,
      });
      assert.deepEqual(result, {
        profileId: "m24.media-portable.v1",
        profileVersion: 1,
        schemaVersion: 3,
        sourceItemId: fixture.contentItems[0].id,
        attachmentCount: fixture.attachments.length,
        recordsSha256: projection.recordsSha256,
      });
      const manifest = JSON.parse(
        await readFile(join(out, "manifest.json"), "utf8"),
      );
      const rows = (await readFile(join(out, "records.jsonl"), "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const recovered = validateMediaPortableProjection({
        manifest,
        rows,
        recordsSha256: manifest.recordsSha256,
        sourceItemId: fixture.contentItems[0].id,
      });
      assert.equal(recovered.manifest.profile.id, "m24.media-portable.v1");
      assert.deepEqual(
        recovered.manifest.attachments
          .slice()
          .sort((left, right) => left.position - right.position)
          .map((attachment) => [
            attachment.id,
            attachment.version,
            attachment.caption,
          ]),
        fixture.attachments.map((attachment, index) => [
          attachment.id,
          index + 4,
          attachment.caption,
        ]),
      );
      const before = await readFile(join(out, "manifest.json"));
      await assert.rejects(
        () =>
          publishMediaPortableProjection(projection, {
            exportRoot: root,
            out,
            assetRoot: assets,
          }),
        (error) => error.code === "output_exists",
      );
      assert.deepEqual(await readFile(join(out, "manifest.json")), before);
      assert.equal(
        sha256(
          await readFile(
            join(out, "attachments", fixture.attachments[0].sha256),
          ),
        ),
        fixture.attachments[0].sha256,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(assets, { recursive: true, force: true });
    }
  },
);

test(
  "M24 gallery CLI refuses outside output and symlinked assets before reading",
  { skip: process.platform !== "linux" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m24-media-cli-preflight-"));
    const noteId = createSyntheticMediaFixture().contentItems[0].id;
    const exports = join(root, "exports");
    const assets = join(root, "assets");
    const linkedAssets = join(root, "linked-assets");
    try {
      await mkdir(exports, { mode: 0o700 });
      await mkdir(assets, { mode: 0o700 });
      await symlink(assets, linkedAssets, "dir");
      const cli = fileURLToPath(
        new URL("../scripts/m24-media-portable-read.mjs", import.meta.url),
      );
      const result = spawnSync(
        process.execPath,
        [
          cli,
          "--note",
          noteId,
          "--export-root",
          exports,
          "--out",
          join(root, "outside"),
          "--asset-root",
          assets,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, DATABASE_URL: "invalid-before-preflight" },
          timeout: 10_000,
        },
      );
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.deepEqual(JSON.parse(result.stderr), {
        error: "output_outside_root",
      });
      assert.equal(result.stdout, "");
      await assert.rejects(
        () =>
          readSelectedMediaGallery(
            {
              begin: () =>
                assert.fail("media read must not open a database snapshot"),
            },
            noteId,
            { assetRoot: linkedAssets, generatedAt: GENERATED_AT },
          ),
        /symlink or junction is not portable/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("M24 gallery CLI bounds flags and redacts unknown failures", () => {
  const noteId = "00000000-0000-4000-8000-000000000001";
  assert.deepEqual(
    parseMediaPortableGalleryArgs([
      "--note",
      noteId,
      "--export-root",
      "C:\\private",
      "--out",
      "C:\\private\\gallery",
      "--asset-root",
      "C:\\assets",
      "--generated-at",
      GENERATED_AT,
    ]),
    {
      noteId,
      exportRoot: "C:\\private",
      out: "C:\\private\\gallery",
      assetRoot: "C:\\assets",
      generatedAt: GENERATED_AT,
    },
  );
  assert.throws(
    () => parseMediaPortableGalleryArgs(["--note", noteId, "--note", noteId]),
    (error) => error.code === "invalid_arguments",
  );
  assert.equal(
    mediaPortableGalleryFailureCode(new Error("C:\\private\\secret")),
    "media_portable_gallery_export_failed",
  );
});
