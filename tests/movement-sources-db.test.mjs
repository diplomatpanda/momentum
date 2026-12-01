import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { test } from "node:test";
import { createJiti } from "jiti";

test(
  "Movement source snapshots return freshness metadata and exact body",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const sql = postgres(process.env.TEST_DATABASE_URL, {
      max: 1,
      prepare: false,
    });
    const { readMovementSources } = await createJiti(import.meta.url).import(
      "../lib/db/movement-sources.ts",
      { default: false },
    );
    const id = randomUUID();
    const requestId = randomUUID();
    try {
      await sql`INSERT INTO content_items (id,request_id,kind,title,body,status,captured_at,created_at,updated_at,version) VALUES (${id},${requestId},'Note','Snapshot fixture','Exact bounded body','active',now(),now(),now(),1)`;
      const result = await sql.begin(async (tx) =>
        readMovementSources(tx, [{ kind: "library", id }]),
      );
      assert.equal(result.unresolved.length, 0);
      assert.equal(result.sources[0].body, "Exact bounded body");
      assert.ok(result.sources[0].updatedAt);
    } finally {
      await sql`DELETE FROM content_items WHERE id=${id}`;
      await sql.end({ timeout: 5 });
    }
  },
);
