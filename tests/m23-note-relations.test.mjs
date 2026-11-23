import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { withDisposableDatabase } from "./disposable-database.mjs";

const now = new Date("2026-01-05T12:00:00Z");

async function item(
  sql,
  { id, ownerKey = "local", title, body, status = "active" },
) {
  await sql`
    INSERT INTO content_items
      (id, owner_key, request_id, kind, title, body, status, captured_at, created_at, updated_at)
    VALUES
      (${id}, ${ownerKey}, ${randomUUID()}, 'Note', ${title}, ${body}, ${status}, ${now}, ${now}, ${now})
  `;
}

test(
  "M23 canonical relation fixtures preserve exact occurrences, archive/rename and owner scope",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    await withDisposableDatabase("momentum_m23_graph", async ({ sql }) => {
      const source = randomUUID();
      const target = randomUUID();
      const duplicate = randomUUID();
      await item(sql, {
        id: source,
        title: "Source",
        body: "[[Target#Garden|read this]]\n[[Target#Garden|again]]",
      });
      await item(sql, {
        id: target,
        title: "Target",
        body: "# Garden\n\nA path\n^garden-block",
      });
      await item(sql, {
        id: duplicate,
        title: "Target alias",
        body: "# Garden",
      });

      const resolved = randomUUID();
      const ambiguous = randomUUID();
      await sql`
        INSERT INTO note_relations
          (id, owner_key, request_id, caller_id, import_id, source_item_id, source_version, source_checksum,
           occurrence_locator, raw_target, raw_fragment, raw_label, relation_type, target_item_id, target_status,
           anchor_status, target_candidate_ids)
        VALUES
          (${resolved}, 'local', ${randomUUID()}, 'source:0', 'batch-1', ${source}, 1,
           ${"a".repeat(64)}, 'line:1:0', 'Target', 'Garden', 'read this', 'link', ${target}, 'resolved', 'resolved', ARRAY[]::uuid[]),
          (${ambiguous}, 'local', ${randomUUID()}, 'source:1', 'batch-1', ${source}, 1,
           ${"a".repeat(64)}, 'line:2:0', 'Target', 'Garden', 'again', 'link', NULL, 'ambiguous', 'ambiguous', ARRAY[${target}, ${duplicate}]::uuid[])
      `;

      await sql`UPDATE content_items SET title = 'Renamed target', status = 'archived', archived_at = ${now} WHERE id = ${target}`;
      const rows = await sql`
        SELECT r.raw_target, r.raw_fragment, r.raw_label, r.target_item_id, r.target_status,
               r.anchor_status, i.title, i.status
        FROM note_relations r LEFT JOIN content_items i ON i.id = r.target_item_id
        WHERE r.owner_key = 'local' AND r.source_item_id = ${source}
        ORDER BY r.occurrence_locator
      `;
      assert.equal(rows.length, 2);
      assert.deepEqual(rows[0], {
        raw_target: "Target",
        raw_fragment: "Garden",
        raw_label: "read this",
        target_item_id: target,
        target_status: "resolved",
        anchor_status: "resolved",
        title: "Renamed target",
        status: "archived",
      });
      assert.equal(rows[1].raw_label, "again");
      assert.equal(rows[1].target_status, "ambiguous");
      assert.equal(rows[1].target_item_id, null);
      assert.equal(JSON.stringify(rows).includes("/"), false);

      const firstCas = await sql`
        UPDATE note_relations
        SET raw_label = 'replayed', version = version + 1, updated_at = ${now}
        WHERE id = ${resolved} AND version = 1 AND relation_status = 'active'
        RETURNING version
      `;
      assert.equal(firstCas[0].version, 2);
      const staleCas = await sql`
        UPDATE note_relations
        SET raw_label = 'stale writer', version = version + 1
        WHERE id = ${resolved} AND version = 1 AND relation_status = 'active'
        RETURNING id
      `;
      assert.equal(staleCas.length, 0);
      const retired = await sql`
        UPDATE note_relations
        SET relation_status = 'retired', retired_at = ${now}, version = version + 1
        WHERE id = ${resolved} AND version = 2 AND relation_status = 'active'
        RETURNING relation_status
      `;
      assert.equal(retired[0].relation_status, "retired");
      const activeAfterRetirement = await sql`
        SELECT id FROM note_relations
        WHERE owner_key = 'local' AND source_item_id = ${source} AND relation_status = 'active'
      `;
      assert.deepEqual(
        activeAfterRetirement.map(({ id }) => id),
        [ambiguous],
      );

      const otherOwner =
        await sql`SELECT * FROM note_relations WHERE owner_key = 'other' AND source_item_id = ${source}`;
      assert.equal(otherOwner.length, 0);
    });
  },
);
