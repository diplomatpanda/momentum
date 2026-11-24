import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSyntheticMediaFixture, sha256 } from "../scripts/m20-export.mjs";
import { readSelectedMediaGallery } from "../scripts/m24-media-portable-read.mjs";
import { restoreMediaPortableToDisposable } from "../scripts/m24-media-portable-restore.mjs";

const GENERATED_AT = "2026-11-23T12:00:00.123456Z";

async function assetRootForFixture(fixture) {
  const root = await mkdtemp(join(tmpdir(), "momentum-m24-media-read-"));
  const written = new Set();
  for (const attachment of fixture.attachments) {
    const checksum = sha256(attachment.bytes);
    assert.equal(checksum, attachment.sha256);
    if (written.has(checksum)) continue;
    const directory = join(root, checksum.slice(0, 2));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, checksum), attachment.bytes, {
      flag: "wx",
      mode: 0o600,
    });
    written.add(checksum);
  }
  return root;
}

async function seedGallery(sql, fixture) {
  const item = fixture.contentItems[0];
  await sql`
    INSERT INTO content_items
      (id, owner_key, request_id, kind, title, body, original_url, user_comment,
       original_body, original_user_comment, tags, status, captured_at, archived_at,
       created_at, updated_at, version)
    VALUES
      (${item.id}, 'local', ${item.requestId}, ${item.kind}, ${item.title}, ${item.body},
       ${item.originalUrl}, ${item.userComment}, ${item.originalBody},
       ${item.originalUserComment}, ${item.tags}, ${item.status},
       ${item.capturedAt}::text::timestamptz, ${item.archivedAt}::text::timestamptz,
       ${item.createdAt}::text::timestamptz, ${item.updatedAt}::text::timestamptz,
       ${item.version})
  `;
  const versions = new Map(
    fixture.attachments.map((attachment, index) => [attachment.id, index + 4]),
  );
  const unique = new Set();
  for (const attachment of fixture.attachments) {
    if (!unique.has(attachment.sha256)) {
      await sql`
        INSERT INTO content_asset_blobs
          (owner_key, checksum_sha256, byte_size, state, staging_name, published_at)
        VALUES ('local', ${attachment.sha256}, ${attachment.bytes.byteLength},
                'published', NULL, now())
      `;
      unique.add(attachment.sha256);
    }
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         source_media_type, detected_media_type, checksum_sha256, byte_size,
         position, caption, version)
      VALUES
        (${attachment.id}, 'local', ${item.id}, ${attachment.sourceKey},
         ${attachment.originalReference}, ${attachment.sourceMediaType},
         ${attachment.detectedMediaType}, ${attachment.sha256},
         ${attachment.bytes.byteLength}, ${attachment.position},
         ${attachment.caption}, ${versions.get(attachment.id)})
    `;
  }
}

test(
  "M24 named media read round-trips an edited owner-local gallery",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const fixture = createSyntheticMediaFixture();
    const sourceAssets = await assetRootForFixture(fixture);
    const destinationAssets = await mkdtemp(
      join(tmpdir(), "momentum-m24-media-destination-"),
    );
    try {
      await withDisposableDatabase(
        "momentum_m20_m24_read_src",
        async (source) => {
          await seedGallery(source.sql, fixture);
          const projection = await readSelectedMediaGallery(
            source.sql,
            fixture.contentItems[0].id,
            { assetRoot: sourceAssets, generatedAt: GENERATED_AT },
          );
          if (process.platform === "linux") {
            const outsideRoot = await mkdtemp(
              join(tmpdir(), "momentum-m24-escaped-shard-"),
            );
            try {
              const shard = fixture.attachments[0].sha256.slice(0, 2);
              await symlink(
                join(sourceAssets, shard),
                join(outsideRoot, shard),
                "dir",
              );
              await assert.rejects(
                () =>
                  readSelectedMediaGallery(
                    source.sql,
                    fixture.contentItems[0].id,
                    { assetRoot: outsideRoot, generatedAt: GENERATED_AT },
                  ),
                /symlink or junction is not portable/,
              );
            } finally {
              await rm(outsideRoot, { recursive: true, force: true });
            }
          }
          const orderedAttachments = projection.manifest.attachments
            .slice()
            .sort((left, right) => left.position - right.position);
          assert.deepEqual(
            orderedAttachments.map((attachment) => ({
              id: attachment.id,
              version: attachment.version,
              position: attachment.position,
              caption: attachment.caption,
              checksum: attachment.sha256,
            })),
            fixture.attachments.map((attachment, index) => ({
              id: attachment.id,
              version: index + 4,
              position: attachment.position,
              caption: attachment.caption,
              checksum: attachment.sha256,
            })),
          );

          await withDisposableDatabase(
            "momentum_m20_m24_read_dst",
            async (destination) => {
              const restored = await restoreMediaPortableToDisposable({
                sandbox: destination.restoreSandbox,
                projection,
                attachments: fixture.attachments,
                assetRoot: destinationAssets,
              });
              assert.equal(restored.mode, "restored");
              const roundTrip = await readSelectedMediaGallery(
                destination.sql,
                fixture.contentItems[0].id,
                { assetRoot: destinationAssets, generatedAt: GENERATED_AT },
              );
              assert.deepEqual(roundTrip, projection);
            },
          );
        },
      );
    } finally {
      await rm(sourceAssets, { recursive: true, force: true });
      await rm(destinationAssets, { recursive: true, force: true });
    }
  },
);
