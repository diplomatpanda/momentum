import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";
import { createJiti } from "jiti";
import {
  exportSelectedBundle,
  restoreSelectedBundle,
  validateSelectedBundle,
} from "../scripts/m20-selection.mjs";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";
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
        Array.from(
          await database.sql`
          SELECT count(*)::int AS count
            FROM import_apply_receipt_proofs
           WHERE batch_id=${plan.batch.id}
        `,
        ),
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
             SET evidence=${database.sql.json(evidence)}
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
              database.sql.json(alteredEvidence),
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
          Array.from(
            await database.sql`
            SELECT count(*)::int AS count
              FROM import_operation_receipts
             WHERE batch_id=${plan.batch.id} AND entry_id=${third.id}
          `,
          ),
          [{ count: 0 }],
        );
        assert.deepEqual(
          Array.from(
            await database.sql`
            SELECT count(*)::int AS count
              FROM import_apply_receipt_proofs
             WHERE batch_id=${plan.batch.id} AND entry_id=${third.id}
          `,
          ),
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
  "M26 fenced apply finalization attests immutable proofs and retries atomically",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    await withDisposableDatabase(
      "momentum_m26_apply_finalizer",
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
            {
              ...synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[8],
              candidateDestinations:
                synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[8].mapping
                  .candidateSourceKeys,
              reasonCode: "ambiguous-link",
              retryClass: "new-review",
            },
          ],
        });
        const expectedCounts = { projects: 1, links: 1 };
        await database.sql.begin((tx) =>
          ledger.persistSyntheticPlanInTransaction(tx, plan, expectedCounts),
        );
        const started = await database.sql.begin((tx) =>
          ledger.claimSyntheticBatchLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            leaseOwner: "finalizer-test",
            leaseMs: 60_000,
          }),
        );
        const hash = (value) =>
          createHash("sha256")
            .update(synthetic.stableJson(value), "utf8")
            .digest("hex");
        const presentSnapshot = {
          present: true,
          identity: plan.entries[0].destinationId,
          owner: "local",
          destination: plan.entries[0].destinationId,
          creationProof: plan.entries[0].requestId,
          version: 1,
          mutableFingerprint: "1".repeat(64),
        };
        const absentBeforeSnapshot = {
          present: false,
          identity: null,
          owner: null,
          destination: null,
          creationProof: null,
          version: null,
          mutableFingerprint: null,
          absenceReason: "not-created",
        };
        const unresolvedSnapshot = {
          present: false,
          identity: null,
          owner: null,
          destination: null,
          creationProof: null,
          version: null,
          mutableFingerprint: null,
          absenceReason: "unresolved",
          outcome: "unresolved",
          outcomeReason: "ambiguous-link",
        };
        const inputs = plan.entries.map((entry, index) => {
          const beforeSnapshot = absentBeforeSnapshot;
          const afterSnapshot =
            index === 0 ? presentSnapshot : unresolvedSnapshot;
          const result = index === 0 ? "created" : "unresolved";
          const beforeFingerprint = hash(beforeSnapshot);
          const afterFingerprint = hash(afterSnapshot);
          const checksum = synthetic.receiptChecksum({
            batchId: plan.batch.id,
            operation: "apply",
            sequence: entry.sequence,
            entryId: entry.id,
            result,
            beforeFingerprint,
            afterFingerprint,
            reasonCode: entry.reasonCode ?? null,
          });
          return {
            entry,
            beforeSnapshot,
            afterSnapshot,
            result,
            beforeFingerprint,
            afterFingerprint,
            checksum,
            evidence: ledger.buildSyntheticApplyReceiptEvidence({
              batchId: plan.batch.id,
              sequence: entry.sequence,
              entryId: entry.id,
              requestId: entry.requestId,
              result,
              beforeFingerprint,
              afterFingerprint,
              reasonCode: entry.reasonCode ?? null,
            }),
          };
        });
        await database.sql.begin(async (tx) => {
          for (const input of inputs) {
            await tx.unsafe(
              "UPDATE import_ledger_entries SET status=$1, before_snapshot=$2::jsonb, after_snapshot=$3::jsonb, operation_receipt_checksum=$4 WHERE batch_id=$5 AND id=$6 AND sequence=$7",
              [
                input.result === "unresolved" ? "unresolved" : "committed",
                tx.json(input.beforeSnapshot),
                tx.json(input.afterSnapshot),
                input.checksum,
                plan.batch.id,
                input.entry.id,
                input.entry.sequence,
              ],
            );
            await ledger.recordSyntheticOperationReceiptInTransaction(tx, {
              id: randomUUID(),
              batchId: plan.batch.id,
              sequence: input.entry.sequence,
              entryId: input.entry.id,
              operation: "apply",
              requestId: input.entry.requestId,
              leaseOwner: "finalizer-test",
              leaseFence: started.leaseFence,
              result: input.result,
              receiptChecksum: input.checksum,
              beforeFingerprint: input.beforeFingerprint,
              afterFingerprint: input.afterFingerprint,
              reasonCode: input.entry.reasonCode ?? null,
              evidence: input.evidence,
            });
          }
          await tx.unsafe(
            "UPDATE import_batches SET actual_counts=$1::jsonb WHERE id=$2",
            [tx.json(expectedCounts), plan.batch.id],
          );
        });

        await database.sql.unsafe(`
          CREATE FUNCTION momentum_test_fail_apply_finalizer() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.state = 'applied' THEN
              RAISE EXCEPTION 'injected finalizer failure';
            END IF;
            RETURN NEW;
          END;
          $$;
          CREATE TRIGGER momentum_test_fail_apply_finalizer
          BEFORE UPDATE ON import_batches
          FOR EACH ROW EXECUTE FUNCTION momentum_test_fail_apply_finalizer();
        `);
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.finalizeSyntheticApplyInTransaction(tx, {
              plan,
              expectedCounts,
              leaseOwner: "finalizer-test",
              leaseFence: started.leaseFence,
            }),
          ),
          /injected finalizer failure/,
        );
        const failedState = Array.from(
          await database.sql`
            SELECT state, lease_owner, lease_fence, apply_receipt_checksum
              FROM import_batches WHERE id=${plan.batch.id}
          `,
        )[0];
        assert.equal(failedState.state, "applying");
        assert.equal(failedState.lease_owner, "finalizer-test");
        assert.equal(Number(failedState.lease_fence), started.leaseFence);
        assert.equal(failedState.apply_receipt_checksum, null);
        await database.sql.unsafe(
          "DROP TRIGGER momentum_test_fail_apply_finalizer ON import_batches; DROP FUNCTION momentum_test_fail_apply_finalizer();",
        );
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.finalizeSyntheticApplyInTransaction(tx, {
              plan,
              expectedCounts,
              leaseOwner: "finalizer-test",
              leaseFence: started.leaseFence + 1,
            }),
          ),
          (error) => error?.code === "stale-fence",
        );
        const applied = await database.sql.begin((tx) =>
          ledger.finalizeSyntheticApplyInTransaction(tx, {
            plan,
            expectedCounts,
            leaseOwner: "finalizer-test",
            leaseFence: started.leaseFence,
          }),
        );
        assert.equal(applied.state, "applied");
        assert.match(applied.applyReceiptChecksum, /^[0-9a-f]{64}$/);
        assert.equal(applied.leaseOwner, null);
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.finalizeSyntheticApplyInTransaction(tx, {
              plan,
              expectedCounts,
              leaseOwner: "finalizer-test",
              leaseFence: started.leaseFence,
            }),
          ),
          (error) => error?.code === "batch-conflict",
        );
        assert.equal(applied.leaseExpiresAt, null);
      },
    );
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  },
);

test(
  "M26 finalizer attests the representative batch after an interrupted apply",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async (t) => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    const previousAssetRoot = process.env.MOMENTUM_ASSET_ROOT;
    const assetRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "momentum-m26-finalizer-assets-"),
    );
    process.env.MOMENTUM_ASSET_ROOT = assetRoot;
    process.env.MOMENTUM_ASSET_MAX_BYTES = String(512 * 1024 * 1024);
    t.after(async () => {
      await fs.rm(assetRoot, { recursive: true, force: true });
      if (previousAssetRoot === undefined)
        delete process.env.MOMENTUM_ASSET_ROOT;
      else process.env.MOMENTUM_ASSET_ROOT = previousAssetRoot;
    });
    await withDisposableDatabase(
      "momentum_m26_finalizer_e2e",
      async (database) => {
        process.env.DATABASE_URL = database.url;
        const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
        const ledger = await jiti.import("../lib/db/m26-import.ts");
        const canonical = await jiti.import("../lib/db/m26-canonical-apply.ts");
        const workspace = await jiti.import("../lib/db/m26-workspace-apply.ts");
        const attachment = await jiti.import(
          "../lib/db/m26-attachment-apply.ts",
        );
        const scope = syntheticScope(synthetic);
        const plan = synthetic.buildSyntheticImportPlan({
          scope,
          sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
          manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
          entries: synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR,
        });
        const expectedCounts = {
          projects: 2,
          quests: 2,
          notes: 2,
          links: 3,
          attachments: 1,
        };
        const started = await database.sql.begin((tx) =>
          ledger.beginSyntheticApplyInTransaction(tx, {
            scope,
            plan,
            expectedCounts,
            leaseOwner: "finalizer-e2e",
            leaseMs: 60_000,
          }),
        );
        const originalLease = {
          plan,
          batchId: plan.batch.id,
          leaseOwner: "finalizer-e2e",
          leaseFence: started.batch.leaseFence,
        };
        const sourceBodies = {
          "vault:notes/Shared Source.md": await fs
            .readFile(
              path.join(
                repoRoot,
                "tests/fixtures/vault-inventory/notes/Shared Source.md",
              ),
            )
            .then((bytes) => bytes.toString("utf8")),
          "vault:notes/Embed Note.md": await fs
            .readFile(
              path.join(
                repoRoot,
                "tests/fixtures/vault-inventory/notes/Embed Note.md",
              ),
            )
            .then((bytes) => bytes.toString("utf8")),
        };
        await database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceInTransaction(tx, originalLease),
        );
        await assert.rejects(
          (async () => {
            await database.sql.begin((tx) =>
              canonical.applySyntheticCanonicalNotesInTransaction(tx, {
                ...originalLease,
                sourceBodies,
              }),
            );
            throw new Error("lost commit response");
          })(),
          /lost commit response/,
        );
        await database.sql`
          UPDATE import_batches SET lease_expires_at=now()-interval '1 second'
          WHERE id=${plan.batch.id}
        `;
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.transitionSyntheticBatchInTransaction(tx, {
              ...originalLease,
              fromState: "applying",
              toState: "blocked",
            }),
          ),
          (error) => error?.code === "stale-fence",
        );
        const resumed = await database.sql.begin((tx) =>
          ledger.claimSyntheticBatchLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            leaseOwner: "finalizer-recovery",
            leaseMs: 60_000,
          }),
        );
        const lease = {
          plan,
          batchId: plan.batch.id,
          leaseOwner: resumed.leaseOwner,
          leaseFence: resumed.leaseFence,
        };
        assert.equal(lease.leaseFence, originalLease.leaseFence + 1);
        await assert.rejects(
          database.sql.begin((tx) =>
            workspace.applySyntheticWorkspaceInTransaction(tx, originalLease),
          ),
          (error) => error?.code === "stale-fence",
        );
        const replayedWork = await database.sql.begin((tx) =>
          workspace.applySyntheticWorkspaceInTransaction(tx, lease),
        );
        assert.equal(replayedWork.length, 4);
        const replayedNotes = await database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalNotesInTransaction(tx, {
            ...lease,
            sourceBodies,
          }),
        );
        assert.equal(replayedNotes.length, 5);
        assert.deepEqual(
          replayedNotes
            .filter((entry) => entry.result === "unresolved")
            .map((entry) => entry.destinationId),
          [null, null],
        );
        const embedNote = plan.entries.find(
          (entry) => entry.sourceKey === "vault:notes/Embed Note.md",
        );
        const attachmentEntry = plan.entries.find(
          (entry) => entry.entryKind === "attachment",
        );
        assert.ok(embedNote?.destinationId && attachmentEntry);
        const bytes = await fs.readFile(
          path.join(
            repoRoot,
            "tests/fixtures/vault-inventory/attachments/tiny.png",
          ),
        );
        await attachment.publishSyntheticAttachment({
          ...lease,
          attachmentEntry,
          itemId: embedNote.destinationId,
          bytes,
        });
        await database.sql.begin((tx) =>
          attachment.applySyntheticAttachmentInTransaction(tx, {
            ...lease,
            attachmentEntry,
            itemId: embedNote.destinationId,
          }),
        );
        const tamperedMapping = "f".repeat(64);
        await database.sql`
          UPDATE import_batches SET mapping_fingerprint=${tamperedMapping}
          WHERE id=${plan.batch.id}
        `;
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.finalizeSyntheticApplyInTransaction(tx, {
              plan,
              expectedCounts,
              leaseOwner: lease.leaseOwner,
              leaseFence: lease.leaseFence,
            }),
          ),
          (error) => error?.code === "batch-conflict",
        );
        const rejected = Array.from(
          await database.sql`
            SELECT state, lease_owner, apply_receipt_checksum
            FROM import_batches WHERE id=${plan.batch.id}
          `,
        )[0];
        assert.equal(rejected.state, "applying");
        assert.equal(rejected.lease_owner, lease.leaseOwner);
        assert.equal(rejected.apply_receipt_checksum, null);
        await database.sql`
          UPDATE import_batches SET mapping_fingerprint=${plan.batch.mappingFingerprint}
          WHERE id=${plan.batch.id}
        `;
        const applied = await database.sql.begin((tx) =>
          ledger.finalizeSyntheticApplyInTransaction(tx, {
            plan,
            expectedCounts,
            leaseOwner: lease.leaseOwner,
            leaseFence: lease.leaseFence,
          }),
        );
        assert.equal(applied.state, "applied");
        assert.match(applied.applyReceiptChecksum, /^[0-9a-f]{64}$/);
        assert.equal(applied.leaseOwner, null);
        const [coverage] = await database.sql`
          SELECT count(*)::int AS proofs,
            count(*) FILTER (WHERE p.lease_fence=${originalLease.leaseFence})::int AS retained,
            count(*) FILTER (WHERE e.status='unresolved' AND e.destination_id IS NULL)::int AS unresolved
          FROM import_apply_receipt_proofs p
          JOIN import_ledger_entries e ON e.id=p.entry_id AND e.batch_id=p.batch_id
          WHERE p.batch_id=${plan.batch.id}
        `;
        assert.deepEqual(
          { ...coverage },
          { proofs: 10, retained: 9, unresolved: 2 },
        );

        // Carry the accepted synthetic batch through the owner-selected M20
        // bundle. The batch proof checksum is re-read after restore; no live
        // lease or runner state is exported.
        if (process.platform !== "linux") return;
        const [sourceBatch] = await database.sql`
          SELECT apply_receipt_checksum
          FROM import_batches WHERE id=${plan.batch.id} AND state='applied'
        `;
        assert.match(sourceBatch.apply_receipt_checksum, /^[0-9a-f]{64}$/);
        const recoveryRoot = await fs.mkdtemp(
          path.join(os.tmpdir(), "momentum-m26-selected-recovery-"),
        );
        const selectionFile = path.join(recoveryRoot, "selection.json");
        const output = path.join(recoveryRoot, "bundle");
        const targetAssets = path.join(recoveryRoot, "target-assets");
        await fs.mkdir(targetAssets, { recursive: true, mode: 0o700 });
        await fs.writeFile(
          selectionFile,
          JSON.stringify({ version: 1, acceptedBatchIds: [plan.batch.id] }) +
            "\n",
          { mode: 0o600, flag: "wx" },
        );
        try {
          const exported = await exportSelectedBundle({
            selectionFile,
            exportRoot: recoveryRoot,
            output,
            assetRoot,
            databaseUrl: database.url,
          });
          const validated = await validateSelectedBundle(output);
          assert.equal(
            validated.manifest.selection.acceptedBatchIds[0],
            plan.batch.id,
          );
          assert.equal(validated.recordsSha256, exported.recordsSha256);
          assert.equal(validated.manifest.attachments.length, 1);

          const damaged = path.join(recoveryRoot, "damaged");
          await fs.cp(output, damaged, { recursive: true });
          const records = structuredClone(validated.records);
          const entry = records.find(
            ({ type }) => type === "import_ledger_entries",
          );
          entry.data.before_snapshot = {
            ...entry.data.before_snapshot,
            absenceReason: "synthetic proof changed",
          };
          entry.sha256 = createHash("sha256")
            .update(
              canonicalJson({
                type: entry.type,
                id: entry.id,
                data: entry.data,
              }),
            )
            .digest("hex");
          const recordsText = records.map(canonicalJson).join("\n") + "\n";
          await fs.writeFile(path.join(damaged, "records.jsonl"), recordsText);
          await fs.writeFile(
            path.join(damaged, "manifest.json"),
            JSON.stringify({
              ...validated.manifest,
              recordsSha256: createHash("sha256")
                .update(recordsText)
                .digest("hex"),
            }),
          );

          await withDisposableDatabase(
            "momentum_m20_selected_import",
            async ({ restoreSandbox, sql: restored }) => {
              await assert.rejects(
                restoreSelectedBundle({
                  sandbox: restoreSandbox,
                  bundleDirectory: damaged,
                  assetRoot: targetAssets,
                }),
                (error) => error?.code === "incomplete-apply-proof",
              );
              const [empty] =
                await restored`SELECT count(*)::int AS count FROM import_batches`;
              assert.equal(empty.count, 0);
              assert.deepEqual(await fs.readdir(targetAssets), []);
              const firstRestore = await restoreSelectedBundle({
                sandbox: restoreSandbox,
                bundleDirectory: output,
                assetRoot: targetAssets,
              });
              assert.equal(firstRestore.mode, "restored");
              const restoredImport = await jiti.import(
                "../lib/db/m26-import.ts",
              );
              await restored.begin((tx) =>
                restoredImport.assertSyntheticAppliedBatchProofInTransaction(
                  tx,
                  {
                    batchId: plan.batch.id,
                    expectedApplyReceiptChecksum:
                      sourceBatch.apply_receipt_checksum,
                  },
                ),
              );
              const attachment = validated.manifest.attachments[0];
              const relativeAsset = path.join(
                attachment.sha256.slice(0, 2),
                attachment.sha256,
              );
              const sourceBytes = await fs.readFile(
                path.join(assetRoot, relativeAsset),
              );
              const restoredBytes = await fs.readFile(
                path.join(targetAssets, relativeAsset),
              );
              assert.deepEqual(restoredBytes, sourceBytes);
              assert.equal(
                (
                  await restoreSelectedBundle({
                    sandbox: restoreSandbox,
                    bundleDirectory: output,
                    assetRoot: targetAssets,
                  })
                ).mode,
                "replay",
              );
            },
          );
        } finally {
          await fs.rm(recoveryRoot, { recursive: true, force: true });
        }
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
      const blocked = await database.sql.begin((tx) =>
        ledger.transitionSyntheticBatchInTransaction(tx, {
          batchId: plan.batch.id,
          fromState: "applying",
          toState: "blocked",
          leaseOwner: "m26-db-test",
          leaseFence: activeFence,
        }),
      );
      assert.equal(blocked.state, "blocked");
      assert.equal(blocked.leaseOwner, null);
      assert.equal(blocked.leaseExpiresAt, null);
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
