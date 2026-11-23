import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import postgres from "postgres";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
const MAX_INT32 = 2_147_483_647;

async function loadAttachments() {
  const { createJiti } = await import("jiti");
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: false,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  return jiti.import("../lib/db/attachments.ts");
}

async function makeFixture(sql) {
  const now = new Date("2026-11-23T12:00:00Z");
  const itemId = randomUUID();
  await sql`
    INSERT INTO content_items
      (id, request_id, kind, title, body, captured_at, created_at, updated_at)
    VALUES
      (${itemId}, ${randomUUID()}, 'Note', 'M24 gallery fixture', 'fixture',
       ${now}, ${now}, ${now})
  `;
  const rows = [];
  for (const [index, sourceKey] of ["first", "second", "third"].entries()) {
    const attachmentId = randomUUID();
    const checksum = String(index + 1).repeat(64);
    await sql`
      INSERT INTO content_asset_blobs
        (owner_key, checksum_sha256, byte_size, state, published_at)
      VALUES ('local', ${checksum}, ${index + 7}, 'published', ${now})
    `;
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position, caption, version)
      VALUES
        (${attachmentId}, 'local', ${itemId}, ${sourceKey}, ${`notes/${sourceKey}.png`},
         'image/png', ${checksum}, ${index + 7}, ${index}, ${`Caption ${index}`}, 1)
    `;
    rows.push({
      id: attachmentId,
      sourceKey,
      position: index,
      version: 1,
      checksum,
      byteSize: index + 7,
      caption: `Caption ${index}`,
    });
  }
  return { itemId, rows };
}

async function waitForLock(sql, queryFragment) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await sql`
      SELECT 1
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND query ILIKE ${`%${queryFragment}%`}
    `;
    if (rows.length > 0) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for ${queryFragment} lock.`);
}

test(
  "M24 reorder treats imported unresolved positions as reserved slots",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "m24_gallery_reserved",
      async ({ sql, url }) => {
        await sql.unsafe(
          await readFile(
            new URL(
              "../migrations/held/0036_gallery_occurrences.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        try {
          const { reorderGallery, listContentItemAttachments } =
            await loadAttachments();
          const { itemId, rows: fixtureRows } = await makeFixture(sql);
          await sql`DELETE FROM content_item_attachments WHERE id=${fixtureRows[1].id}`;
          await sql`
          INSERT INTO content_item_gallery_occurrences
            (owner_key, occurrence_key, content_item_id, source_version,
             source_checksum_sha256, occurrence_locator, source_position,
             raw_reference, status)
          VALUES ('local', 'reserved:middle', ${itemId}, 1, ${"b".repeat(64)},
                  'line:2:0', 1, '![[missing.png]]', 'unresolved')
        `;
          const rows = [fixtureRows[0], fixtureRows[2]];
          const expectedRows = rows.map(
            ({ id, sourceKey, position, version }) => ({
              id,
              sourceKey,
              position,
              version,
            }),
          );
          const result = await reorderGallery({
            itemId,
            expectedRows,
            nextOrder: [
              { id: rows[0].id, position: 0 },
              { id: rows[2].id, position: 1 },
            ],
          });
          assert.equal(result?.conflict, true);
          assert.deepEqual(
            result?.attachments.map(({ id, position }) => [id, position]),
            rows.map(({ id, position }) => [id, position]),
          );
          assert.deepEqual(
            (await listContentItemAttachments(itemId)).map(
              ({ position }) => position,
            ),
            [0, 2],
          );
        } finally {
          process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);

test(
  "M24 reorder preserves attachment data and increments only moved rows",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase("m24_gallery", async ({ sql, url }) => {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const {
          listContentItemAttachments,
          reorderGallery,
          galleryFingerprint,
        } = await loadAttachments();
        const { itemId, rows } = await makeFixture(sql);
        const expected = rows.map(({ id, sourceKey, position, version }) => ({
          id,
          sourceKey,
          position,
          version,
        }));
        const reordered = await reorderGallery({
          itemId,
          expectedRows: expected,
          nextOrder: [
            { id: rows[1].id, position: 0 },
            { id: rows[0].id, position: 1 },
            { id: rows[2].id, position: 2 },
          ],
        });
        assert.equal(reordered?.conflict, false);
        assert.deepEqual(
          reordered.attachments.map((row) => [row.sourceKey, row.position]),
          [
            ["second", 0],
            ["first", 1],
            ["third", 2],
          ],
        );
        assert.deepEqual(
          reordered.attachments.map((row) => [
            row.sourceKey,
            row.checksumSha256,
            row.byteSize,
            row.caption,
            row.version,
          ]),
          [
            ["second", rows[1].checksum, rows[1].byteSize, rows[1].caption, 2],
            ["first", rows[0].checksum, rows[0].byteSize, rows[0].caption, 2],
            ["third", rows[2].checksum, rows[2].byteSize, rows[2].caption, 1],
          ],
        );
        assert.equal(
          reordered.fingerprint,
          galleryFingerprint(reordered.attachments),
        );

        const noOp = await reorderGallery({
          itemId,
          expectedRows: reordered.attachments.map((row) => ({
            id: row.id,
            sourceKey: row.sourceKey,
            position: row.position,
            version: row.version,
          })),
          nextOrder: reordered.attachments.map((row) => ({
            id: row.id,
            position: row.position,
          })),
        });
        assert.equal(noOp?.conflict, false);
        assert.deepEqual(
          noOp.attachments.map((row) => [row.sourceKey, row.version]),
          [
            ["second", 2],
            ["first", 2],
            ["third", 1],
          ],
        );
        assert.deepEqual(
          (await listContentItemAttachments(itemId)).map(
            (row) => row.sourceKey,
          ),
          ["second", "first", "third"],
        );
      } finally {
        process.env.DATABASE_URL = previous;
      }
    });
  },
);

test(
  "M24 concurrent reorder and caption writes have truthful CAS conflicts",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase("m24_gallery_race", async ({ sql, url }) => {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const {
          listContentItemAttachments,
          reorderGallery,
          updateContentItemAttachment,
        } = await loadAttachments();
        const { itemId, rows } = await makeFixture(sql);
        const expected = rows.map(({ id, sourceKey, position, version }) => ({
          id,
          sourceKey,
          position,
          version,
        }));
        const [left, right] = await Promise.all([
          reorderGallery({
            itemId,
            expectedRows: expected,
            nextOrder: [
              { id: rows[1].id, position: 0 },
              { id: rows[2].id, position: 1 },
              { id: rows[0].id, position: 2 },
            ],
          }),
          reorderGallery({
            itemId,
            expectedRows: expected,
            nextOrder: [
              { id: rows[2].id, position: 0 },
              { id: rows[0].id, position: 1 },
              { id: rows[1].id, position: 2 },
            ],
          }),
        ]);
        assert.equal([left.conflict, right.conflict].filter(Boolean).length, 1);
        assert.equal(
          [left.conflict, right.conflict].filter((value) => !value).length,
          1,
        );
        const settled = await listContentItemAttachments(itemId);
        assert.deepEqual(
          settled.map((row) => row.position),
          [0, 1, 2],
        );

        const first = settled[0];
        const [captionLeft, captionRight] = await Promise.all([
          updateContentItemAttachment({
            itemId,
            attachmentId: first.id,
            version: first.version,
            caption: "Caption A",
          }),
          updateContentItemAttachment({
            itemId,
            attachmentId: first.id,
            version: first.version,
            caption: "Caption B",
          }),
        ]);
        assert.equal(
          [captionLeft?.conflict, captionRight?.conflict].filter(Boolean)
            .length,
          1,
        );
        assert.equal(
          [captionLeft?.conflict, captionRight?.conflict].filter(
            (value) => !value,
          ).length,
          1,
        );
        const [captionRow] = await sql`
          SELECT caption, version FROM content_item_attachments WHERE id=${first.id}
        `;
        assert.ok(["Caption A", "Caption B"].includes(captionRow.caption));
        assert.equal(captionRow.version, first.version + 1);
      } finally {
        process.env.DATABASE_URL = previous;
      }
    });
  },
);

test(
  "M24 reorder uses bounded temporary slots for a near-int32 swap",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase("m24_gallery_int32", async ({ sql, url }) => {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const { reorderGallery } = await loadAttachments();
        const { itemId, rows } = await makeFixture(sql);
        await sql`
          UPDATE content_item_attachments
          SET position=${MAX_INT32 - 1}
          WHERE id=${rows[0].id}
        `;
        await sql`
          UPDATE content_item_attachments
          SET position=${MAX_INT32}
          WHERE id=${rows[1].id}
        `;
        const expected = [
          { ...rows[0], position: MAX_INT32 - 1 },
          { ...rows[1], position: MAX_INT32 },
          rows[2],
        ].map(({ id, sourceKey, position, version }) => ({
          id,
          sourceKey,
          position,
          version,
        }));
        const result = await reorderGallery({
          itemId,
          expectedRows: expected,
          nextOrder: [
            { id: rows[1].id, position: MAX_INT32 - 1 },
            { id: rows[0].id, position: MAX_INT32 },
            { id: rows[2].id, position: 0 },
          ],
        });
        assert.equal(result?.conflict, false);
        assert.deepEqual(
          result.attachments.map((row) => [row.sourceKey, row.position]),
          [
            ["third", 0],
            ["second", MAX_INT32 - 1],
            ["first", MAX_INT32],
          ],
        );
      } finally {
        process.env.DATABASE_URL = previous;
      }
    });
  },
);

test(
  "M24 reorder rejects out-of-range positions and version overflow before writes",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "m24_gallery_overflow",
      async ({ sql, url }) => {
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        try {
          const { reorderGallery } = await loadAttachments();
          const { itemId, rows } = await makeFixture(sql);
          const expected = rows.map(({ id, sourceKey, position, version }) => ({
            id,
            sourceKey,
            position,
            version,
          }));
          await assert.rejects(
            reorderGallery({
              itemId,
              expectedRows: expected,
              nextOrder: [
                { id: rows[0].id, position: MAX_INT32 + 1 },
                { id: rows[1].id, position: 1 },
                { id: rows[2].id, position: 2 },
              ],
            }),
            /invalid gallery order/i,
          );
          await assert.rejects(
            reorderGallery({
              itemId,
              expectedRows: [
                { ...expected[0], position: MAX_INT32 + 1 },
                expected[1],
                expected[2],
              ],
              nextOrder: expected.map(({ id, position }) => ({ id, position })),
            }),
            /invalid gallery rows/i,
          );

          await sql`
          UPDATE content_item_attachments
          SET version=${MAX_INT32}
          WHERE id=${rows[0].id}
        `;
          const before = await sql`
          SELECT source_key, position, version
          FROM content_item_attachments
          WHERE content_item_id=${itemId}
          ORDER BY source_key
        `;
          await assert.rejects(
            reorderGallery({
              itemId,
              expectedRows: expected.map((row, index) => ({
                ...row,
                version: index === 0 ? MAX_INT32 : row.version,
              })),
              nextOrder: [
                { id: rows[1].id, position: 0 },
                { id: rows[0].id, position: 1 },
                { id: rows[2].id, position: 2 },
              ],
            }),
            /version would overflow/i,
          );
          const after = await sql`
          SELECT source_key, position, version
          FROM content_item_attachments
          WHERE content_item_id=${itemId}
          ORDER BY source_key
        `;
          assert.deepEqual(after, before);
        } finally {
          process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);

test(
  "M24 reorder rejects invalid order and keeps owner boundary closed",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase("m24_gallery_guard", async ({ sql, url }) => {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const { reorderGallery } = await loadAttachments();
        const { itemId, rows } = await makeFixture(sql);
        const expected = rows.map(({ id, sourceKey, position, version }) => ({
          id,
          sourceKey,
          position,
          version,
        }));
        await assert.rejects(
          reorderGallery({
            itemId,
            expectedRows: expected,
            nextOrder: [
              { id: rows[0].id, position: 0 },
              { id: rows[1].id, position: 0 },
              { id: rows[2].id, position: 2 },
            ],
          }),
          /invalid gallery order/i,
        );
        await assert.rejects(
          reorderGallery({
            itemId,
            ownerKey: "foreign",
            expectedRows: expected,
            nextOrder: expected.map(({ id, position }) => ({ id, position })),
          }),
          /owner is not available/i,
        );
        assert.equal(
          await reorderGallery({
            itemId: randomUUID(),
            expectedRows: [],
            nextOrder: [],
          }),
          null,
        );
      } finally {
        process.env.DATABASE_URL = previous;
      }
    });
  },
);

test(
  "M24 parent lock gates a concurrent child insert before the reorder snapshot",
  { skip: !canUseDatabase },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "m24_gallery_phantom",
      async ({ sql, url }) => {
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        let parentHeld;
        let reorder;
        let childInsert;
        let releaseParent;
        const childClient = postgres(url, { max: 1, prepare: false });
        const observer = postgres(url, { max: 1, prepare: false });
        try {
          const { reorderGallery } = await loadAttachments();
          const { itemId, rows } = await makeFixture(sql);
          const expected = rows.map(({ id, sourceKey, position, version }) => ({
            id,
            sourceKey,
            position,
            version,
          }));
          let signalParentReady;
          const parentReady = new Promise((resolve) => {
            signalParentReady = resolve;
          });
          parentHeld = sql.begin(async (tx) => {
            await tx`SELECT id FROM content_items WHERE id=${itemId} FOR UPDATE`;
            signalParentReady();
            await new Promise((resolve) => {
              releaseParent = () => {
                resolve();
              };
            });
          });
          await parentReady;
          reorder = reorderGallery({
            itemId,
            expectedRows: expected,
            nextOrder: expected.map(({ id, position }) => ({ id, position })),
          });
          await waitForLock(observer, "content_items");

          const childId = randomUUID();
          const checksum = "9".repeat(64);
          await sql`
          INSERT INTO content_asset_blobs
            (owner_key, checksum_sha256, byte_size, state, published_at)
          VALUES ('local', ${checksum}, 9, 'published', now())
        `;
          childInsert = childClient`
          INSERT INTO content_item_attachments
            (id, owner_key, content_item_id, source_key, original_reference,
             detected_media_type, checksum_sha256, byte_size, position, caption, version)
          VALUES
            (${childId}, 'local', ${itemId}, 'late-child', 'notes/late.png',
             'image/png', ${checksum}, 9, 99, 'Late child', 1)
        `.then(() => undefined);
          await waitForLock(observer, "content_item_attachments");
          releaseParent();
          const [, reorderResult] = await Promise.all([
            parentHeld,
            reorder,
            childInsert,
          ]);
          assert.equal(reorderResult?.conflict, false);
          assert.deepEqual(
            reorderResult?.attachments.map((row) => row.sourceKey),
            ["first", "second", "third"],
          );
          const [child] = await sql`
          SELECT position, caption FROM content_item_attachments WHERE id=${childId}
        `;
          assert.deepEqual(child, { position: 99, caption: "Late child" });
        } finally {
          releaseParent?.();
          await Promise.allSettled(
            [parentHeld, reorder, childInsert].filter(Boolean),
          );
          await Promise.allSettled([
            childClient.end({ timeout: 5 }),
            observer.end({ timeout: 5 }),
          ]);
          process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);
