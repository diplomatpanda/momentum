import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSyntheticMediaFixture, sha256 } from "../scripts/m20-export.mjs";
import { makeMediaPortableProjection } from "../scripts/m24-media-portable-profile.mjs";
import { restoreMediaPortableToDisposable } from "../scripts/m24-media-portable-restore.mjs";

const GENERATED_AT = "2026-11-23T12:00:00.123456Z";

function profileFor(fixture) {
  return makeMediaPortableProjection({
    fixture,
    generatedAt: GENERATED_AT,
    sourceItemId: fixture.contentItems[0].id,
    attachmentVersions: Object.fromEntries(
      fixture.attachments.map((attachment, index) => [
        attachment.id,
        index + 2,
      ]),
    ),
  });
}

async function makeAssetRoot() {
  return mkdtemp(join(tmpdir(), "momentum-m24-media-assets-"));
}

test(
  "M24 named media profile restores versioned attachments and replays exactly",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const fixture = createSyntheticMediaFixture();
    const projection = profileFor(fixture);
    const assetRoot = await makeAssetRoot();
    try {
      await withDisposableDatabase(
        "momentum_m20_m24_media_restore",
        async (database) => {
          const first = await restoreMediaPortableToDisposable({
            sandbox: database.restoreSandbox,
            projection,
            attachments: fixture.attachments,
            assetRoot,
          });
          assert.equal(first.mode, "restored");
          assert.equal(first.restoredMedia, fixture.attachments.length);

          const rows = await database.sql`
            SELECT id,content_item_id,source_key,position,caption,version,
              checksum_sha256
            FROM content_item_attachments
            ORDER BY position
          `;
          assert.deepEqual(
            Array.from(rows),
            fixture.attachments.map((attachment, index) => ({
              id: attachment.id,
              content_item_id: fixture.contentItems[0].id,
              source_key: attachment.sourceKey,
              position: attachment.position,
              caption: attachment.caption,
              version: index + 2,
              checksum_sha256: attachment.sha256,
            })),
          );

          const replay = await restoreMediaPortableToDisposable({
            sandbox: database.restoreSandbox,
            projection,
            attachments: fixture.attachments,
            assetRoot,
          });
          assert.equal(replay.mode, "replay");
          assert.equal(replay.restoredMedia, fixture.attachments.length);
        },
      );
    } finally {
      await rm(assetRoot, { recursive: true, force: true });
    }
  },
);

test(
  "M24 named media profile rejects stale row and published-byte drift before changes",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const fixture = createSyntheticMediaFixture();
    const projection = profileFor(fixture);
    const assetRoot = await makeAssetRoot();
    const firstAttachment = fixture.attachments[0];
    const assetPath = join(
      assetRoot,
      firstAttachment.sha256.slice(0, 2),
      firstAttachment.sha256,
    );
    try {
      await withDisposableDatabase(
        "momentum_m20_m24_media_stale",
        async (database) => {
          await restoreMediaPortableToDisposable({
            sandbox: database.restoreSandbox,
            projection,
            attachments: fixture.attachments,
            assetRoot,
          });
          const before = await database.sql`
            SELECT id,position,caption,version,checksum_sha256
            FROM content_item_attachments
            ORDER BY position
          `;

          await database.sql`
            UPDATE content_item_attachments
            SET version = version + 1
            WHERE id = ${firstAttachment.id}
          `;
          await assert.rejects(
            restoreMediaPortableToDisposable({
              sandbox: database.restoreSandbox,
              projection,
              attachments: fixture.attachments,
              assetRoot,
            }),
            /media attachment or blob mismatch/i,
          );
          const afterVersionDrift = await database.sql`
            SELECT id,position,caption,version,checksum_sha256
            FROM content_item_attachments
            ORDER BY position
          `;
          assert.equal(afterVersionDrift.length, before.length);
          assert.equal(afterVersionDrift[0].version, before[0].version + 1);
          assert.equal(
            sha256(await readFile(assetPath)),
            firstAttachment.sha256,
          );

          await database.sql`
            UPDATE content_item_attachments
            SET version = ${before[0].version}
            WHERE id = ${firstAttachment.id}
          `;
          await writeFile(assetPath, Buffer.from("stale published bytes"));
          await assert.rejects(
            restoreMediaPortableToDisposable({
              sandbox: database.restoreSandbox,
              projection,
              attachments: fixture.attachments,
              assetRoot,
            }),
            /managed asset checksum mismatch/i,
          );
          const afterByteDrift = await database.sql`
            SELECT id,position,caption,version,checksum_sha256
            FROM content_item_attachments
            ORDER BY position
          `;
          assert.deepEqual(Array.from(afterByteDrift), Array.from(before));
        },
      );
    } finally {
      await rm(assetRoot, { recursive: true, force: true });
    }
  },
);
