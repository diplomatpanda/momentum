import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

test(
  "Movement Review purge preserves the 30-day boundary and leaves a permanent tombstone",
  { skip: !runDisposable, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m28_review_purge",
      async ({ sql }) => {
        const { purgeMovementReviewInTransaction } =
          await import("../lib/movement-review-purge.ts");
        const now = new Date("2026-11-25T12:00:00.000Z");
        const contentItemId = randomUUID();
        const reviewItemId = randomUUID();
        const sourceDbId = randomUUID();
        const checksum = "b".repeat(64);
        await sql`
        INSERT INTO content_items
          (id,owner_key,request_id,kind,title,body,status,captured_at,created_at,updated_at,version)
        VALUES (${contentItemId},'local',${randomUUID()},'Review','Purge me','Purge me',
          'archived',${now},${now},${now},2)`;
        await sql`
        INSERT INTO movement_review_sources
          (id,source_id,source_checksum,source_version,source_path,source_name)
        VALUES (${sourceDbId},'purge-source',${checksum},1,'vault/list.md','list.md')`;
        await sql`
        INSERT INTO movement_review_items
          (id,content_item_id,source_id,source_checksum,source_version,occurrence_key,
           position,raw_text,state,archived_from_state,archived_at,version)
        VALUES (${reviewItemId},${contentItemId},'purge-source',${checksum},1,'line-1',1,
          'Purge me','deleted','pending','2026-10-26T12:00:00.000Z',2)`;
        const collectionId = randomUUID();
        await sql`
        INSERT INTO review_collections
          (id,owner_key,request_id,name,status,version,created_at,updated_at)
        VALUES (${collectionId},'local','a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7','Movement Review','active',1,${now},${now})`;
        await sql`
        INSERT INTO review_collection_members
          (id,owner_key,collection_id,item_id,position,item_version,item_status,
           member_status,origin,decision,version,created_at,updated_at)
        VALUES (${randomUUID()},'local',${collectionId},${contentItemId},1,2,'archived',
          'removed','manual','pending',1,${now},${now})`;
        const justBefore = await sql.begin((tx) =>
          purgeMovementReviewInTransaction(tx, new Date(now.valueOf() - 1)),
        );
        assert.deepEqual(justBefore, { purged: 0 });
        const result = await sql.begin((tx) =>
          purgeMovementReviewInTransaction(tx, now),
        );
        assert.deepEqual(result, { purged: 1 });
        assert.equal(
          Number(
            (
              await sql`SELECT count(*) AS count FROM content_items WHERE id=${contentItemId}`
            )[0].count,
          ),
          0,
        );
        assert.equal(
          Number(
            (
              await sql`SELECT count(*) AS count FROM movement_review_tombstones WHERE source_id='purge-source'`
            )[0].count,
          ),
          1,
        );
        assert.equal(
          Number(
            (
              await sql`SELECT count(*) AS count FROM review_collection_members WHERE item_id=${contentItemId}`
            )[0].count,
          ),
          0,
        );
      },
    );
  },
);
