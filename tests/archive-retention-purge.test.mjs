import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createDisposableDatabase } from "./disposable-database.mjs";

const cutoff = new Date("2026-12-01T00:00:00.000Z");

async function insertItem(sql, archivedAt) {
  const id = randomUUID();
  await sql`
    INSERT INTO content_items
      (id, request_id, kind, title, body, status, captured_at, archived_at, created_at, updated_at)
    VALUES
      (${id}, ${randomUUID()}, 'Note', ${`retention-${id}`}, 'retention test',
       'archived', ${archivedAt}, ${archivedAt}, ${archivedAt}, ${archivedAt})`;
  return id;
}

test(
  "archive retention purges old unlinked rows and protects linked rows",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_archive_retention",
    );
    try {
      const oldId = await insertItem(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      const boundaryId = await insertItem(
        database.sql,
        new Date("2026-11-01T00:00:00Z"),
      );
      const youngId = await insertItem(
        database.sql,
        new Date("2026-11-15T00:00:00Z"),
      );
      const protectedId = await insertItem(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await database.sql`
        INSERT INTO note_features
          (id, content_item_id, review_state, created_at, updated_at)
        VALUES (${randomUUID()}, ${protectedId}, 'pending', now(), now())`;
      const attachmentId = await insertItem(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      const checksum = "0".repeat(64);
      await database.sql`
        INSERT INTO content_asset_blobs
          (owner_key, checksum_sha256, byte_size, state)
        VALUES ('local', ${checksum}, 1, 'published')`;
      await database.sql`
        INSERT INTO content_item_attachments
          (id, content_item_id, source_key, original_reference,
           detected_media_type, checksum_sha256, byte_size, position)
        VALUES (${randomUUID()}, ${attachmentId}, 'image', 'image.png',
                'image/png', ${checksum}, 1, 0)`;

      const { purgeArchivedLibraryInTransaction } =
        await import("../worker-dist/lib/archive-retention-purge.js");
      const result = await database.sql.begin((tx) =>
        purgeArchivedLibraryInTransaction(tx, { now: cutoff }),
      );
      assert.equal(result.selected, 1);
      assert.equal(result.eligible, 1);
      assert.equal(result.purged, 1);
      assert.equal(result.protected, 0);
      assert.equal(
        (await database.sql`SELECT id FROM content_items WHERE id = ${oldId}`)
          .length,
        0,
      );
      assert.equal(
        (
          await database.sql`SELECT id FROM content_items WHERE id = ${boundaryId}`
        ).length,
        1,
      );
      assert.equal(
        (await database.sql`SELECT id FROM content_items WHERE id = ${youngId}`)
          .length,
        1,
      );
      assert.equal(
        (
          await database.sql`SELECT id FROM content_items WHERE id = ${protectedId}`
        ).length,
        1,
      );
      assert.equal(
        (
          await database.sql`SELECT id FROM content_items WHERE id = ${attachmentId}`
        ).length,
        1,
      );
      assert.equal(
        (
          await database.sql`
            SELECT operation FROM offline_sync_changes
            WHERE entity_id = ${oldId} AND kind = 'library'
            ORDER BY sequence DESC LIMIT 1`
        )[0]?.operation,
        "delete",
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "archive retention skips protected oldest rows and advances across batches",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_archive_starvation",
    );
    try {
      const protectedId = await insertItem(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      await database.sql`
        INSERT INTO note_features
          (id, content_item_id, review_state, created_at, updated_at)
        VALUES (${randomUUID()}, ${protectedId}, 'pending', now(), now())`;
      const eligibleId = await insertItem(
        database.sql,
        new Date("2026-10-02T00:00:00Z"),
      );
      const { purgeArchivedLibraryInTransaction } =
        await import("../worker-dist/lib/archive-retention-purge.js");
      const first = await database.sql.begin((tx) =>
        purgeArchivedLibraryInTransaction(tx, { now: cutoff, batchSize: 1 }),
      );
      assert.equal(first.purged, 1);
      assert.equal(
        (
          await database.sql`SELECT id FROM content_items WHERE id=${eligibleId}`
        ).length,
        0,
      );
      assert.equal(
        (
          await database.sql`SELECT id FROM content_items WHERE id=${protectedId}`
        ).length,
        1,
      );
      const second = await database.sql.begin((tx) =>
        purgeArchivedLibraryInTransaction(tx, { now: cutoff, batchSize: 1 }),
      );
      assert.equal(second.selected, 0);
      assert.equal(second.purged, 0);
    } finally {
      await database.close();
    }
  },
);

test(
  "archive retention serializes concurrent runs",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_archive_concurrency",
    );
    try {
      await insertItem(database.sql, new Date("2026-10-01T00:00:00Z"));
      const { purgeArchivedLibraryInTransaction } =
        await import("../worker-dist/lib/archive-retention-purge.js");
      const results = await Promise.all([
        database.sql.begin((tx) =>
          purgeArchivedLibraryInTransaction(tx, { now: cutoff }),
        ),
        database.sql.begin((tx) =>
          purgeArchivedLibraryInTransaction(tx, { now: cutoff }),
        ),
      ]);
      assert.equal(results[0].purged + results[1].purged, 1);
    } finally {
      await database.close();
    }
  },
);

test(
  "archive retention dry run is repeatable and leaves rows intact",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_archive_dry_run");
    try {
      const id = await insertItem(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      const { purgeArchivedLibraryInTransaction } =
        await import("../worker-dist/lib/archive-retention-purge.js");
      const result = await database.sql.begin((tx) =>
        purgeArchivedLibraryInTransaction(tx, { now: cutoff, dryRun: true }),
      );
      assert.equal(result.selected, 1);
      assert.equal(result.eligible, 1);
      assert.equal(result.protected, 0);
      assert.equal(result.purged, 0);
      assert.equal(
        (await database.sql`SELECT id FROM content_items WHERE id = ${id}`)
          .length,
        1,
      );
    } finally {
      await database.close();
    }
  },
);

test(
  "archive retention skips an item while a restore holds its row lock",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_archive_restore");
    try {
      const id = await insertItem(
        database.sql,
        new Date("2026-10-01T00:00:00Z"),
      );
      const { purgeArchivedLibraryInTransaction } =
        await import("../worker-dist/lib/archive-retention-purge.js");
      await database.sql.begin(async (restore) => {
        await restore`
          UPDATE content_items SET status='active', archived_at=NULL, version=version+1
          WHERE id=${id}`;
        const concurrent = await database.sql.begin((tx) =>
          purgeArchivedLibraryInTransaction(tx, { now: cutoff }),
        );
        assert.equal(concurrent.purged, 0);
      });
      const final = await database.sql.begin((tx) =>
        purgeArchivedLibraryInTransaction(tx, { now: cutoff }),
      );
      assert.equal(final.purged, 0);
      const [restored] =
        await database.sql`SELECT status FROM content_items WHERE id=${id}`;
      assert.equal(restored?.status, "active");
    } finally {
      await database.close();
    }
  },
);
