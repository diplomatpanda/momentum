import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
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

function scope(synthetic) {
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

function digest(synthetic, value) {
  return createHash("sha256")
    .update(synthetic.stableJson(value), "utf8")
    .digest("hex");
}

async function createAppliedBatch(database, synthetic, ledger, descriptor) {
  const plan = synthetic.buildSyntheticImportPlan({
    scope: scope(synthetic),
    sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
    manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
    entries: [descriptor],
  });
  const entry = plan.entries[0];
  const expectedCounts = { [`${entry.entryKind}s`]: 1 };
  const beforeSnapshot = {
    present: false,
    identity: null,
    owner: null,
    destination: null,
    creationProof: null,
    version: null,
    mutableFingerprint: null,
    absenceReason: "not-created",
  };
  const afterSnapshot = {
    present: true,
    identity: entry.destinationId,
    owner: "local",
    destination: entry.destinationId,
    creationProof: entry.requestId,
    version: 1,
    mutableFingerprint: "1".repeat(64),
  };
  await database.sql.begin(async (tx) => {
    await ledger.persistSyntheticPlanInTransaction(tx, plan, expectedCounts);
    const started = await ledger.claimSyntheticBatchLeaseInTransaction(tx, {
      batchId: plan.batch.id,
      leaseOwner: "apply-owner",
      leaseMs: 60_000,
    });
    const beforeFingerprint = digest(synthetic, beforeSnapshot);
    const afterFingerprint = digest(synthetic, afterSnapshot);
    const receiptChecksum = synthetic.receiptChecksum({
      batchId: plan.batch.id,
      operation: "apply",
      sequence: entry.sequence,
      entryId: entry.id,
      result: "created",
      beforeFingerprint,
      afterFingerprint,
      reasonCode: null,
    });
    await tx.unsafe(
      "UPDATE import_ledger_entries SET status='committed', before_snapshot=$1::jsonb, after_snapshot=$2::jsonb, operation_receipt_checksum=$3 WHERE batch_id=$4 AND id=$5",
      [
        tx.json(beforeSnapshot),
        tx.json(afterSnapshot),
        receiptChecksum,
        plan.batch.id,
        entry.id,
      ],
    );
    await ledger.recordSyntheticOperationReceiptInTransaction(tx, {
      id: randomUUID(),
      batchId: plan.batch.id,
      sequence: entry.sequence,
      entryId: entry.id,
      operation: "apply",
      requestId: entry.requestId,
      leaseOwner: "apply-owner",
      leaseFence: started.leaseFence,
      result: "created",
      receiptChecksum,
      beforeFingerprint,
      afterFingerprint,
      evidence: ledger.buildSyntheticApplyReceiptEvidence({
        batchId: plan.batch.id,
        sequence: entry.sequence,
        entryId: entry.id,
        requestId: entry.requestId,
        result: "created",
        beforeFingerprint,
        afterFingerprint,
        reasonCode: null,
      }),
    });
    await tx.unsafe(
      "UPDATE import_batches SET actual_counts=$1::jsonb WHERE id=$2",
      [tx.json(expectedCounts), plan.batch.id],
    );
    await ledger.finalizeSyntheticApplyInTransaction(tx, {
      plan,
      expectedCounts,
      leaseOwner: "apply-owner",
      leaseFence: started.leaseFence,
    });
  });
  return plan;
}

async function admitRollback(
  database,
  synthetic,
  ledger,
  plan,
  rollbackRequestId,
) {
  const applied = Array.from(
    await database.sql`
      SELECT apply_receipt_checksum
        FROM import_batches
       WHERE id=${plan.batch.id}
    `,
  )[0];
  const confirmation = {
    kind: "owner-confirmed-synthetic-rollback",
    ownerKey: "local",
    batchId: plan.batch.id,
    rollbackRequestId,
    expectedApplyReceiptChecksum: applied.apply_receipt_checksum,
    permissionVersion: synthetic.M26_PERMISSION_VERSION,
  };
  return database.sql.begin((tx) =>
    ledger.requestSyntheticRollbackInTransaction(tx, {
      batchId: plan.batch.id,
      rollbackRequestId,
      expectedApplyReceiptChecksum: applied.apply_receipt_checksum,
      ownerConfirmation: confirmation,
      leaseOwner: "rollback-owner",
      leaseMs: 60_000,
    }),
  );
}

async function writeRollbackReceipt(
  database,
  synthetic,
  ledger,
  rollback,
  state,
  { result = "archived", contradict = false } = {},
) {
  const entry = state.plan.entries[0];
  const afterSnapshot = {
    present: true,
    identity: entry.destinationId,
    owner: "local",
    destination: entry.destinationId,
    creationProof: entry.requestId,
    version: 1,
    mutableFingerprint: "1".repeat(64),
  };
  const requestId = ledger.syntheticRollbackEntryRequestId(
    state.admitted.authorization.rollbackRequestId,
    entry.id,
  );
  const expectedFingerprint = digest(synthetic, afterSnapshot);
  const observedFingerprint = digest(synthetic, afterSnapshot);
  const evidence = rollback.buildSyntheticRollbackReceiptEvidence({
    batchId: state.plan.batch.id,
    rollbackRequestId: state.admitted.authorization.rollbackRequestId,
    sequence: entry.sequence,
    entryId: entry.id,
    requestId,
    result,
    reasonCode: "test-terminal",
    leaseFence: state.admitted.batch.leaseFence,
    destinationId: entry.destinationId,
    expectedVersion: 1,
    observedVersion: result === "archived" ? 2 : 1,
    expectedFingerprint: contradict ? "f".repeat(64) : expectedFingerprint,
    observedFingerprint,
  });
  const receiptChecksum = rollback.syntheticRollbackReceiptChecksum(evidence);
  await database.sql.begin((tx) =>
    tx.unsafe(
      "INSERT INTO import_operation_receipts (id,batch_id,sequence,entry_id,operation,request_id,before_fingerprint,after_fingerprint,result,reason_code,receipt_checksum) VALUES ($1,$2,$3,$4,'rollback',$5,$6,$7,$8,$9,$10)",
      [
        randomUUID(),
        state.plan.batch.id,
        entry.sequence,
        entry.id,
        requestId,
        expectedFingerprint,
        observedFingerprint,
        result,
        "test-terminal",
        receiptChecksum,
      ],
    ),
  );
  await database.sql.begin((tx) =>
    tx.unsafe(
      "INSERT INTO import_rollback_receipt_proofs (batch_id,sequence,entry_id,request_id,lease_fence,canonical_rollback_hash,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
      [
        state.plan.batch.id,
        entry.sequence,
        entry.id,
        requestId,
        state.admitted.batch.leaseFence,
        receiptChecksum,
        tx.json(evidence),
      ],
    ),
  );
}

test(
  "M26 rollback finalizer publishes one deterministic terminal proof and replays it",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("m26_rb_finalize", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const rollback = await jiti.import("../lib/db/m26-rollback.ts");
      const plan = await createAppliedBatch(
        database,
        synthetic,
        ledger,
        synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
      );
      const admitted = await admitRollback(
        database,
        synthetic,
        ledger,
        plan,
        randomUUID(),
      );
      const state = { plan, admitted };
      await writeRollbackReceipt(database, synthetic, ledger, rollback, state);
      const input = {
        batchId: plan.batch.id,
        rollbackRequestId: admitted.authorization.rollbackRequestId,
        authorizationChecksum: admitted.authorization.confirmationChecksum,
        leaseOwner: "rollback-owner",
        leaseFence: admitted.batch.leaseFence,
      };
      const result = await database.sql.begin((tx) =>
        ledger.finalizeSyntheticRollbackInTransaction(tx, input),
      );
      assert.equal(result.replayed, false);
      assert.deepEqual(result.counts, {
        rolledBack: 1,
        conflict: 0,
        skipped: 0,
      });
      assert.match(result.attestation, /^[0-9a-f]{64}$/);
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT state, lease_owner, lease_expires_at, rollback_receipt_checksum
              FROM import_batches WHERE id=${plan.batch.id}
          `,
        )[0],
        {
          state: "rolled_back",
          lease_owner: null,
          lease_expires_at: null,
          rollback_receipt_checksum: result.attestation,
        },
      );
      assert.equal(
        Array.from(
          await database.sql`
            SELECT status FROM import_ledger_entries
             WHERE batch_id=${plan.batch.id} AND id=${plan.entries[0].id}
          `,
        )[0].status,
        "rolled_back",
      );
      const replay = await database.sql.begin((tx) =>
        ledger.finalizeSyntheticRollbackInTransaction(tx, input),
      );
      assert.equal(replay.replayed, true);
      assert.equal(replay.attestation, result.attestation);
    });
  },
);

test(
  "M26 rollback finalizer keeps reconciling when a rollback proof is missing",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m26_rb_finalize_missing",
      async (database) => {
        process.env.DATABASE_URL = database.url;
        const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
        const ledger = await jiti.import("../lib/db/m26-import.ts");
        const plan = await createAppliedBatch(
          database,
          synthetic,
          ledger,
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
        );
        const admitted = await admitRollback(
          database,
          synthetic,
          ledger,
          plan,
          randomUUID(),
        );
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.finalizeSyntheticRollbackInTransaction(tx, {
              batchId: plan.batch.id,
              rollbackRequestId: admitted.authorization.rollbackRequestId,
              authorizationChecksum:
                admitted.authorization.confirmationChecksum,
              leaseOwner: "rollback-owner",
              leaseFence: admitted.batch.leaseFence,
            }),
          ),
          (error) => error?.code === "incomplete-rollback-proof",
        );
        assert.deepEqual(
          Array.from(
            await database.sql`SELECT state, rollback_receipt_checksum FROM import_batches WHERE id=${plan.batch.id}`,
          )[0],
          { state: "reconciling", rollback_receipt_checksum: null },
        );
      },
    );
  },
);

test(
  "M26 rollback finalizer rejects contradicted proof without leaving reconciling",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m26_rb_finalize_contradiction",
      async (database) => {
        process.env.DATABASE_URL = database.url;
        const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
        const ledger = await jiti.import("../lib/db/m26-import.ts");
        const rollback = await jiti.import("../lib/db/m26-rollback.ts");
        const plan = await createAppliedBatch(
          database,
          synthetic,
          ledger,
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
        );
        const admitted = await admitRollback(
          database,
          synthetic,
          ledger,
          plan,
          randomUUID(),
        );
        await writeRollbackReceipt(
          database,
          synthetic,
          ledger,
          rollback,
          {
            plan,
            admitted,
          },
          { contradict: true },
        );
        await assert.rejects(
          database.sql.begin((tx) =>
            ledger.finalizeSyntheticRollbackInTransaction(tx, {
              batchId: plan.batch.id,
              rollbackRequestId: admitted.authorization.rollbackRequestId,
              authorizationChecksum:
                admitted.authorization.confirmationChecksum,
              leaseOwner: "rollback-owner",
              leaseFence: admitted.batch.leaseFence,
            }),
          ),
          (error) => error?.code === "batch-conflict",
        );
        assert.equal(
          Array.from(
            await database.sql`SELECT state FROM import_batches WHERE id=${plan.batch.id}`,
          )[0].state,
          "reconciling",
        );
      },
    );
  },
);

test(
  "M26 rollback finalizer rejects a stale lease before terminal mutation",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("m26_rb_finalize_stale", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const rollback = await jiti.import("../lib/db/m26-rollback.ts");
      const plan = await createAppliedBatch(
        database,
        synthetic,
        ledger,
        synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
      );
      const admitted = await admitRollback(
        database,
        synthetic,
        ledger,
        plan,
        randomUUID(),
      );
      await writeRollbackReceipt(database, synthetic, ledger, rollback, {
        plan,
        admitted,
      });
      await database.sql`
        UPDATE import_batches SET lease_expires_at=now() - interval '1 second'
         WHERE id=${plan.batch.id}
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.finalizeSyntheticRollbackInTransaction(tx, {
            batchId: plan.batch.id,
            rollbackRequestId: admitted.authorization.rollbackRequestId,
            authorizationChecksum: admitted.authorization.confirmationChecksum,
            leaseOwner: "rollback-owner",
            leaseFence: admitted.batch.leaseFence,
          }),
        ),
        (error) => error?.code === "lease-expired",
      );
      assert.equal(
        Array.from(
          await database.sql`SELECT state FROM import_batches WHERE id=${plan.batch.id}`,
        )[0].state,
        "reconciling",
      );
    });
  },
);

test("M26 rollback intent binds UUIDv5 batch and UUIDv4 request identities", async () => {
  const ledger = await jiti.import("../lib/db/m26-import.ts");
  const confirmation = {
    kind: "owner-confirmed-synthetic-rollback",
    ownerKey: "local",
    batchId: "11111111-1111-5111-8111-111111111111",
    rollbackRequestId: "22222222-2222-4222-8222-222222222222",
    expectedApplyReceiptChecksum: "a".repeat(64),
    permissionVersion: "M26-02-permission-v1",
  };
  assert.doesNotThrow(() =>
    ledger.assertSyntheticRollbackOwnerConfirmation(confirmation),
  );
  assert.throws(
    () =>
      ledger.assertSyntheticRollbackOwnerConfirmation({
        ...confirmation,
        batchId: "11111111-1111-4111-8111-111111111111",
      }),
    (error) => error?.code === "owner-confirmation-required",
  );
  assert.throws(
    () =>
      ledger.assertSyntheticRollbackOwnerConfirmation({
        ...confirmation,
        rollbackRequestId: "22222222-2222-5111-8222-222222222222",
      }),
    (error) => error?.code === "owner-confirmation-required",
  );
});

test(
  "M26 rollback admission is owner-confirmed, durable, and fenced",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_admit", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const plan = synthetic.buildSyntheticImportPlan({
        scope: scope(synthetic),
        sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: [synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0]],
      });
      const entry = plan.entries[0];
      const beforeSnapshot = {
        present: false,
        identity: null,
        owner: null,
        destination: null,
        creationProof: null,
        version: null,
        mutableFingerprint: null,
        absenceReason: "not-created",
      };
      const afterSnapshot = {
        present: true,
        identity: entry.destinationId,
        owner: "local",
        destination: entry.destinationId,
        creationProof: entry.requestId,
        version: 1,
        mutableFingerprint: "1".repeat(64),
      };
      await database.sql.begin(async (tx) => {
        await ledger.persistSyntheticPlanInTransaction(tx, plan, {
          projects: 1,
        });
        const started = await ledger.claimSyntheticBatchLeaseInTransaction(tx, {
          batchId: plan.batch.id,
          leaseOwner: "apply-owner",
          leaseMs: 60_000,
        });
        const beforeFingerprint = digest(synthetic, beforeSnapshot);
        const afterFingerprint = digest(synthetic, afterSnapshot);
        const receiptChecksum = synthetic.receiptChecksum({
          batchId: plan.batch.id,
          operation: "apply",
          sequence: entry.sequence,
          entryId: entry.id,
          result: "created",
          beforeFingerprint,
          afterFingerprint,
          reasonCode: null,
        });
        await tx.unsafe(
          "UPDATE import_ledger_entries SET status='committed', before_snapshot=$1::jsonb, after_snapshot=$2::jsonb, operation_receipt_checksum=$3 WHERE batch_id=$4 AND id=$5",
          [
            tx.json(beforeSnapshot),
            tx.json(afterSnapshot),
            receiptChecksum,
            plan.batch.id,
            entry.id,
          ],
        );
        await ledger.recordSyntheticOperationReceiptInTransaction(tx, {
          id: randomUUID(),
          batchId: plan.batch.id,
          sequence: entry.sequence,
          entryId: entry.id,
          operation: "apply",
          requestId: entry.requestId,
          leaseOwner: "apply-owner",
          leaseFence: started.leaseFence,
          result: "created",
          receiptChecksum,
          beforeFingerprint,
          afterFingerprint,
          evidence: ledger.buildSyntheticApplyReceiptEvidence({
            batchId: plan.batch.id,
            sequence: entry.sequence,
            entryId: entry.id,
            requestId: entry.requestId,
            result: "created",
            beforeFingerprint,
            afterFingerprint,
            reasonCode: null,
          }),
        });
        await tx.unsafe(
          "UPDATE import_batches SET actual_counts=$1::jsonb WHERE id=$2",
          [tx.json({ projects: 1 }), plan.batch.id],
        );
        await ledger.finalizeSyntheticApplyInTransaction(tx, {
          plan,
          expectedCounts: { projects: 1 },
          leaseOwner: "apply-owner",
          leaseFence: started.leaseFence,
        });
      });

      const missingConfirmation = {
        batchId: plan.batch.id,
        rollbackRequestId: randomUUID(),
        expectedApplyReceiptChecksum: "0".repeat(64),
        leaseOwner: "rollback-owner",
        leaseMs: 60_000,
      };
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.requestSyntheticRollbackInTransaction(tx, {
            ...missingConfirmation,
            ownerConfirmation: undefined,
          }),
        ),
        (error) => error?.code === "owner-confirmation-required",
      );

      const applied = Array.from(
        await database.sql`
            SELECT apply_receipt_checksum
              FROM import_batches
             WHERE id=${plan.batch.id}
          `,
      )[0];
      const applyChecksum = applied.apply_receipt_checksum;
      const rollbackRequestId = randomUUID();
      const confirmation = {
        kind: "owner-confirmed-synthetic-rollback",
        ownerKey: "local",
        batchId: plan.batch.id,
        rollbackRequestId,
        expectedApplyReceiptChecksum: applyChecksum,
        permissionVersion: synthetic.M26_PERMISSION_VERSION,
      };
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.requestSyntheticRollbackInTransaction(tx, {
            batchId: plan.batch.id,
            rollbackRequestId,
            expectedApplyReceiptChecksum: "f".repeat(64),
            ownerConfirmation: {
              ...confirmation,
              expectedApplyReceiptChecksum: "f".repeat(64),
            },
            leaseOwner: "rollback-owner",
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );

      const admitted = await database.sql.begin((tx) =>
        ledger.requestSyntheticRollbackInTransaction(tx, {
          batchId: plan.batch.id,
          rollbackRequestId,
          expectedApplyReceiptChecksum: applyChecksum,
          ownerConfirmation: confirmation,
          leaseOwner: "rollback-owner",
          leaseMs: 60_000,
        }),
      );
      assert.equal(admitted.batch.state, "reconciling");
      assert.equal(admitted.replayed, false);
      assert.equal(admitted.authorization.rollbackRequestId, rollbackRequestId);

      assert.equal(admitted.authorization.applyLeaseFence, 1);
      assert.match(
        admitted.authorization.ledgerAuthorityChecksum,
        /^[0-9a-f]{64}$/,
      );

      const duplicate = await database.sql.begin((tx) =>
        ledger.requestSyntheticRollbackInTransaction(tx, {
          batchId: plan.batch.id,
          rollbackRequestId,
          expectedApplyReceiptChecksum: applyChecksum,
          ownerConfirmation: confirmation,
          leaseOwner: "other-owner",
          leaseMs: 60_000,
        }),
      );
      assert.equal(duplicate.replayed, true);
      assert.equal(duplicate.batch.leaseFence, admitted.batch.leaseFence);
      assert.equal(
        duplicate.authorization.ledgerAuthorityChecksum,
        admitted.authorization.ledgerAuthorityChecksum,
      );

      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.claimSyntheticRollbackLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            rollbackRequestId,
            expectedApplyReceiptChecksum: applyChecksum,
            authorizationChecksum: admitted.authorization.confirmationChecksum,
            leaseOwner: "other-owner",
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );

      await database.sql`
          UPDATE import_batches
             SET lease_expires_at=now()-interval '1 second'
           WHERE id=${plan.batch.id}
        `;
      const recovered = await database.sql.begin((tx) =>
        ledger.claimSyntheticRollbackLeaseInTransaction(tx, {
          batchId: plan.batch.id,
          rollbackRequestId,
          expectedApplyReceiptChecksum: applyChecksum,
          authorizationChecksum: admitted.authorization.confirmationChecksum,
          leaseOwner: "recovery-owner",
          leaseMs: 60_000,
        }),
      );
      assert.equal(recovered.batch.leaseFence, admitted.batch.leaseFence + 1);

      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.assertSyntheticRollbackLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            rollbackRequestId,
            authorizationChecksum: admitted.authorization.confirmationChecksum,
            leaseOwner: "rollback-owner",
            leaseFence: admitted.batch.leaseFence,
          }),
        ),
        (error) => error?.code === "stale-fence",
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          ledger.claimSyntheticRollbackLeaseInTransaction(tx, {
            batchId: plan.batch.id,
            rollbackRequestId,
            expectedApplyReceiptChecksum: applyChecksum,
            authorizationChecksum: "e".repeat(64),
            leaseOwner: "third-owner",
            leaseMs: 60_000,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
    });
  },
);

test(
  "M26 rollback request UUID cannot be reused across applied batches",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_cross_batch", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const first = await createAppliedBatch(
        database,
        synthetic,
        ledger,
        synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
      );
      const second = await createAppliedBatch(
        database,
        synthetic,
        ledger,
        synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[1],
      );
      const rollbackRequestId = randomUUID();
      await admitRollback(
        database,
        synthetic,
        ledger,
        first,
        rollbackRequestId,
      );
      await assert.rejects(
        admitRollback(database, synthetic, ledger, second, rollbackRequestId),
        (error) => error?.code === "batch-conflict",
      );
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT state, lease_owner
              FROM import_batches
             WHERE id=${second.batch.id}
          `,
        ),
        [{ state: "applied", lease_owner: null }],
      );
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT count(*)::int AS count
              FROM import_rollback_authorizations
             WHERE batch_id=${second.batch.id}
          `,
        ),
        [{ count: 0 }],
      );
    });
  },
);

test(
  "M26 rollback recovery rejects post-admission authority drift",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const tamperCases = [
      {
        name: "observed version",
        tamper: async (database, plan) => {
          await database.sql`
            UPDATE import_ledger_entries
               SET observed_version=7
             WHERE batch_id=${plan.batch.id}
          `;
        },
        restore: async (database, plan) => {
          await database.sql`
            UPDATE import_ledger_entries
               SET observed_version=NULL
             WHERE batch_id=${plan.batch.id}
          `;
        },
      },
      {
        name: "descriptor authority",
        tamper: async (database, plan) => {
          await database.sql`
            UPDATE import_ledger_entries
               SET candidate_destinations='["tampered"]'::jsonb
             WHERE batch_id=${plan.batch.id}
          `;
        },
        restore: async (database, plan) => {
          await database.sql`
            UPDATE import_ledger_entries
               SET candidate_destinations='[]'::jsonb
             WHERE batch_id=${plan.batch.id}
          `;
        },
      },
      {
        name: "permission snapshot",
        tamper: async (database, plan) => {
          await database.sql`
            UPDATE import_batches
               SET permission_snapshot=jsonb_set(permission_snapshot, '{version}', '"tampered"'::jsonb)
             WHERE id=${plan.batch.id}
          `;
        },
        restore: async (database, plan, synthetic) => {
          await database.sql`
            UPDATE import_batches
               SET permission_snapshot=${JSON.stringify(synthetic.M26_SYNTHETIC_PERMISSION_SNAPSHOT)}::jsonb
             WHERE id=${plan.batch.id}
          `;
        },
      },
      {
        name: "batch counts",
        tamper: async (database, plan) => {
          await database.sql`
            UPDATE import_batches
               SET expected_counts='{"projects":2}'::jsonb,
                   actual_counts='{"projects":2}'::jsonb
             WHERE id=${plan.batch.id}
          `;
        },
        restore: async (database, plan) => {
          await database.sql`
            UPDATE import_batches
               SET expected_counts='{"projects":1}'::jsonb,
                   actual_counts='{"projects":1}'::jsonb
             WHERE id=${plan.batch.id}
          `;
        },
      },
      {
        name: "persisted authority checksum",
        tamper: async (database, plan) => {
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations DISABLE TRIGGER import_rollback_authorizations_append_only",
          );
          await database.sql`
            UPDATE import_rollback_authorizations
               SET ledger_authority_checksum=${"e".repeat(64)}
             WHERE batch_id=${plan.batch.id}
          `;
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations ENABLE TRIGGER import_rollback_authorizations_append_only",
          );
        },
        restore: async (database, plan, synthetic, original) => {
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations DISABLE TRIGGER import_rollback_authorizations_append_only",
          );
          await database.sql`
            UPDATE import_rollback_authorizations
               SET ledger_authority_checksum=${original.ledgerAuthorityChecksum}
             WHERE batch_id=${plan.batch.id}
          `;
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations ENABLE TRIGGER import_rollback_authorizations_append_only",
          );
        },
      },
      {
        name: "persisted confirmation checksum",
        tamper: async (database, plan) => {
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations DISABLE TRIGGER import_rollback_authorizations_append_only",
          );
          await database.sql`
            UPDATE import_rollback_authorizations
               SET confirmation_checksum=${"f".repeat(64)}
             WHERE batch_id=${plan.batch.id}
          `;
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations ENABLE TRIGGER import_rollback_authorizations_append_only",
          );
        },
        restore: async (database, plan, synthetic, original) => {
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations DISABLE TRIGGER import_rollback_authorizations_append_only",
          );
          await database.sql`
            UPDATE import_rollback_authorizations
               SET confirmation_checksum=${original.confirmationChecksum}
             WHERE batch_id=${plan.batch.id}
          `;
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations ENABLE TRIGGER import_rollback_authorizations_append_only",
          );
        },
      },
      {
        name: "persisted apply fence",
        tamper: async (database, plan) => {
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations DISABLE TRIGGER import_rollback_authorizations_append_only",
          );
          await database.sql`
            UPDATE import_rollback_authorizations
               SET apply_lease_fence=apply_lease_fence + 1
             WHERE batch_id=${plan.batch.id}
          `;
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations ENABLE TRIGGER import_rollback_authorizations_append_only",
          );
        },
        restore: async (database, plan, synthetic, original) => {
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations DISABLE TRIGGER import_rollback_authorizations_append_only",
          );
          await database.sql`
            UPDATE import_rollback_authorizations
               SET apply_lease_fence=${original.applyLeaseFence}
             WHERE batch_id=${plan.batch.id}
          `;
          await database.sql.unsafe(
            "ALTER TABLE import_rollback_authorizations ENABLE TRIGGER import_rollback_authorizations_append_only",
          );
        },
      },
    ];
    for (const [tamperIndex, tamperCase] of tamperCases.entries()) {
      await withDisposableDatabase(
        `m26_rbt_${tamperIndex}`,
        async (database) => {
          process.env.DATABASE_URL = database.url;
          const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
          const ledger = await jiti.import("../lib/db/m26-import.ts");
          const plan = await createAppliedBatch(
            database,
            synthetic,
            ledger,
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0],
          );
          const admitted = await admitRollback(
            database,
            synthetic,
            ledger,
            plan,
            randomUUID(),
          );
          await tamperCase.tamper(database, plan, synthetic);
          await database.sql`
            UPDATE import_batches
               SET lease_expires_at=now()-interval '1 second'
             WHERE id=${plan.batch.id}
          `;
          await assert.rejects(
            database.sql.begin((tx) =>
              ledger.claimSyntheticRollbackLeaseInTransaction(tx, {
                batchId: plan.batch.id,
                rollbackRequestId: admitted.authorization.rollbackRequestId,
                expectedApplyReceiptChecksum:
                  admitted.authorization.applyReceiptChecksum,
                authorizationChecksum:
                  admitted.authorization.confirmationChecksum,
                leaseOwner: "recovery-owner",
                leaseMs: 60_000,
              }),
            ),
            (error) => error?.code === "batch-conflict",
          );
          await tamperCase.restore(
            database,
            plan,
            synthetic,
            admitted.authorization,
          );
          const state = Array.from(
            await database.sql`
              SELECT state, lease_fence, lease_owner
                FROM import_batches
               WHERE id=${plan.batch.id}
            `,
          )[0];
          assert.equal(state.state, "reconciling");
          assert.equal(
            String(state.lease_fence),
            String(admitted.batch.leaseFence),
          );
          assert.equal(state.lease_owner, "rollback-owner");
        },
      );
    }
  },
);
