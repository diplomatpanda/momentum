import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  GALLERY_OCCURRENCE_MIGRATION,
  readGalleryOccurrenceRows,
} from "../scripts/m24-gallery-occurrence-storage.mjs";
import { sha256 } from "../scripts/m20-export.mjs";
import { readSelectedProjectGraph } from "../scripts/m20-project-export-read.mjs";
import { makeMediaPortableProjection } from "../scripts/m24-media-portable-profile.mjs";
import { readSelectedMediaGallery } from "../scripts/m24-media-portable-read.mjs";
import { restoreMediaPortableToDisposable } from "../scripts/m24-media-portable-restore.mjs";
import { importedGalleryFixture } from "./m24-imported-media-fixture.mjs";

async function applyHeldMigration(sql) {
  const applied =
    await sql`SELECT id FROM schema_migrations WHERE id=${GALLERY_OCCURRENCE_MIGRATION}`;
  if (applied.length) return;
  const source = await readFile(
    new URL(
      `../migrations/held/${GALLERY_OCCURRENCE_MIGRATION}.sql`,
      import.meta.url,
    ),
    "utf8",
  );
  await sql.begin(async (tx) => {
    await tx.unsafe(source);
    await tx`INSERT INTO schema_migrations (id) VALUES (${GALLERY_OCCURRENCE_MIGRATION})`;
  });

  test(
    "M24 all-placeholder recovery needs no asset bytes and remains reachable only through the named profile",
    { skip: !process.env.TEST_DATABASE_URL },
    async () => {
      const { withDisposableDatabase } =
        await import("./disposable-database.mjs");
      const input = importedGalleryFixture({ onlyMissing: true });
      const projection = makeMediaPortableProjection(input);
      const assetRoot = await mkdtemp(join(tmpdir(), "momentum-m24-no-bytes-"));
      try {
        await withDisposableDatabase(
          "momentum_m20_m24_empty",
          async ({ sql, restoreSandbox }) => {
            await applyHeldMigration(sql);
            const restore = () =>
              restoreMediaPortableToDisposable({
                sandbox: restoreSandbox,
                projection,
                attachments: [],
                assetRoot,
              });
            const initial = await restore();
            assert.equal(initial.restoredGalleryOccurrences, 1);
            assert.equal(initial.restoredMedia, 0);
            const actual = await readSelectedMediaGallery(
              sql,
              input.sourceItemId,
              { assetRoot, generatedAt: input.generatedAt },
            );
            assert.deepEqual(
              actual.manifest.galleryOccurrences,
              projection.manifest.galleryOccurrences,
            );
            assert.equal((await restore()).mode, "replay");

            const projectId = randomUUID();
            await sql`INSERT INTO projects (id, request_id, name, created_at, updated_at) VALUES (${projectId}, ${randomUUID()}, 'Disposable gallery export project', now(), now())`;
            const unrelated = await readSelectedProjectGraph(sql, projectId, {
              generatedAt: input.generatedAt,
            });
            assert.equal(unrelated.manifest.recordCounts.project, 1);
            await sql`INSERT INTO project_library_items(project_id, item_id) VALUES (${projectId}, ${input.sourceItemId})`;
            await assert.rejects(
              () =>
                readSelectedProjectGraph(sql, projectId, {
                  generatedAt: input.generatedAt,
                }),
              (error) => error.details?.family === "gallery_occurrences",
            );
          },
        );
      } finally {
        await rm(assetRoot, { recursive: true, force: true });
      }
    },
  );
}

test(
  "M24 imported gallery restores ordered placeholders, versions and checksums to a clean database",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const input = importedGalleryFixture();
    const projection = makeMediaPortableProjection(input);
    const assetRoot = await mkdtemp(join(tmpdir(), "momentum-m24-imported-"));
    try {
      await withDisposableDatabase(
        "momentum_m20_m24_imported",
        async ({ sql, restoreSandbox }) => {
          const restore = (attachments = input.fixture.attachments) =>
            restoreMediaPortableToDisposable({
              sandbox: restoreSandbox,
              projection,
              attachments,
              assetRoot,
            });
          await applyHeldMigration(sql);
          await assert.rejects(
            () => restore(input.fixture.attachments.slice(1)),
            /bytes do not match profile/,
          );
          const [before] =
            await sql`SELECT count(*)::integer AS count FROM content_item_gallery_occurrences`;
          assert.equal(before.count, 0);
          const result = await restore();
          assert.equal(result.mode, "restored");
          assert.equal(
            result.restoredGalleryOccurrences,
            input.galleryOccurrences.length,
          );
          assert.deepEqual(
            await readGalleryOccurrenceRows(sql, input.sourceItemId),
            input.galleryOccurrences,
          );
          const reExport = await readSelectedMediaGallery(
            sql,
            input.sourceItemId,
            { assetRoot, generatedAt: input.generatedAt },
          );
          assert.deepEqual(
            reExport.manifest.galleryOccurrences,
            projection.manifest.galleryOccurrences,
          );
          const [stored] =
            await sql`SELECT count(*)::integer AS count FROM content_asset_blobs`;
          assert.equal(stored.count, 2);
          const attachment = input.fixture.attachments[0];
          const bytes = await readFile(
            join(assetRoot, attachment.sha256.slice(0, 2), attachment.sha256),
          );
          assert.equal(sha256(bytes), attachment.sha256);
          assert.equal((await restore()).mode, "replay");
          await sql`UPDATE content_item_gallery_occurrences SET raw_pipe='later owner evidence' WHERE content_item_id=${input.sourceItemId} AND source_position=1`;
          await assert.rejects(restore, /gallery occurrence mismatch/);
          const [changed] =
            await sql`SELECT raw_pipe FROM content_item_gallery_occurrences WHERE source_position=1`;
          assert.equal(changed.raw_pipe, "later owner evidence");
        },
      );
    } finally {
      await rm(assetRoot, { recursive: true, force: true });
    }
  },
);
