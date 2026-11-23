import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { publishMediaPortableProjection } from "../scripts/m24-media-portable-read.mjs";
import {
  IMPORTED_MEDIA_PROFILE_ID,
  MEDIA_PORTABLE_PROFILE_ID,
  makeMediaPortableProjection,
  validateMediaPortableProjection,
} from "../scripts/m24-media-portable-profile.mjs";
import { importedGalleryFixture } from "./m24-imported-media-fixture.mjs";

test("imported media preserves source order, authored evidence and later note edits", () => {
  const options = importedGalleryFixture();
  const projection = makeMediaPortableProjection(options);
  assert.equal(projection.manifest.profile.id, IMPORTED_MEDIA_PROFILE_ID);
  assert.deepEqual(
    projection.manifest.galleryOccurrences,
    options.galleryOccurrences,
  );
  assert.deepEqual(makeMediaPortableProjection(options), projection);
  const tampered = structuredClone(projection);
  tampered.manifest.galleryOccurrences[1].rawPipe = "fabricated caption";
  assert.throws(() => validateMediaPortableProjection(tampered), /fingerprint/);
  assert.equal(
    makeMediaPortableProjection({ ...options, galleryOccurrences: undefined })
      .manifest.profile.id,
    MEDIA_PORTABLE_PROFILE_ID,
  );
});

test("imported media rejects wrong note, missing links and occupied placeholder slots", () => {
  for (const patch of [
    { contentItemId: "00000000-0000-4000-8000-000000000090" },
    { sourceChecksumSha256: "b".repeat(64) },
    { status: "resolved", attachmentId: null },
    {
      status: "ambiguous",
      attachmentId: "00000000-0000-4000-8000-000000000020",
    },
  ]) {
    const options = importedGalleryFixture();
    Object.assign(options.galleryOccurrences[1], patch);
    assert.throws(
      () => makeMediaPortableProjection(options),
      /gallery occurrence/,
    );
  }
  const conflicting = importedGalleryFixture();
  conflicting.fixture.attachments[1].position = 1;
  assert.throws(
    () => makeMediaPortableProjection(conflicting),
    /placeholder conflicts/,
  );
});

test("an imported gallery may contain only unresolved placeholders", () => {
  const options = importedGalleryFixture({ onlyMissing: true });
  const projection = makeMediaPortableProjection(options);
  assert.equal(projection.manifest.profile.id, IMPORTED_MEDIA_PROFILE_ID);
  assert.deepEqual(projection.manifest.attachments, []);
  assert.equal(projection.manifest.galleryOccurrences[0].status, "unresolved");
  assert.throws(
    () =>
      makeMediaPortableProjection({
        ...options,
        galleryOccurrences: undefined,
      }),
    /requires an attachment/,
  );
});

test(
  "an all-placeholder imported media profile publishes with no binary files",
  { skip: process.platform !== "linux" },
  async (t) => {
    const options = importedGalleryFixture({ onlyMissing: true });
    const projection = makeMediaPortableProjection(options);
    const root = await mkdtemp(join(tmpdir(), "momentum-m24-placeholder-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const assetRoot = join(root, "assets");
    await mkdir(assetRoot, { mode: 0o700 });
    const out = join(root, "gallery");
    const exportGallery = () =>
      publishMediaPortableProjection(projection, {
        exportRoot: root,
        assetRoot,
        out,
      });
    const result = await exportGallery();
    assert.equal(result.profileId, IMPORTED_MEDIA_PROFILE_ID);
    assert.equal(result.attachmentCount, 0);
    const manifest = JSON.parse(
      await readFile(join(out, "manifest.json"), "utf8"),
    );
    assert.deepEqual(manifest, projection.manifest);
    assert.deepEqual(await readdir(join(out, "attachments")), []);
    await assert.rejects(
      exportGallery,
      (error) => error.code === "output_exists",
    );
  },
);
