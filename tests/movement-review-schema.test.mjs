import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

test(
  "Review records remain ordered while canonical links are allowed",
  { skip: !runDisposable, timeout: 120_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m28_review_schema",
      async ({ sql }) => {
        const now = new Date().toISOString();
        const reviewId = randomUUID();
        const sourceId = randomUUID();
        await sql`
        INSERT INTO content_items
          (id,owner_key,request_id,kind,title,body,status,captured_at,created_at,updated_at,version)
        VALUES (${reviewId},'local',${randomUUID()},'Review','Review item','Literal authored text',
          'active',${now},${now},${now},1)`;
        await sql`
        INSERT INTO movement_review_sources
          (id,source_id,source_checksum,source_version,source_path,source_name)
        VALUES (${sourceId},'opaque-source',${"a".repeat(64)},1,'vault/list.md','list.md')`;
        const movementItemId = randomUUID();
        await sql`
        INSERT INTO movement_review_items
          (id,content_item_id,source_id,source_checksum,source_version,occurrence_key,position,raw_text)
        VALUES (${movementItemId},${reviewId},'opaque-source',${"a".repeat(64)},1,'line-1',1,'item')`;
        assert.equal(
          Number(
            (
              await sql`SELECT count(*) AS count FROM movement_review_items WHERE content_item_id=${reviewId}`
            )[0].count,
          ),
          1,
        );
        const projectId = randomUUID();
        await sql`
        INSERT INTO projects (id,owner_key,request_id,name,created_at,updated_at,version)
        VALUES (${projectId},'local',${randomUUID()},'Canonical Review link',${now},${now},1)`;
        await sql`INSERT INTO project_library_items (project_id,item_id) VALUES (${projectId},${reviewId})`;
        assert.equal(
          Number(
            (
              await sql`SELECT count(*) AS count FROM project_library_items WHERE project_id=${projectId} AND item_id=${reviewId}`
            )[0].count,
          ),
          1,
        );
      },
    );
  },
);
