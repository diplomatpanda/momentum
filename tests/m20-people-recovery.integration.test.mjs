import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  exportSelectedBundle,
  recoveryRegistry,
  restoreSelectedBundle,
} from "../scripts/m20-selection.mjs";
import { readRecoveryGraph } from "../scripts/m20-selection-contract.mjs";
import { withDisposableDatabase } from "./disposable-database.mjs";

test(
  "selected People recovery keeps interaction history, canonical memories, and collection receipts",
  {
    skip: !process.env.TEST_DATABASE_URL,
    timeout: 120_000,
  },
  async (t) => {
    const personId = randomUUID();
    const itemId = randomUUID();
    const interactionId = randomUUID();
    const collectionId = randomUUID();
    const collectionRequestId = randomUUID();
    const selection = {
      version: 1,
      personIds: [personId],
      collectionIds: [collectionId],
    };
    await withDisposableDatabase("m20_people_graph", async ({ sql, url }) => {
      await sql`
        INSERT INTO content_items
          (id, request_id, kind, title, body, tags, captured_at, created_at, updated_at)
        VALUES
          (${itemId}, ${randomUUID()}, 'Note', 'Memory fixture', 'A canonical memory', ARRAY[]::text[], now(), now(), now())
      `;
      await sql`
        INSERT INTO people
          (id, request_id, display_name, normalized_display_name, contact_channels, notes, created_at, updated_at)
        VALUES
          (${personId}, ${randomUUID()}, 'Fixture Person', 'fixture person', '[]'::jsonb, '', now(), now())
      `;
      await sql`
        INSERT INTO person_aliases
          (id, person_id, alias, normalized_alias, source_item_id, source_item_version, created_at)
        VALUES
          (${randomUUID()}, ${personId}, 'Fixture', 'fixture', ${itemId}, 1, now())
      `;
      await sql`
        INSERT INTO person_interactions
          (id, request_id, request_payload_hash, person_id, occurred_at, summary, channel, version, created_at, updated_at)
        VALUES
          (${interactionId}, ${randomUUID()}, repeat('a', 64), ${personId}, now(), 'Synthetic interaction', 'note', 1, now(), now())
      `;
      await sql`
        INSERT INTO person_interaction_versions
          (id, interaction_id, version, occurred_at, summary, channel, recorded_at)
        VALUES
          (${randomUUID()}, ${interactionId}, 1, now(), 'Synthetic interaction', 'note', now())
      `;
      await sql`
        INSERT INTO person_relationships
          (id, request_id, person_id, library_item_id, version, created_at, updated_at)
        VALUES
          (${randomUUID()}, ${randomUUID()}, ${personId}, ${itemId}, 1, now(), now())
      `;
      await sql`
        INSERT INTO review_collections
          (id, request_id, name, version, created_at, updated_at)
        VALUES
          (${collectionId}, ${collectionRequestId}, 'Fixture collection', 1, now(), now())
      `;
      await sql`
        INSERT INTO review_collection_members
          (id, collection_id, item_id, position, item_version, item_status, version, created_at, updated_at)
        VALUES
          (${randomUUID()}, ${collectionId}, ${itemId}, 1, 1, 'active', 1, now(), now())
      `;
      await sql`
        INSERT INTO review_collection_action_receipts
          (request_id, collection_id, action, payload_hash, result)
        VALUES
          (${collectionRequestId}, ${collectionId}, 'create', repeat('b', 64),
           jsonb_build_object('collectionId', ${collectionId}::text, 'collectionVersion', 1))
      `;

      const registry = await recoveryRegistry();
      const records = await sql.begin((tx) =>
        readRecoveryGraph(tx, registry, selection),
      );
      const types = new Set(records.map((record) => record.type));
      for (const type of [
        "people",
        "person_aliases",
        "person_interactions",
        "person_interaction_versions",
        "person_relationships",
        "content_items",
        "review_collections",
        "review_collection_members",
        "review_collection_action_receipts",
      ])
        assert.equal(types.has(type), true, `missing ${type}`);
      assert.equal(
        records.find((record) => record.type === "person_relationships").data
          .library_item_id,
        itemId,
      );

      if (process.platform !== "linux") return;
      const root = await mkdtemp(join(tmpdir(), "m20-people-recovery-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      const selectionFile = join(root, "selection.json");
      const sourceAssets = join(root, "source-assets");
      const bundleDirectory = join(root, "bundle");
      await mkdir(sourceAssets, { mode: 0o700 });
      await writeFile(selectionFile, JSON.stringify(selection));
      await exportSelectedBundle({
        databaseUrl: url,
        selectionFile,
        exportRoot: root,
        assetRoot: sourceAssets,
        output: bundleDirectory,
      });
      await withDisposableDatabase(
        "momentum_m20_people",
        async ({ sql: destination, restoreSandbox, assetRoot }) => {
          const result = await restoreSelectedBundle({
            sandbox: restoreSandbox,
            bundleDirectory,
            assetRoot,
          });
          assert.equal(result.mode, "restored");
          const recovered = await destination.begin((tx) =>
            readRecoveryGraph(tx, registry, selection),
          );
          assert.deepEqual(recovered, records);
        },
      );
    });
  },
);
