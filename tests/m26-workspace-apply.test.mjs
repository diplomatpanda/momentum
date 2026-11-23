import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { test } from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const jiti = createJiti(fileURLToPath(import.meta.url), {
  interopDefault: false,
  alias: {
    "server-only": path.resolve(
      "node_modules/next/dist/compiled/server-only/empty.js",
    ),
  },
});
const plainRows = (rows) => Array.from(rows, (row) => ({ ...row }));

test(
  "M26 materializes exact projects and parent-mapped quests with replay-safe events",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("momentum_m26_workspace", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const workspace = await jiti.import("../lib/db/m26-workspace-apply.ts");
      const scope = {
        ownerKey: "local",
        sourceKind: synthetic.M26_SOURCE_KIND,
        fixtureRevision: synthetic.M26_FIXTURE_REVISION,
        operation: "synthetic-import",
        permissionVersion: synthetic.M26_PERMISSION_VERSION,
        externalNetwork: false,
        providers: [],
        mounts: [],
        sockets: [],
        secrets: [],
        fixtureRoot: synthetic.M26_SYNTHETIC_FIXTURE_ROOT,
        pilotPath: synthetic.M26_SYNTHETIC_PILOT_PATH,
      };
      const plan = synthetic.buildSyntheticImportPlan({
        scope,
        sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: [
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[1],
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[4],
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[5],
        ],
      });
      const alphaProject = plan.entries.find(
        (entry) => entry.sourceKey === "vault:projects/Project Alpha.md",
      );
      const betaProject = plan.entries.find(
        (entry) => entry.sourceKey === "vault:projects/Project Beta.md",
      );
      const alphaQuest = plan.entries.find((entry) =>
        entry.sourceKey.endsWith("#task:alpha-task"),
      );
      const betaQuest = plan.entries.find((entry) =>
        entry.sourceKey.endsWith("#task:beta-task"),
      );
      assert.ok(alphaProject && betaProject && alphaQuest && betaQuest);
      const started = await database.sql.begin((tx) =>
        ledger.beginSyntheticApplyInTransaction(tx, {
          scope,
          plan,
          expectedCounts: { projects: 2, quests: 2 },
          leaseOwner: "m26-workspace-a",
          leaseMs: 60_000,
        }),
      );
      const baseInput = {
        plan,
        batchId: plan.batch.id,
        leaseOwner: "m26-workspace-a",
        leaseFence: started.batch.leaseFence,
      };
      const forgedPlan = structuredClone(plan);
      forgedPlan.entries.find(
        (entry) => entry.entryKind === "quest",
      ).mapping.parentSourceKey = betaProject.sourceKey;
      await assert.rejects(
        database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceInTransaction(tx, {
            ...baseInput,
            plan: forgedPlan,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceInTransaction(tx, {
            ...baseInput,
            ownerKey: "other-owner",
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      assert.deepEqual(
        plainRows(
          await database.sql`SELECT count(*)::int AS count FROM projects`,
        ),
        [{ count: 0 }],
      );

      await database.sql.begin((tx) =>
        workspace.applySyntheticWorkspaceEntryInTransaction(tx, {
          ...baseInput,
          entry: alphaProject,
        }),
      );
      await assert.rejects(
        database.sql.begin(async (tx) => {
          await workspace.applySyntheticWorkspaceInTransaction(tx, baseInput);
          throw new Error("simulated workspace transaction crash");
        }),
        /simulated workspace transaction crash/,
      );
      assert.deepEqual(
        plainRows(
          await database.sql`SELECT count(*)::int AS count FROM projects`,
        ),
        [{ count: 1 }],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`SELECT count(*)::int AS count FROM quests`,
        ),
        [{ count: 0 }],
      );

      const first = await database.sql.begin((tx) =>
        workspace.applySyntheticWorkspaceInTransaction(tx, baseInput),
      );
      assert.deepEqual(
        first.map((item) => item.result),
        ["created", "created", "created", "created"],
      );
      await database.sql`
        UPDATE projects SET name='Owner edited Alpha'
        WHERE id=${alphaProject.destinationId}
      `;
      await database.sql`
        UPDATE quests SET title='Owner edited Alpha task', notes='Owner note edited without a version bump'
        WHERE id=${alphaQuest.destinationId}
      `;
      const replay = await database.sql.begin((tx) =>
        workspace.applySyntheticWorkspaceInTransaction(tx, baseInput),
      );
      assert.deepEqual(
        replay.map((item) => item.result),
        ["created", "created", "created", "created"],
      );
      const receiptsAfterReplay = plainRows(
        await database.sql`
          SELECT entry_id, result, request_id, receipt_checksum
          FROM import_operation_receipts
          WHERE batch_id=${plan.batch.id} AND operation='apply'
          ORDER BY sequence
        `,
      );
      assert.equal(receiptsAfterReplay.length, 4);
      assert.deepEqual(
        receiptsAfterReplay.map((receipt) => receipt.result),
        ["created", "created", "created", "created"],
      );
      assert.deepEqual(
        receiptsAfterReplay.map((receipt) => receipt.request_id),
        plan.entries.map((entry) => entry.requestId),
      );
      const receiptChecksumsBeforeLeaseRecovery = receiptsAfterReplay.map(
        (receipt) => receipt.receipt_checksum,
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT id, name FROM projects ORDER BY id
          `,
        ),
        [
          { id: alphaProject.destinationId, name: "Owner edited Alpha" },
          { id: betaProject.destinationId, name: "Project Beta" },
        ].sort((left, right) => left.id.localeCompare(right.id)),
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT id, project_id, title, notes, source_item_id FROM quests ORDER BY id
          `,
        ),
        [
          {
            id: alphaQuest.destinationId,
            project_id: alphaProject.destinationId,
            title: "Owner edited Alpha task",
            notes: "Owner note edited without a version bump",
            source_item_id: null,
          },
          {
            id: betaQuest.destinationId,
            project_id: betaProject.destinationId,
            title: "Verify the second migration task",
            notes: "",
            source_item_id: null,
          },
        ].sort((left, right) => left.id.localeCompare(right.id)),
      );
      const snapshots = plainRows(
        await database.sql`
          SELECT entry_kind, observed_version, after_snapshot
          FROM import_ledger_entries
          WHERE batch_id=${plan.batch.id} AND entry_kind IN ('project', 'quest')
          ORDER BY sequence
        `,
      );
      assert.equal(snapshots.length, 4);
      for (const snapshot of snapshots) {
        assert.equal(snapshot.observed_version, 1);
        assert.equal(snapshot.after_snapshot.observedVersion, 1);
        assert.equal(typeof snapshot.after_snapshot.mutableChecksum, "string");
        assert.ok(
          snapshot.entry_kind === "project"
            ? Object.hasOwn(snapshot.after_snapshot, "description") &&
                Object.hasOwn(snapshot.after_snapshot, "lastDecision")
            : Object.hasOwn(snapshot.after_snapshot, "title") &&
                Object.hasOwn(snapshot.after_snapshot, "notes") &&
                Object.hasOwn(snapshot.after_snapshot, "estimateMinutes"),
        );
      }
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT event_type, count(*)::int AS count
            FROM project_events GROUP BY event_type ORDER BY event_type
          `,
        ),
        [
          { event_type: "project_created", count: 2 },
          { event_type: "quest_created", count: 2 },
        ],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT sequence, status FROM import_ledger_entries
            WHERE batch_id=${plan.batch.id} ORDER BY sequence
          `,
        ),
        [
          { sequence: 1, status: "committed" },
          { sequence: 2, status: "committed" },
          { sequence: 3, status: "committed" },
          { sequence: 4, status: "committed" },
        ],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT actual_counts FROM import_batches WHERE id=${plan.batch.id}
          `,
        ),
        [{ actual_counts: { projects: 2, quests: 2 } }],
      );

      await database.sql`
        UPDATE import_batches SET lease_expires_at=now()-interval '1 second'
        WHERE id=${plan.batch.id}
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceInTransaction(tx, baseInput),
        ),
        (error) => error?.code === "stale-fence",
      );
      const recovered = await database.sql.begin((tx) =>
        ledger.claimSyntheticBatchLeaseInTransaction(tx, {
          batchId: plan.batch.id,
          leaseOwner: "m26-workspace-b",
          leaseMs: 60_000,
        }),
      );
      const recoveredReplay = await database.sql.begin((tx) =>
        workspace.applySyntheticWorkspaceInTransaction(tx, {
          ...baseInput,
          leaseOwner: "m26-workspace-b",
          leaseFence: recovered.leaseFence,
        }),
      );
      assert.deepEqual(
        recoveredReplay.map((item) => item.destinationId),
        first.map((item) => item.destinationId),
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT receipt_checksum FROM import_operation_receipts
            WHERE batch_id=${plan.batch.id} AND operation='apply'
            ORDER BY sequence
          `,
        ).map((receipt) => receipt.receipt_checksum),
        receiptChecksumsBeforeLeaseRecovery,
      );

      const eventsBeforeForgedProvenance = plainRows(
        await database.sql`
          SELECT event_type, count(*)::int AS count
          FROM project_events GROUP BY event_type ORDER BY event_type
        `,
      );
      await database.sql`
        UPDATE import_ledger_entries
        SET provenance=jsonb_set(provenance, '{sourcePath}', '"forged/path.md"'::jsonb)
        WHERE batch_id=${plan.batch.id} AND id=${alphaProject.id}
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceEntryInTransaction(tx, {
            ...baseInput,
            leaseOwner: "m26-workspace-b",
            leaseFence: recovered.leaseFence,
            entry: alphaProject,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT event_type, count(*)::int AS count
            FROM project_events GROUP BY event_type ORDER BY event_type
          `,
        ),
        eventsBeforeForgedProvenance,
      );
      await database.sql`
        UPDATE import_ledger_entries
        SET provenance=jsonb_set(provenance, '{sourcePath}', to_jsonb(${alphaProject.sourcePath}::text))
        WHERE batch_id=${plan.batch.id} AND id=${alphaProject.id}
      `;

      await database.sql`
        UPDATE quests SET project_id=${betaProject.destinationId}
        WHERE id=${alphaQuest.destinationId}
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceEntryInTransaction(tx, {
            ...baseInput,
            leaseOwner: "m26-workspace-b",
            leaseFence: recovered.leaseFence,
            entry: alphaQuest,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      await database.sql`
        UPDATE quests SET project_id=${alphaProject.destinationId}
        WHERE id=${alphaQuest.destinationId}
      `;

      await database.sql`
        DELETE FROM quests WHERE id=${betaQuest.destinationId}
      `;
      const eventCountBeforeMissing = plainRows(
        await database.sql`
          SELECT event_type, count(*)::int AS count
          FROM project_events GROUP BY event_type ORDER BY event_type
        `,
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceEntryInTransaction(tx, {
            ...baseInput,
            leaseOwner: "m26-workspace-b",
            leaseFence: recovered.leaseFence,
            entry: betaQuest,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT event_type, count(*)::int AS count
            FROM project_events GROUP BY event_type ORDER BY event_type
          `,
        ),
        eventCountBeforeMissing,
      );
    });
  },
);
