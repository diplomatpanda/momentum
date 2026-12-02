import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { withDisposableDatabase } from "./disposable-database.mjs";

const directory = new URL("../migrations/", import.meta.url);
const retirement = "0076_retire_library_metadata.sql";
const inboxRequest = "a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7";
const hash = "a".repeat(64);

async function apply(sql, file) {
  const id = file.slice(0, -4);
  const source = await readFile(new URL(file, directory), "utf8");
  await sql.begin(async (tx) => {
    if ((await tx`SELECT 1 FROM schema_migrations WHERE id=${id}`).length)
      return;
    await tx.unsafe(source);
    await tx`INSERT INTO schema_migrations (id) VALUES (${id})`;
  });
}

test(
  "retirement removes Library metadata and generated history while preserving canonical notes and manual collections",
  { skip: !process.env.TEST_DATABASE_URL },
  async () =>
    withDisposableDatabase(
      "library_retirement",
      async ({ sql }) => {
        await sql`CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
        for (const file of (await readdir(directory))
          .filter((name) => name.endsWith(".sql") && name < retirement)
          .sort()) {
          await apply(sql, file);
        }

        const note = randomUUID();
        const link = randomUUID();
        const manual = randomUUID();
        const generated = randomUUID();
        const inbox = randomUUID();
        const proof = randomUUID();
        const generatedMember = randomUUID();
        const receipt = randomUUID();
        const draft = randomUUID();
        const batch = randomUUID();
        await sql`INSERT INTO content_items (
          id, request_id, kind, title, body, user_comment, original_user_comment,
          review_stage, review_priority, captured_at, created_at, updated_at, status)
          VALUES
          (${note}, ${randomUUID()}, 'Note', 'Shared note', 'Kept note body',
            'retired context', 'retired original', 'ready', 5, now(), now(), now(), 'active'),
          (${link}, ${randomUUID()}, 'Link', 'Archived link', 'https://example.test',
            NULL, 'retired archived context', NULL, NULL, now(), now(), now(), 'archived')`;
        await sql`INSERT INTO review_collections (id,request_id,name)
          VALUES (${manual},${randomUUID()},'Manual'),(${inbox},${inboxRequest},'Movement Review')`;
        await sql`INSERT INTO review_collections (
          id,request_id,name,status,generated_definition,generated_filter_fingerprint,
          generated_source_evidence,generated_source_evidence_checksum,
          generated_preview_fingerprint,generated_refreshed_at
        ) VALUES (${generated},${randomUUID()},'Generated','archived',
          '{"clauses":[{"property":"stage","value":"ready"}]}'::jsonb,
          ${hash},'{}'::jsonb,${hash},${hash},now())`;
        await sql`INSERT INTO review_collection_members (
          id,collection_id,item_id,position,item_version,item_status,decision,origin
        ) VALUES
          (${randomUUID()},${manual},${note},1,1,'active','accepted','manual'),
          (${generatedMember},${generated},${note},1,1,'active','dismissed','generated')`;
        await sql`INSERT INTO review_collection_action_receipts (
          request_id,collection_id,action,payload_hash,result
        ) VALUES
          (${proof},${generated},'generated_refresh',${hash},
            jsonb_build_object('collectionId',${generated}::text,'collectionVersion',1)),
          (${receipt},${manual},'create',${hash},
            jsonb_build_object('collectionId',${manual}::text,'collectionVersion',1))`;
        await sql`INSERT INTO review_collection_refresh_proofs (request_id,collection_id,proof,proof_sha256)
          VALUES (${proof},${generated},'{"stage":"ready"}'::jsonb,${hash})`;
        const [state] =
          await sql`SELECT epoch,restore_generation FROM offline_sync_state`;
        await sql`INSERT INTO offline_sync_bootstraps (id,epoch,snapshot_sequence,expires_at)
          VALUES (${draft},${state.epoch},0,now() + interval '1 hour')`;
        await sql`INSERT INTO offline_sync_bootstrap_records
          (bootstrap_id,ordinal,kind,entity_id,version,data)
          VALUES (${draft},0,'library',${note},1,'{"userComment":"retired context"}')`;
        await sql`INSERT INTO hq_migration_batches (id,source_fingerprint,manifest_checksum,plan_checksum)
          VALUES (${batch},${hash},${hash},${hash})`;
        await sql`INSERT INTO hq_migration_entries (
          id,batch_id,sequence,source_key,source_path,source_checksum,entry_kind,
          decision,mapping,before_snapshot,after_snapshot
        ) VALUES (${randomUUID()},${batch},1,'test','test.md',${hash},'note','create',
          '{"context":"retired mapping","tags":["kept"]}',
          '{"user_comment":"retired context","body":"kept"}',
          '{"review_priority":5,"body":"kept"}')`;

        await apply(sql, retirement);
        await apply(sql, retirement);

        const columns =
          await sql`SELECT column_name FROM information_schema.columns
          WHERE table_schema='public' AND
            ((table_name='content_items' AND column_name IN ('user_comment','original_user_comment','review_stage','review_priority'))
            OR (table_name='review_collections' AND column_name LIKE 'generated_%'))`;
        assert.equal(columns.length, 0);
        const [oldProofs] =
          await sql`SELECT to_regclass('review_collection_refresh_proofs') AS table_name`;
        assert.equal(oldProofs.table_name, null);
        assert.deepEqual(
          (
            await sql`SELECT id FROM review_collections WHERE id IN ${sql([manual, inbox, generated])}`
          )
            .map(({ id }) => id)
            .sort(),
          [inbox, manual].sort(),
        );
        assert.deepEqual(
          Array.from(
            await sql`SELECT decision FROM review_collection_members
          WHERE collection_id IN ${sql([manual, generated])}`,
          ),
          [{ decision: "accepted" }],
        );
        assert.deepEqual(
          Array.from(
            await sql`SELECT request_id FROM review_collection_action_receipts
          WHERE request_id IN ${sql([proof, receipt])}`,
          ),
          [{ request_id: receipt }],
        );
        assert.deepEqual(
          Array.from(
            await sql`SELECT body FROM content_items WHERE id=${note}`,
          ),
          [{ body: "Kept note body" }],
        );
        assert.deepEqual(
          Array.from(
            await sql`SELECT status FROM content_items WHERE id=${link}`,
          ),
          [{ status: "archived" }],
        );
        assert.deepEqual(
          Array.from(await sql`SELECT 1 FROM offline_sync_bootstrap_records`),
          [],
        );
        assert.deepEqual(
          Array.from(
            await sql`SELECT 1 FROM offline_sync_changes
          WHERE entity_id IN ${sql([generated, generatedMember])}`,
          ),
          [],
        );
        const [next] =
          await sql`SELECT epoch,restore_generation FROM offline_sync_state`;
        assert.notEqual(next.epoch, state.epoch);
        assert.equal(next.restore_generation, state.restore_generation);
        assert.deepEqual(
          Array.from(
            await sql`SELECT mapping,before_snapshot,after_snapshot
          FROM hq_migration_entries WHERE batch_id=${batch}`,
          ),
          [
            {
              mapping: { tags: ["kept"] },
              before_snapshot: { body: "kept" },
              after_snapshot: { body: "kept" },
            },
          ],
        );
      },
      { migrate: false, sqlOptions: { onnotice: () => undefined } },
    ),
);
