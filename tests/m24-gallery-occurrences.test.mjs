import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);

async function loadOccurrences() {
  const { createJiti } = await import("jiti");
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: false,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  return jiti.import("../lib/db/gallery-occurrences.ts");
}

test(
  "M24 occurrence reads retain placeholders and reject changed replays",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "m24_gallery_occurrences",
      async ({ sql, url }) => {
        const heldMigration = await readFile(
          new URL(
            "../migrations/held/0036_gallery_occurrences.sql",
            import.meta.url,
          ),
          "utf8",
        );
        await sql.unsafe(heldMigration);
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        try {
          const { listGalleryOccurrences, upsertGalleryOccurrences } =
            await loadOccurrences();
          const itemId = randomUUID();
          const now = new Date("2026-11-23T12:00:00Z");
          await sql`
          INSERT INTO content_items
            (id, request_id, kind, title, body, captured_at, created_at, updated_at)
          VALUES (${itemId}, ${randomUUID()}, 'Note', 'Occurrence fixture', 'body',
                  ${now}, ${now}, ${now})
        `;
          const attachmentId = randomUUID();
          const checksum = "a".repeat(64);
          await sql`
          INSERT INTO content_asset_blobs
            (owner_key, checksum_sha256, byte_size, state, published_at)
          VALUES ('local', ${checksum}, 3, 'published', ${now})
        `;
          await sql`
          INSERT INTO content_item_attachments
            (id, owner_key, content_item_id, source_key, original_reference,
             detected_media_type, checksum_sha256, byte_size, position)
          VALUES (${attachmentId}, 'local', ${itemId}, 'embed:first', 'images/first.png',
                  'image/png', ${checksum}, 3, 0)
        `;
          const input = [
            {
              occurrenceKey: "note:first",
              contentItemId: itemId,
              sourceVersion: 1,
              sourceChecksumSha256: checksum,
              occurrenceLocator: "line:1:0",
              sourcePosition: 0,
              rawReference: "![[images/first.png]]",
              status: "resolved",
              attachmentId,
            },
            {
              occurrenceKey: "note:missing",
              contentItemId: itemId,
              sourceVersion: 1,
              sourceChecksumSha256: checksum,
              occurrenceLocator: "line:2:0",
              sourcePosition: 1,
              rawReference: "![[images/missing.png|Missing]]",
              rawPipe: "Missing",
              altText: null,
              status: "unresolved",
            },
          ];
          const rows = await upsertGalleryOccurrences(input);
          assert.deepEqual(
            rows.map((row) => [
              row.occurrenceKey,
              row.attachment?.position ?? null,
            ]),
            [
              ["note:first", 0],
              ["note:missing", null],
            ],
          );
          const [before] = await sql`
          SELECT updated_at FROM content_item_gallery_occurrences
          WHERE owner_key='local' AND occurrence_key='note:first'
        `;
          await upsertGalleryOccurrences(input);
          const [after] = await sql`
          SELECT updated_at FROM content_item_gallery_occurrences
          WHERE owner_key='local' AND occurrence_key='note:first'
        `;
          assert.equal(
            after.updated_at.toISOString(),
            before.updated_at.toISOString(),
          );
          await assert.rejects(
            upsertGalleryOccurrences([
              { ...input[0], rawReference: "![[images/changed.png]]" },
            ]),
            /changed.*replacement/i,
          );
          await assert.rejects(
            upsertGalleryOccurrences([
              {
                ...input[1],
                occurrenceKey: "note:collision",
                sourcePosition: 0,
              },
            ]),
            /changed.*replacement|unique/i,
          );
          assert.equal((await listGalleryOccurrences(itemId)).length, 2);
        } finally {
          process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);
