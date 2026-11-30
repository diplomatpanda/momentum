import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";
import {
  admissionInput,
  fixtureIds,
  seedCoordinatorSources,
} from "./fixtures/m17-coordinator-db.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

test(
  "task focus reads only newly created quests from the latest coordinator receipt",
  { skip: !enabled, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "coordinator_task_focus",
      async ({ sql, url }) => {
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          interopDefault: false,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const coordinator = await jiti.import(
          "../lib/db/coordinator-admission.ts",
        );
        const workspace = await jiti.import("../lib/db/workspace.ts");
        try {
          await seedCoordinatorSources(sql);
          await sql.begin("isolation level repeatable read", (tx) =>
            coordinator.admitCoordinatorInTransaction(tx, admissionInput()),
          );
          const result = {
            items: [
              {
                itemId: "10000000-0000-4000-8000-0000000000b0",
                kind: "quest",
                targetId: fixtureIds.quest,
                expectedVersion: null,
                resultingVersion: 1,
              },
              {
                itemId: "10000000-0000-4000-8000-0000000000a0",
                kind: "project",
                targetId: fixtureIds.project,
                expectedVersion: 4,
                resultingVersion: 5,
              },
            ],
          };
          await sql`
          INSERT INTO coordinator_apply_results
            (id,owner_key,request_id,run_id,run_kind,accepted_run_version,
             proposal_version,immutable_artifact_checksum,selection_fingerprint,
             approval_fingerprint,selected_item_ids,expected_items,result,result_checksum)
          VALUES
            (${"10000000-0000-4000-8000-0000000000c0"},'local',
             ${"10000000-0000-4000-8000-0000000000c1"},${fixtureIds.run},
             'assistant_coordinator',1,1,${"a".repeat(64)},${"b".repeat(64)},
             ${"c".repeat(64)},${JSON.stringify([result.items[0].itemId])}::text::jsonb,
             ${JSON.stringify(result.items)}::text::jsonb,${JSON.stringify(result)}::text::jsonb,
             ${"d".repeat(64)})
        `;
          assert.deepEqual(await workspace.latestCoordinatorTaskIds(), [
            fixtureIds.quest,
          ]);
        } finally {
          const client = await jiti.import("../lib/db/client.ts");
          await client.getDb().sql.end({ timeout: 5 });
          if (previous === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);
