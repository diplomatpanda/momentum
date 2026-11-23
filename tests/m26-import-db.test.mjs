import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";
import { createJiti } from "jiti";
import {
  createDisposableDatabase,
  withDisposableDatabase,
} from "./disposable-database.mjs";

const jiti = createJiti(fileURLToPath(import.meta.url), {
  interopDefault: false,
  alias: {
    "server-only": path.resolve(
      "node_modules/next/dist/compiled/server-only/empty.js",
    ),
  },
});

const execute = promisify(execFile);
const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const migrationScript = path.join(repoRoot, "scripts", "migrate.mjs");

async function migrateThrough(database, lastMigration) {
  await database.sql`
    CREATE TABLE schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  const migrationDirectory = path.join(repoRoot, "migrations");
  const files = (await fs.readdir(migrationDirectory))
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .filter((file) => file.replace(/\.sql$/, "") <= lastMigration);
  for (const file of files) {
    const source = await fs.readFile(
      path.join(migrationDirectory, file),
      "utf8",
    );
    const id = file.replace(/\.sql$/, "");
    await database.sql.begin(async (tx) => {
      await tx.unsafe(source);
      await tx`INSERT INTO schema_migrations (id) VALUES (${id})`;
    });
  }
}

async function applyRemainingMigrations(database) {
  await execute(process.execPath, [migrationScript], {
    env: { ...process.env, DATABASE_URL: database.url },
    windowsHide: true,
  });
}

function syntheticScope(synthetic) {
  return {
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
}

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
  "M26 legacy apply receipts remain readable but fail closed without proof",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    const database = await createDisposableDatabase("momentum_m26_legacy", {
      migrate: false,
    });
    try {
      process.env.DATABASE_URL = database.url;
      await migrateThrough(database, "0026_synthetic_import_ledger");
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const scope = syntheticScope(synthetic);
      const plan = synthetic.buildSyntheticImportPlan({
        scope,
        sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: [synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0]],
      });
      const entry = plan.entries[0];
      await database.sql.begin((tx) =>
        ledger.persistSyntheticPlanInTransaction(tx, plan, { projects: 1 }),
      );
      const legacyReceiptChecksum = "a".repeat(64);
      await database.sql`
        INSERT INTO import_operation_receipts
          (id, batch_id, sequence, entry_id, operation, request_id,
           after_fingerprint, result, receipt_checksum)
        VALUES
          (${randomUUID()}, ${plan.batch.id}, ${entry.sequence}, ${entry.id},
           'apply', ${entry.requestId}, ${"b".repeat(64)}, 'created',
           ${legacyReceiptChecksum})
      `;
      await database.sql`
        UPDATE import_batches
           SET state='applied', applied_at=now(), updated_at=now()
         WHERE id=${plan.batch.id}
      `;

      await applyRemainingMigrations(database);
      const readable = await database.sql.begin((tx) =>
        ledger.readSyntheticApplyReceiptWithProofInTransaction(tx, {
          batchId: plan.batch.id,
          entryId: entry.id,
          sequence: entry.sequence,
        }),
      );
      assert.equal(readable?.receipt.receiptChecksum, legacyReceiptChecksum);
      assert.equal(readable?.proof, null);
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.assertSyntheticApplyReceiptProofInTransaction(tx, {
            batchId: plan.batch.id,
            entryId: entry.id,
            sequence: entry.sequence,
          }),
        ),
        (error) => error?.code === "incomplete-apply-proof",
      );
      assert.deepEqual(
        await database.sql`
          SELECT count(*)::int AS count
            FROM import_apply_receipt_proofs
           WHERE batch_id=${plan.batch.id}
        `,
        [{ count: 0 }],
      );
    } finally {
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
      await database.close();
    }
  },
);

test(
  "M26 new apply receipt proofs are bounded, immutable, and fence-bound",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    await withDisposableDatabase(
      "momentum_m26_apply_proof",
      async (database) => {
        process.env.DATABASE_URL = database.url;
        const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
        const ledger = await jiti.import("../lib/db/m26-import.ts");
        const scope = syntheticScope(synthetic);
        const plan = synthetic.buildSyntheticImportPlan({
          scope,
          sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
          manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
          entries: [
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[1],
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[2],
          ],
        });
        const started = await database.sql.begin((tx) =>
          ledger.beginSyntheticApplyInTransaction(tx, {
            scope,
            plan,
            expectedCounts: { projects: 2, notes: 1 },
            leaseOwner: "m26-proof-test",
            leaseMs: 60_000,
          }),
        );
        const entry = plan.entries[0];
        const evidence = ledger.buildSyntheticApplyReceiptEvidence({
          batchId: plan.batch.id,
          sequence: entry.sequence,
          entryId: entry.id,
          requestId: entry.requestId,
          result: "created",
          beforeFingerprint: null,
          afterFingerprint: "b".repeat(64),
          reasonCode: null,
        });
        const receipt = await database.sql.begin((tx) =>
          ledger.recordSyntheticOperationReceiptInTransaction(tx, {
            id: randomUUID(),
            batchId: plan.batch.id,
            sequence: entry.sequence,
            entryId: entry.id,
            operation: "apply",
            requestId: entry.requestId,
            leaseOwner: "m26-proof-test",
            leaseFence: started.batch.leaseFence,
            result: "created",
            receiptChecksum: synthetic.receiptChecksum({
              batchId: plan.batch.id,
              operation: "apply",
              sequence: entry.sequence,
              entryId: entry.id,
              result: "created",
              beforeFingerprint: null,
              afterFingerprint: "b".repeat(64),
              reasonCode: null,
            }),
            afterFingerprint: "b".repeat(64),
            evidence,
          }),
        );
        const readback = await database.sql.begin((tx) =>
          ledger.assertSyntheticApplyReceiptProofInTransaction(tx, {
            batchId: plan.batch.id,
            entryId: entry.id,
            sequence: entry.sequence,
          }),
        );
        assert.equal(readback.receipt.id, receipt.id);
        assert.equal(readback.proof?.leaseFence, started.batch.leaseFence);
        assert.equal(
          readback.proof?.canonicalApplyHash,
          synthetic.receiptChecksum({
            batchId: plan.batch.id,
            operation: "apply",
            sequence: entry.sequence,
            entryId: entry.id,
            result: "created",
            beforeFingerprint: null,
            afterFingerprint: "b".repeat(64),
            reasonCode: null,
          }),
        );
        assert.deepEqual(readback.proof?.evidence, evidence);

        await assert.rejects(
          database.sql`
          UPDATE import_apply_receipt_proofs
             SET evidence=${JSON.stringify(evidence)}::jsonb
           WHERE batch_id=${plan.batch.id} AND entry_id=${entry.id}
        `,
          /append-only/,
        );
        await assert.rejects(
          database.sql`
          DELETE FROM import_apply_receipt_proofs
           WHERE batch_id=${plan.batch.id} AND entry_id=${entry.id}
        `,
          /append-only/,
        );

        const second = plan.entries[1];
        const secondAfterFingerprint = "e".repeat(64);
        const secondReceiptChecksum = synthetic.receiptChecksum({
          batchId: plan.batch.id,
          operation: "apply",
          sequence: second.sequence,
          entryId: second.id,
          result: "created",
          beforeFingerprint: null,
          afterFingerprint: secondAfterFingerprint,
          reasonCode: null,
        });
        await database.sql`
          INSERT INTO import_operation_receipts
            (id, batch_id, sequence, entry_id, operation, request_id,
             after_fingerprint, result, receipt_checksum)
          VALUES
            (${randomUUID()}, ${plan.batch.id}, ${second.sequence}, ${second.id},
             'apply', ${second.requestId}, ${secondAfterFingerprint}, 'created',
             ${secondReceiptChecksum})
        `;
        const secondEvidence = ledger.buildSyntheticApplyReceiptEvidence({
          batchId: plan.batch.id,
          sequence: second.sequence,
          entryId: second.id,
          requestId: second.requestId,
          result: "created",
          beforeFingerprint: null,
          afterFingerprint: secondAfterFingerprint,
          reasonCode: null,
        });
        const alteredEvidence = { ...secondEvidence, result: "reused" };
        await assert.rejects(
          database.sql.unsafe(
            "INSERT INTO import_apply_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_apply_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
            [
              plan.batch.id,
              second.sequence,
              second.id,
              second.requestId,
              started.batch.leaseFence,
              secondReceiptChecksum,
              JSON.stringify(alteredEvidence),
            ],
          ),
          /evidence/,
        );

        const missingEvidence = { ...secondEvidence };
        delete missingEvidence.reasonCode;
        await assert.rejects(
          database.sql.unsafe(
            "INSERT INTO import_apply_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_apply_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
            [
              plan.batch.id,
              second.sequence,
              second.id,
              second.requestId,
              started.batch.leaseFence,
              secondReceiptChecksum,
              database.sql.json(missingEvidence),
            ],
          ),
          /evidence/,
        );
        await assert.rejects(
          database.sql.unsafe(
            "INSERT INTO import_apply_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_apply_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
            [
              plan.batch.id,
              second.sequence,
              second.id,
              second.requestId,
              started.batch.leaseFence + 1,
              secondReceiptChecksum,
              database.sql.json(secondEvidence),
            ],
          ),
          /fence/,
        );
        const oversizedEvidence = {
          ...secondEvidence,
          padding: "x".repeat(8200),
        };
        await assert.rejects(
          database.sql.unsafe(
            "INSERT INTO import_apply_receipt_proofs (batch_id, sequence, entry_id, request_id, lease_fence, canonical_apply_hash, evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
            [
              plan.batch.id,
              second.sequence,
              second.id,
              second.requestId,
              started.batch.leaseFence,
              secondReceiptChecksum,
              database.sql.json(oversizedEvidence),
            ],
          ),
          /evidence/,
        );

        const third = plan.entries[2];
        const thirdEvidence = ledger.buildSyntheticApplyReceiptEvidence({
          batchId: plan.batch.id,
          sequence: third.sequence,
          entryId: third.id,
          requestId: third.requestId,
          result: "created",
          beforeFingerprint: null,
          afterFingerprint: null,
          reasonCode: null,
        });
        const thirdReceiptChecksum = synthetic.receiptChecksum({
          batchId: plan.batch.id,
          operation: "apply",
          sequence: third.sequence,
          entryId: third.id,
          result: "created",
          beforeFingerprint: null,
          afterFingerprint: null,
          reasonCode: null,
        });
        await database.sql.unsafe(`
          CREATE FUNCTION momentum_test_fail_apply_proof_insert()
          RETURNS TRIGGER
          LANGUAGE plpgsql
          AS $$
          BEGIN
            RAISE EXCEPTION 'injected proof failure';
          END;
          $$;
          CREATE TRIGGER momentum_test_fail_apply_proof_insert
            BEFORE INSERT ON import_apply_receipt_proofs
            FOR EACH ROW
            EXECUTE FUNCTION momentum_test_fail_apply_proof_insert();
        `);
        const thirdReceiptInput = {
          id: randomUUID(),
          batchId: plan.batch.id,
          sequence: third.sequence,
          entryId: third.id,
          operation: "apply",
          requestId: third.requestId,
          leaseOwner: "m26-proof-test",
          leaseFence: started.batch.leaseFence,
          result: "created",
          receiptChecksum: thirdReceiptChecksum,
          evidence: thirdEvidence,
        };
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.recordSyntheticOperationReceiptInTransaction(
              tx,
              thirdReceiptInput,
            ),
          ),
          /injected proof failure/,
        );
        assert.deepEqual(
          await database.sql`
            SELECT count(*)::int AS count
              FROM import_operation_receipts
             WHERE batch_id=${plan.batch.id} AND entry_id=${third.id}
          `,
          [{ count: 0 }],
        );
        assert.deepEqual(
          await database.sql`
            SELECT count(*)::int AS count
              FROM import_apply_receipt_proofs
             WHERE batch_id=${plan.batch.id} AND entry_id=${third.id}
          `,
          [{ count: 0 }],
        );
        await database.sql.unsafe(
          "DROP TRIGGER momentum_test_fail_apply_proof_insert ON import_apply_receipt_proofs; DROP FUNCTION momentum_test_fail_apply_proof_insert();",
        );
        await database.sql.begin((tx) =>
          ledger.recordSyntheticOperationReceiptInTransaction(
            tx,
            thirdReceiptInput,
          ),
        );
        const retried = await database.sql.begin((tx) =>
          ledger.assertSyntheticApplyReceiptProofInTransaction(tx, {
            batchId: plan.batch.id,
            entryId: third.id,
            sequence: third.sequence,
          }),
        );
        assert.equal(retried.receipt.requestId, third.requestId);
        assert.equal(retried.proof?.leaseFence, started.batch.leaseFence);
        assert.equal(retried.proof?.canonicalApplyHash, thirdReceiptChecksum);
        assert.deepEqual(retried.proof?.evidence, thirdEvidence);
      },
    );
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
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
        database.sql.begin((tx) => {
          const requestId = randomUUID();
          return ledger.recordSyntheticOperationReceiptInTransaction(tx, {
            id: randomUUID(),
            batchId: plan.batch.id,
            sequence: 1,
            entryId: plan.entries[0].id,
            operation: "apply",
            requestId,
            leaseOwner: "wrong-owner",
            leaseFence: result.batch.leaseFence,
            result: "created",
            receiptChecksum: "1".repeat(64),
            evidence: ledger.buildSyntheticApplyReceiptEvidence({
              batchId: plan.batch.id,
              sequence: 1,
              entryId: plan.entries[0].id,
              requestId,
              result: "created",
              beforeFingerprint: null,
              afterFingerprint: null,
              reasonCode: null,
            }),
          });
        }),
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
        database.sql.begin((tx) => {
          const requestId = randomUUID();
          return ledger.recordSyntheticOperationReceiptInTransaction(tx, {
            id: randomUUID(),
            batchId: plan.batch.id,
            sequence: 1,
            entryId: plan.entries[0].id,
            operation: "apply",
            requestId,
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
            result: "created",
            receiptChecksum: "1".repeat(64),
            evidence: ledger.buildSyntheticApplyReceiptEvidence({
              batchId: plan.batch.id,
              sequence: 1,
              entryId: plan.entries[0].id,
              requestId,
              result: "created",
              beforeFingerprint: null,
              afterFingerprint: null,
              reasonCode: null,
            }),
          });
        }),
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
      const applied = await database.sql.begin((tx) =>
        ledger.transitionSyntheticBatchInTransaction(tx, {
          batchId: plan.batch.id,
          fromState: "applying",
          toState: "applied",
          leaseOwner: "m26-db-test",
          leaseFence: activeFence,
        }),
      );
      assert.equal(applied.state, "applied");
      assert.equal(applied.leaseOwner, null);
      assert.equal(applied.leaseExpiresAt, null);
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.claimSyntheticBatchLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            leaseOwner: "m26-db-test",
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "batch-conflict",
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
        (error) => error?.code === "batch-conflict",
      );
      await assert.rejects(
        database.sql.begin((tx) => {
          const requestId = randomUUID();
          return ledger.recordSyntheticOperationReceiptInTransaction(tx, {
            id: randomUUID(),
            batchId: plan.batch.id,
            sequence: 1,
            entryId: plan.entries[0].id,
            operation: "apply",
            requestId,
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
            result: "created",
            receiptChecksum: "1".repeat(64),
            evidence: ledger.buildSyntheticApplyReceiptEvidence({
              batchId: plan.batch.id,
              sequence: 1,
              entryId: plan.entries[0].id,
              requestId,
              result: "created",
              beforeFingerprint: null,
              afterFingerprint: null,
              reasonCode: null,
            }),
          });
        }),
        (error) => error?.code === "batch-conflict",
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
