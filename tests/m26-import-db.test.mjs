import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

test("M26 attachment identity derives a stable opaque source key", async () => {
  const attachments = await jiti.import("../lib/db/attachments.ts");
  const attachmentId = "00000000-0000-4000-8000-000000000007";
  assert.equal(
    attachments.canonicalSyntheticAttachmentSourceKey(attachmentId),
    "m26:attachment:00000000-0000-4000-8000-000000000007",
  );
  assert.equal(
    attachments.canonicalSyntheticAttachmentSourceKey(
      attachmentId.toUpperCase(),
    ),
    attachments.canonicalSyntheticAttachmentSourceKey(attachmentId),
  );
  assert.throws(
    () => attachments.canonicalSyntheticAttachmentSourceKey("not-an-id"),
    /Synthetic attachment ID must be a UUID/,
  );
});

test(
  "M26 ledger database invariants reject cross-batch receipts and receipt mutation",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_m26_receipt_fks",
      async (database) => {
        const batchA = randomUUID();
        const batchB = randomUUID();
        const entryA = randomUUID();
        const entryA2 = randomUUID();
        const entryB = randomUUID();
        const batchValues = (id, suffix) => [
          id,
          `m26-test-${suffix}`,
          `${suffix}`.repeat(64),
          `${suffix}`.repeat(64),
          `${suffix}`.repeat(64),
        ];
        for (const [id, suffix] of [
          [batchA, "a"],
          [batchB, "b"],
        ]) {
          await database.sql`
          INSERT INTO import_batches
            (id, schema_version, source_kind, fixture_revision,
             source_fingerprint, manifest_checksum, mapping_fingerprint,
             permission_snapshot, permission_snapshot_checksum)
          VALUES
            (${id}, 1, 'synthetic-vault-fixture', ${batchValues(id, suffix)[1]},
             ${batchValues(id, suffix)[2]}, ${batchValues(id, suffix)[3]},
             ${batchValues(id, suffix)[4]}, '{}'::jsonb, ${"f".repeat(64)})
        `;
        }
        const insertEntry = async (id, batchId, sequence, sourceKey) => {
          await database.sql`
          INSERT INTO import_ledger_entries
            (id, batch_id, sequence, source_key, entry_kind, source_path,
             source_checksum, planned_fingerprint, decision)
          VALUES
            (${id}, ${batchId}, ${sequence}, ${sourceKey}, 'project', 'projects/test.md',
             ${"1".repeat(64)}, ${"2".repeat(64)}, 'create')
        `;
        };
        await insertEntry(entryA, batchA, 1, "vault:projects/A.md");
        await insertEntry(entryA2, batchA, 2, "vault:projects/A-2.md");
        await insertEntry(entryB, batchB, 1, "vault:projects/B.md");

        const receiptValues = (batchId, entryId, sequence, requestId) => ({
          id: randomUUID(),
          batchId,
          entryId,
          sequence,
          requestId,
        });
        const crossBatch = receiptValues(batchA, entryB, 1, randomUUID());
        await assert.rejects(
          database.sql`
          INSERT INTO import_operation_receipts
            (id, batch_id, sequence, entry_id, operation, request_id, result,
             receipt_checksum)
          VALUES
            (${crossBatch.id}, ${crossBatch.batchId}, ${crossBatch.sequence},
             ${crossBatch.entryId}, 'apply', ${crossBatch.requestId},
             'created', ${"3".repeat(64)})
        `,
          /import_receipts_entry_sequence_batch_fk|foreign key/i,
        );
        const wrongSequence = receiptValues(batchA, entryA, 2, randomUUID());
        await assert.rejects(
          database.sql`
          INSERT INTO import_operation_receipts
            (id, batch_id, sequence, entry_id, operation, request_id, result,
             receipt_checksum)
          VALUES
            (${wrongSequence.id}, ${wrongSequence.batchId}, ${wrongSequence.sequence},
             ${wrongSequence.entryId}, 'apply', ${wrongSequence.requestId},
             'created', ${"4".repeat(64)})
        `,
          /import_receipts_sequence_batch_fk|foreign key/i,
        );
        const valid = receiptValues(batchA, entryA, 1, randomUUID());
        await database.sql`
        INSERT INTO import_operation_receipts
          (id, batch_id, sequence, entry_id, operation, request_id, result,
           receipt_checksum)
        VALUES
          (${valid.id}, ${valid.batchId}, ${valid.sequence}, ${valid.entryId},
           'apply', ${valid.requestId}, 'created', ${"5".repeat(64)})
      `;
        await assert.rejects(
          database.sql`
          UPDATE import_operation_receipts
          SET result = 'failed' WHERE id = ${valid.id}
        `,
          /append-only/,
        );
        await assert.rejects(
          database.sql`DELETE FROM import_operation_receipts WHERE id = ${valid.id}`,
          /append-only/,
        );
        const [retained] = await database.sql`
        SELECT result FROM import_operation_receipts WHERE id = ${valid.id}
      `;
        assert.equal(retained.result, "created");
      },
    );
  },
);

test(
  "M26 ledger enforces authoritative permission and terminal transitions",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    await withDisposableDatabase("momentum_m26_ledger", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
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
          {
            sourceKey: "vault:projects/Project Alpha.md",
            entryKind: "project",
            sourcePath: "projects/Project Alpha.md",
            sourceChecksum:
              "0f702fa91a5b6d69e3d7c532ddd343501eee5bde5f3b129e0a711f1e1688f3eb",
            decision: "create",
            destinationKind: "project",
            mapping: { name: "Project Alpha" },
          },
        ],
      });
      const tamperedPlan = structuredClone(plan);
      tamperedPlan.batch.permissionSnapshot.fixtureRoot = "workspace";
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.persistSyntheticPlanInTransaction(tx, tamperedPlan, {
            projects: 1,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      const tamperedEntryPlan = structuredClone(plan);
      tamperedEntryPlan.entries[0].sourceChecksum = "a".repeat(64);
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.persistSyntheticPlanInTransaction(tx, tamperedEntryPlan, {
            projects: 1,
          }),
        ),
        (error) => error?.code === "fixture-entry-mismatch",
      );
      const result = await database.sql.begin((tx) =>
        ledger.beginSyntheticApplyInTransaction(tx, {
          scope,
          plan: {
            ...plan,
            batch: {
              ...plan.batch,
              permissionSnapshot: Object.fromEntries(
                Object.entries(plan.batch.permissionSnapshot).reverse(),
              ),
            },
          },
          expectedCounts: { projects: 1 },
          leaseOwner: "m26-db-test",
          leaseMs: 60_000,
        }),
      );
      assert.equal(typeof result.batch.leaseFence, "number");
      assert.equal(Number.isSafeInteger(result.batch.leaseFence), true);
      const [batchShape] = await database.sql`
        SELECT permission_snapshot, expected_counts
        FROM import_batches
        WHERE id = ${plan.batch.id}
      `;
      assert.equal(typeof batchShape.permission_snapshot, "object");
      assert.equal(Array.isArray(batchShape.permission_snapshot), false);
      assert.equal(typeof batchShape.expected_counts, "object");
      assert.equal(Array.isArray(batchShape.expected_counts), false);
      const [entryShape] = await database.sql`
        SELECT candidate_destinations, provenance
        FROM import_ledger_entries
        WHERE batch_id = ${plan.batch.id} AND source_key = ${plan.entries[0].sourceKey}
      `;
      assert.equal(Array.isArray(entryShape.candidate_destinations), true);
      assert.equal(typeof entryShape.provenance, "object");
      assert.equal(Array.isArray(entryShape.provenance), false);
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.renewSyntheticBatchLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence + 1,
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.renewSyntheticBatchLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            leaseOwner: "wrong-owner",
            leaseFence: result.batch.leaseFence,
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.recordSyntheticOperationReceiptInTransaction(tx, {
            id: randomUUID(),
            batchId: plan.batch.id,
            sequence: 1,
            entryId: plan.entries[0].id,
            operation: "apply",
            requestId: randomUUID(),
            leaseOwner: "wrong-owner",
            leaseFence: result.batch.leaseFence,
            result: "created",
            receiptChecksum: "1".repeat(64),
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.quarantineSyntheticBlobLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            checksumSha256: "0".repeat(64),
            leaseOwner: "wrong-owner",
            leaseFence: result.batch.leaseFence,
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      const firstReceiptRequestId = randomUUID();
      const firstReceiptChecksum = synthetic.receiptChecksum({
        batchId: plan.batch.id,
        operation: "apply",
        sequence: 1,
        entryId: plan.entries[0].id,
        result: "created",
        beforeFingerprint: null,
        afterFingerprint: null,
        reasonCode: null,
      });
      await database.sql.begin((tx) =>
        ledger.recordSyntheticOperationReceiptInTransaction(tx, {
          id: randomUUID(),
          batchId: plan.batch.id,
          sequence: 1,
          entryId: plan.entries[0].id,
          operation: "apply",
          requestId: firstReceiptRequestId,
          leaseOwner: "m26-db-test",
          leaseFence: result.batch.leaseFence,
          result: "created",
          receiptChecksum: firstReceiptChecksum,
          evidence: ledger.buildSyntheticApplyReceiptEvidence({
            batchId: plan.batch.id,
            sequence: 1,
            entryId: plan.entries[0].id,
            requestId: firstReceiptRequestId,
            result: "created",
            beforeFingerprint: null,
            afterFingerprint: null,
            reasonCode: null,
          }),
        }),
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.recordSyntheticOperationReceiptInTransaction(tx, {
            id: randomUUID(),
            batchId: plan.batch.id,
            sequence: 1,
            entryId: plan.entries[0].id,
            operation: "apply",
            requestId: randomUUID(),
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
            result: "created",
            receiptChecksum: "1".repeat(64),
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      await database.sql`
        UPDATE import_batches
        SET lease_expires_at = now() - interval '1 second'
        WHERE id = ${plan.batch.id}
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.renewSyntheticBatchLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      const recovered = await database.sql.begin((tx) =>
        ledger.claimSyntheticBatchLeaseInTransaction(tx, {
          batchId: plan.batch.id,
          leaseOwner: "m26-db-test",
          leaseMs: 60_000,
        }),
      );
      const activeFence = recovered.leaseFence;
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.transitionSyntheticBatchInTransaction(tx, {
            batchId: plan.batch.id,
            fromState: "applying",
            toState: "applied",
            leaseOwner: "m26-db-test",
            leaseFence: activeFence,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT state, lease_owner FROM import_batches WHERE id=${plan.batch.id}
          `,
        ),
        [{ state: "applying", lease_owner: "m26-db-test" }],
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.acquireSyntheticBlobLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            checksumSha256: "0".repeat(64),
            sourceChecksum: "a".repeat(64),
            sourceKey: plan.entries[0].sourceKey,
            byteSize: 1,
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.recordSyntheticOperationReceiptInTransaction(tx, {
            id: randomUUID(),
            batchId: plan.batch.id,
            sequence: 1,
            entryId: plan.entries[0].id,
            operation: "apply",
            requestId: randomUUID(),
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
            result: "created",
            receiptChecksum: "1".repeat(64),
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.transitionSyntheticBatchInTransaction(tx, {
            batchId: plan.batch.id,
            fromState: "applied",
            toState: "applying",
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
    });
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  },
);
