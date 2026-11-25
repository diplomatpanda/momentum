import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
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

const fixtureRoot = path.resolve("tests/fixtures/vault-inventory");
const readFixture = (relativePath) =>
  readFileSync(path.join(fixtureRoot, relativePath), "utf8");
const plainRows = (rows) => Array.from(rows, (row) => ({ ...row }));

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

async function setup(database) {
  process.env.DATABASE_URL = database.url;
  const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
  const ledger = await jiti.import("../lib/db/m26-import.ts");
  const canonical = await jiti.import("../lib/db/m26-canonical-apply.ts");
  const rollback = await jiti.import("../lib/db/m26-rollback.ts");
  const plan = synthetic.buildSyntheticImportPlan({
    scope: scope(synthetic),
    sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
    manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
    entries: [
      synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[2],
      synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[3],
      synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[6],
    ],
  });
  const sourceBodies = {
    "vault:notes/Shared Source.md": readFixture("notes/Shared Source.md"),
    "vault:notes/Embed Note.md": readFixture("notes/Embed Note.md"),
  };
  const started = await database.sql.begin((tx) =>
    ledger.beginSyntheticApplyInTransaction(tx, {
      scope: scope(synthetic),
      plan,
      expectedCounts: { notes: 2, links: 1 },
      leaseOwner: "relation-apply-owner",
      leaseMs: 60_000,
    }),
  );
  const lease = {
    plan,
    batchId: plan.batch.id,
    leaseOwner: "relation-apply-owner",
    leaseFence: started.batch.leaseFence,
    sourceBodies,
  };
  await database.sql.begin((tx) =>
    canonical.applySyntheticCanonicalNotesInTransaction(tx, lease),
  );
  await database.sql.begin((tx) =>
    ledger.finalizeSyntheticApplyInTransaction(tx, {
      plan,
      expectedCounts: { notes: 2, links: 1 },
      leaseOwner: lease.leaseOwner,
      leaseFence: lease.leaseFence,
    }),
  );
  const applied = Array.from(
    await database.sql`
      SELECT apply_receipt_checksum
        FROM import_batches
       WHERE id=${plan.batch.id}
    `,
  )[0];
  const rollbackRequestId = randomUUID();
  const confirmation = {
    kind: "owner-confirmed-synthetic-rollback",
    ownerKey: "local",
    batchId: plan.batch.id,
    rollbackRequestId,
    expectedApplyReceiptChecksum: applied.apply_receipt_checksum,
    permissionVersion: synthetic.M26_PERMISSION_VERSION,
  };
  const admitted = await database.sql.begin((tx) =>
    ledger.requestSyntheticRollbackInTransaction(tx, {
      batchId: plan.batch.id,
      rollbackRequestId,
      expectedApplyReceiptChecksum: applied.apply_receipt_checksum,
      ownerConfirmation: confirmation,
      leaseOwner: "relation-rollback-owner",
      leaseMs: 60_000,
    }),
  );
  const link = plan.entries.find((entry) => entry.entryKind === "link");
  assert.ok(link);
  const note = plan.entries.find(
    (entry) =>
      entry.entryKind === "note" && entry.sourceKey.includes("Shared Source"),
  );
  assert.ok(note);
  return { synthetic, ledger, rollback, plan, link, note, admitted };
}

async function setupAttachment(database) {
  const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
  const ledger = await jiti.import("../lib/db/m26-import.ts");
  const canonical = await jiti.import("../lib/db/m26-canonical-apply.ts");
  const attachment = await jiti.import("../lib/db/m26-attachment-apply.ts");
  const rollback = await jiti.import("../lib/db/m26-rollback.ts");
  const assets = await jiti.import("../lib/asset-storage.ts");
  const plan = synthetic.buildSyntheticImportPlan({
    scope: scope(synthetic),
    sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
    manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
    entries: [
      synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[2],
      synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[3],
      synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[7],
    ],
  });
  const sourceBodies = {
    "vault:notes/Shared Source.md": readFixture("notes/Shared Source.md"),
    "vault:notes/Embed Note.md": readFixture("notes/Embed Note.md"),
  };
  const expectedCounts = { notes: 2, attachments: 1 };
  const started = await database.sql.begin((tx) =>
    ledger.beginSyntheticApplyInTransaction(tx, {
      scope: scope(synthetic),
      plan,
      expectedCounts,
      leaseOwner: "attachment-apply-owner",
      leaseMs: 60_000,
    }),
  );
  const lease = {
    plan,
    batchId: plan.batch.id,
    leaseOwner: "attachment-apply-owner",
    leaseFence: started.batch.leaseFence,
  };
  await database.sql.begin((tx) =>
    canonical.applySyntheticCanonicalNotesInTransaction(tx, {
      ...lease,
      sourceBodies,
    }),
  );
  const attachmentEntry = plan.entries.find(
    (entry) => entry.entryKind === "attachment",
  );
  const embedNote = plan.entries.find(
    (entry) => entry.sourceKey === "vault:notes/Embed Note.md",
  );
  assert.ok(attachmentEntry && embedNote?.destinationId);
  const bytes = readFileSync(path.join(fixtureRoot, "attachments/tiny.png"));
  await database.sql.begin((tx) =>
    ledger.acquireSyntheticBlobLeaseInTransaction(tx, {
      batchId: lease.batchId,
      checksumSha256: attachmentEntry.mapping.blobChecksum,
      sourceChecksum: attachmentEntry.sourceChecksum,
      sourceKey: attachmentEntry.sourceKey,
      byteSize: bytes.byteLength,
      leaseOwner: lease.leaseOwner,
      leaseFence: lease.leaseFence,
      leaseMs: 60_000,
    }),
  );
  const checksum = attachmentEntry.mapping.blobChecksum;
  await assets.publishAssetBytes(bytes, checksum);
  await database.sql`
    INSERT INTO content_asset_blobs
      (owner_key, checksum_sha256, byte_size, state, published_at)
    VALUES ('local', ${checksum}, ${bytes.byteLength}, 'published', now())
  `;
  await database.sql.begin((tx) =>
    attachment.applySyntheticAttachmentInTransaction(tx, {
      ...lease,
      attachmentEntry,
      itemId: embedNote.destinationId,
    }),
  );
  const applied = await database.sql.begin((tx) =>
    ledger.finalizeSyntheticApplyInTransaction(tx, {
      plan,
      expectedCounts,
      leaseOwner: lease.leaseOwner,
      leaseFence: lease.leaseFence,
    }),
  );
  const rollbackRequestId = randomUUID();
  const admitted = await database.sql.begin((tx) =>
    ledger.requestSyntheticRollbackInTransaction(tx, {
      batchId: plan.batch.id,
      rollbackRequestId,
      expectedApplyReceiptChecksum: applied.applyReceiptChecksum,
      ownerConfirmation: {
        kind: "owner-confirmed-synthetic-rollback",
        ownerKey: "local",
        batchId: plan.batch.id,
        rollbackRequestId,
        expectedApplyReceiptChecksum: applied.applyReceiptChecksum,
        permissionVersion: synthetic.M26_PERMISSION_VERSION,
      },
      leaseOwner: "attachment-rollback-owner",
      leaseMs: 60_000,
    }),
  );
  return {
    synthetic,
    rollback,
    plan,
    admitted,
    rollbackRequestId,
    attachmentEntry,
    assets,
    checksum,
  };
}

for (const [name, mutate, expectedResult] of [
  [
    "edited caption and version",
    async (database, state) => {
      await database.sql`
        UPDATE content_item_attachments
           SET caption='Owner edit', version=version+1
         WHERE id=${state.attachmentEntry.destinationId}
      `;
    },
    "conflict",
  ],
  [
    "shared source reference",
    async (database, state) => {
      const sharedItemId = randomUUID();
      const sharedAttachmentId = randomUUID();
      await database.sql`
        INSERT INTO content_items
          (id, owner_key, request_id, kind, title, body, status,
           captured_at, created_at, updated_at, version)
        VALUES
          (${sharedItemId}, 'local', ${randomUUID()}, 'Note',
           'Shared attachment source', 'fixture', 'active', now(), now(), now(), 1)
      `;
      await database.sql`
        INSERT INTO content_item_attachments
          (id, owner_key, content_item_id, source_key, original_reference,
           source_media_type, detected_media_type, checksum_sha256,
           byte_size, position, caption, version)
        SELECT ${sharedAttachmentId}, 'local', ${sharedItemId},
               'm26:shared-attachment', original_reference,
               source_media_type, detected_media_type, checksum_sha256,
               byte_size, 0, caption, 1
          FROM content_item_attachments
         WHERE id=${state.attachmentEntry.destinationId}
      `;
    },
    "skipped",
  ],
]) {
  test(
    `M26 attachment inverse preserves ${name}`,
    { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
    async () => {
      const assetRoot = mkdtempSync(
        path.join(os.tmpdir(), "momentum-m26-attachment-"),
      );
      const previousAssetRoot = process.env.MOMENTUM_ASSET_ROOT;
      process.env.MOMENTUM_ASSET_ROOT = assetRoot;
      try {
        await withDisposableDatabase(
          `m26_rba_${name.replace(/\s+/g, "_").slice(0, 20)}`,
          async (database) => {
            const state = await setupAttachment(database);
            await mutate(database, state);
            const result = await database.sql.begin((tx) =>
              state.rollback.rollbackSyntheticAttachmentInTransaction(tx, {
                batchId: state.plan.batch.id,
                rollbackRequestId: state.rollbackRequestId,
                authorizationChecksum:
                  state.admitted.authorization.confirmationChecksum,
                leaseOwner: "attachment-rollback-owner",
                leaseFence: state.admitted.batch.leaseFence,
                entryId: state.attachmentEntry.id,
                sequence: state.attachmentEntry.sequence,
              }),
            );
            assert.equal(result.result, expectedResult);
            assert.equal(
              Array.from(
                await database.sql`
                SELECT count(*)::int AS count FROM content_item_attachments
                 WHERE id=${state.attachmentEntry.destinationId}
              `,
              )[0].count,
              1,
            );
            assert.equal(
              Array.from(
                await database.sql`
                SELECT count(*)::int AS count FROM content_asset_blobs
                 WHERE checksum_sha256=${state.attachmentEntry.mapping.blobChecksum}
              `,
              )[0].count,
              1,
            );
            assert.equal(
              await state.assets.hasPublishedAsset(state.checksum),
              true,
            );
          },
        );
      } finally {
        rmSync(assetRoot, { recursive: true, force: true });
        if (previousAssetRoot === undefined)
          delete process.env.MOMENTUM_ASSET_ROOT;
        else process.env.MOMENTUM_ASSET_ROOT = previousAssetRoot;
      }
    },
  );
}

function rollbackInput(setupState) {
  return {
    batchId: setupState.plan.batch.id,
    rollbackRequestId: setupState.admitted.authorization.rollbackRequestId,
    authorizationChecksum:
      setupState.admitted.authorization.confirmationChecksum,
    leaseOwner: setupState.admitted.batch.leaseOwner,
    leaseFence: setupState.admitted.batch.leaseFence,
    entryId: setupState.link.id,
    sequence: setupState.link.sequence,
  };
}

function noteRollbackInput(setupState) {
  return {
    ...rollbackInput(setupState),
    entryId: setupState.note.id,
    sequence: setupState.note.sequence,
  };
}

test(
  "M26 rollback receipt constraint keeps skipped rollback-only",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_receipt_check", async (database) => {
      const state = await setup(database);
      const constraints = Array.from(
        await database.sql`
          SELECT pg_get_constraintdef(oid) AS definition
            FROM pg_constraint
           WHERE conrelid='import_operation_receipts'::regclass
             AND conname='import_operation_receipts_result_check'
        `,
      );
      assert.equal(constraints.length, 1);
      assert.match(constraints[0].definition, /skipped/);
      assert.match(constraints[0].definition, /rollback/);
      await assert.rejects(
        database.sql.begin((tx) =>
          tx.unsafe(
            "UPDATE import_operation_receipts SET result='skipped' WHERE batch_id=$1 AND operation='apply' AND entry_id=$2",
            [state.plan.batch.id, state.note.id],
          ),
        ),
        /append-only|check|violates/i,
      );
    });
  },
);

test(
  "M26 rollback admits the pinned ten-entry apply recovered across fences",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async (t) => {
    await withDisposableDatabase("m26_rb_12_fence", async (database) => {
      const assetRoot = mkdtempSync(path.join(os.tmpdir(), "momentum-m26-rb-"));
      const previousAssetRoot = process.env.MOMENTUM_ASSET_ROOT;
      process.env.MOMENTUM_ASSET_ROOT = assetRoot;
      t.after(() => {
        rmSync(assetRoot, { recursive: true, force: true });
        if (previousAssetRoot === undefined)
          delete process.env.MOMENTUM_ASSET_ROOT;
        else process.env.MOMENTUM_ASSET_ROOT = previousAssetRoot;
      });
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const canonical = await jiti.import("../lib/db/m26-canonical-apply.ts");
      const workspace = await jiti.import("../lib/db/m26-workspace-apply.ts");
      const attachment = await jiti.import("../lib/db/m26-attachment-apply.ts");
      const rollback = await jiti.import("../lib/db/m26-rollback.ts");
      const scopeValue = scope(synthetic);
      const plan = synthetic.buildSyntheticImportPlan({
        scope: scopeValue,
        sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR.map((entry) =>
          entry.decision === "unresolved"
            ? {
                ...entry,
                candidateDestinations: entry.mapping.candidateSourceKeys,
                reasonCode: "ambiguous-link",
                retryClass: "new-review",
              }
            : entry,
        ),
      });
      const expectedCounts = {
        projects: 2,
        quests: 2,
        notes: 2,
        links: 3,
        attachments: 1,
      };
      const sourceBodies = {
        "vault:notes/Shared Source.md": readFixture("notes/Shared Source.md"),
        "vault:notes/Embed Note.md": readFixture("notes/Embed Note.md"),
      };
      const started = await database.sql.begin((tx) =>
        ledger.beginSyntheticApplyInTransaction(tx, {
          scope: scopeValue,
          plan,
          expectedCounts,
          leaseOwner: "twelve-entry-apply",
          leaseMs: 60_000,
        }),
      );
      const firstLease = {
        plan,
        batchId: plan.batch.id,
        leaseOwner: "twelve-entry-apply",
        leaseFence: started.batch.leaseFence,
      };
      await database.sql.begin((tx) =>
        workspace.applySyntheticWorkspaceInTransaction(tx, firstLease),
      );
      await database.sql.begin((tx) =>
        canonical.applySyntheticCanonicalNotesInTransaction(tx, {
          ...firstLease,
          sourceBodies,
        }),
      );
      await database.sql.begin((tx) =>
        workspace.applySyntheticProjectLibraryLinksInTransaction(
          tx,
          firstLease,
        ),
      );
      await database.sql`
        UPDATE import_batches
           SET lease_expires_at=now()-interval '1 second'
         WHERE id=${plan.batch.id}
      `;
      const resumed = await database.sql.begin((tx) =>
        ledger.claimSyntheticBatchLeaseInTransaction(tx, {
          batchId: plan.batch.id,
          leaseOwner: "twelve-entry-recovery",
          leaseMs: 60_000,
        }),
      );
      assert.equal(resumed.leaseFence, firstLease.leaseFence + 1);
      const lease = {
        plan,
        batchId: plan.batch.id,
        leaseOwner: "twelve-entry-recovery",
        leaseFence: resumed.leaseFence,
      };
      await database.sql.begin((tx) =>
        workspace.applySyntheticWorkspaceInTransaction(tx, lease),
      );
      await database.sql.begin((tx) =>
        canonical.applySyntheticCanonicalNotesInTransaction(tx, {
          ...lease,
          sourceBodies,
        }),
      );
      await database.sql.begin((tx) =>
        workspace.applySyntheticProjectLibraryLinksInTransaction(tx, lease),
      );
      const attachmentEntry = plan.entries.find(
        (entry) => entry.entryKind === "attachment",
      );
      const embedNote = plan.entries.find(
        (entry) => entry.sourceKey === "vault:notes/Embed Note.md",
      );
      assert.ok(attachmentEntry && embedNote?.destinationId);
      const bytes = readFileSync(
        path.join(fixtureRoot, "attachments/tiny.png"),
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
      const applied = await database.sql.begin((tx) =>
        ledger.finalizeSyntheticApplyInTransaction(tx, {
          plan,
          expectedCounts,
          leaseOwner: lease.leaseOwner,
          leaseFence: lease.leaseFence,
        }),
      );
      const rollbackRequestId = randomUUID();
      const admitted = await database.sql.begin((tx) =>
        ledger.requestSyntheticRollbackInTransaction(tx, {
          batchId: plan.batch.id,
          rollbackRequestId,
          expectedApplyReceiptChecksum: applied.applyReceiptChecksum,
          ownerConfirmation: {
            kind: "owner-confirmed-synthetic-rollback",
            ownerKey: "local",
            batchId: plan.batch.id,
            rollbackRequestId,
            expectedApplyReceiptChecksum: applied.applyReceiptChecksum,
            permissionVersion: synthetic.M26_PERMISSION_VERSION,
          },
          leaseOwner: "twelve-entry-rollback",
          leaseMs: 60_000,
        }),
      );
      const link = plan.entries.find(
        (entry) => entry.entryKind === "link" && entry.decision === "link",
      );
      assert.ok(link?.destinationId);
      const inverse = await database.sql.begin((tx) =>
        rollback.rollbackSyntheticNoteRelationInTransaction(tx, {
          batchId: plan.batch.id,
          rollbackRequestId,
          authorizationChecksum: admitted.authorization.confirmationChecksum,
          leaseOwner: "twelve-entry-rollback",
          leaseFence: admitted.batch.leaseFence,
          entryId: link.id,
          sequence: link.sequence,
        }),
      );
      assert.equal(inverse.result, "retired");
      assert.equal(inverse.status, "rolled_back");
      const inverseAttachmentEntry = plan.entries.find(
        (entry) => entry.entryKind === "attachment",
      );
      assert.ok(inverseAttachmentEntry?.destinationId);
      const attachmentInverse = await database.sql.begin((tx) =>
        rollback.rollbackSyntheticAttachmentInTransaction(tx, {
          batchId: plan.batch.id,
          rollbackRequestId,
          authorizationChecksum: admitted.authorization.confirmationChecksum,
          leaseOwner: "twelve-entry-rollback",
          leaseFence: admitted.batch.leaseFence,
          entryId: inverseAttachmentEntry.id,
          sequence: inverseAttachmentEntry.sequence,
        }),
      );
      assert.equal(
        attachmentInverse.result,
        "retired",
        attachmentInverse.receipt.reason_code,
      );
      const attachmentReplay = await database.sql.begin((tx) =>
        rollback.rollbackSyntheticAttachmentInTransaction(tx, {
          batchId: plan.batch.id,
          rollbackRequestId,
          authorizationChecksum: admitted.authorization.confirmationChecksum,
          leaseOwner: "twelve-entry-rollback",
          leaseFence: admitted.batch.leaseFence,
          entryId: inverseAttachmentEntry.id,
          sequence: inverseAttachmentEntry.sequence,
        }),
      );
      assert.equal(attachmentReplay.replayed, true);
      assert.equal(
        attachmentReplay.receipt.receipt_checksum,
        attachmentInverse.receipt.receipt_checksum,
      );
      assert.equal(
        Array.from(
          await database.sql`
            SELECT count(*)::int AS count FROM content_item_attachments
             WHERE id=${inverseAttachmentEntry.destinationId}
          `,
        )[0].count,
        0,
      );
      assert.equal(
        Array.from(
          await database.sql`
            SELECT count(*)::int AS count FROM content_asset_blobs
             WHERE checksum_sha256=${inverseAttachmentEntry.mapping.blobChecksum}
          `,
        )[0].count,
        1,
      );
      const coverage = Array.from(
        await database.sql`
          SELECT count(*)::int AS proofs,
                 count(*) FILTER (WHERE p.lease_fence=${firstLease.leaseFence})::int AS first_fence,
                 count(*) FILTER (WHERE p.lease_fence=${lease.leaseFence})::int AS resumed_fence
            FROM import_apply_receipt_proofs p
           WHERE p.batch_id=${plan.batch.id}
        `,
      )[0];
      assert.equal(coverage.proofs, 10);
      assert.ok(coverage.first_fence > 0);
      assert.ok(coverage.resumed_fence > 0);
    });
  },
);

test(
  "M26 retires one unchanged batch-owned relation and replays its proof",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_relation", async (database) => {
      const state = await setup(database);
      const first = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticNoteRelationInTransaction(
          tx,
          rollbackInput(state),
        ),
      );
      assert.equal(first.result, "retired");
      assert.equal(first.status, "rolled_back");
      assert.equal(first.replayed, false);
      const replay = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticNoteRelationInTransaction(
          tx,
          rollbackInput(state),
        ),
      );
      assert.equal(replay.replayed, true);
      assert.equal(
        replay.receipt.receipt_checksum,
        first.receipt.receipt_checksum,
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT relation_status, version, import_id
              FROM note_relations
             WHERE id=${state.link.destinationId}
          `,
        ),
        [
          {
            relation_status: "retired",
            version: 2,
            import_id: state.plan.batch.id,
          },
        ],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT status FROM import_ledger_entries
             WHERE batch_id=${state.plan.batch.id} AND id=${state.link.id}
          `,
        ),
        [{ status: "committed" }],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT state FROM import_batches WHERE id=${state.plan.batch.id}
          `,
        ),
        [{ state: "reconciling" }],
      );
    });
  },
);

for (const [name, tamper] of [
  [
    "changed",
    async (database, state) => {
      await database.sql`
      UPDATE note_relations
         SET raw_target='Owner edit', version=version+1
       WHERE id=${state.link.destinationId}
    `;
    },
  ],
  [
    "foreign",
    async (database, state) => {
      await database.sql`
      UPDATE note_relations
         SET import_id=NULL
       WHERE id=${state.link.destinationId}
    `;
    },
  ],
  [
    "shared",
    async (database, state) => {
      await database.sql`
      UPDATE note_relations
         SET import_id='another-batch'
       WHERE id=${state.link.destinationId}
    `;
    },
  ],
  [
    "source edit",
    async (database, state) => {
      await database.sql`
        UPDATE content_items
           SET title='Source owner edit', version=version+1
         WHERE id=${state.note.destinationId}
      `;
    },
  ],
]) {
  test(
    `M26 relation rollback records ${name} conflict without inverse`,
    { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
    async () => {
      await withDisposableDatabase(
        `m26_rb_rel_${name.replace(/\s+/g, "_")}`,
        async (database) => {
          const state = await setup(database);
          await tamper(database, state);
          const result = await database.sql.begin((tx) =>
            state.rollback.rollbackSyntheticNoteRelationInTransaction(
              tx,
              rollbackInput(state),
            ),
          );
          assert.equal(result.result, "conflict");
          assert.equal(result.status, "conflict");
          const relation = Array.from(
            await database.sql`
            SELECT relation_status, version, raw_target, import_id
              FROM note_relations
             WHERE id=${state.link.destinationId}
          `,
          )[0];
          assert.equal(relation.relation_status, "active");
          assert.deepEqual(
            plainRows(
              await database.sql`
              SELECT status FROM import_ledger_entries
               WHERE batch_id=${state.plan.batch.id} AND id=${state.link.id}
            `,
            ),
            [{ status: "committed" }],
          );
        },
      );
    },
  );
}

test(
  "M26 relation ledger foreign key prevents canonical disappearance",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_rel_fk", async (database) => {
      const state = await setup(database);
      await assert.rejects(
        database.sql`DELETE FROM note_relations WHERE id=${state.link.destinationId}`,
        /foreign key|violates/i,
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT relation_status, version
              FROM note_relations
             WHERE id=${state.link.destinationId}
          `,
        ),
        [{ relation_status: "active", version: 1 }],
      );
    });
  },
);

test(
  "M26 note rollback archives an unchanged batch-created note after its relation is retired",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_note_archive", async (database) => {
      const state = await setup(database);
      await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticNoteRelationInTransaction(
          tx,
          rollbackInput(state),
        ),
      );
      const first = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticNoteInTransaction(
          tx,
          noteRollbackInput(state),
        ),
      );
      assert.equal(first.result, "rolled_back");
      assert.equal(first.status, "rolled_back");
      assert.equal(first.receipt.result, "archived");
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT status, version
              FROM content_items
             WHERE id=${state.note.destinationId}
          `,
        ),
        [{ status: "archived", version: 2 }],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT status FROM import_ledger_entries
             WHERE batch_id=${state.plan.batch.id} AND id=${state.note.id}
          `,
        ),
        [{ status: "committed" }],
      );
      const replay = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticNoteInTransaction(
          tx,
          noteRollbackInput(state),
        ),
      );
      assert.equal(replay.replayed, true);
      assert.equal(
        replay.receipt.receipt_checksum,
        first.receipt.receipt_checksum,
      );
    });
  },
);

test(
  "M26 note rollback skips when a live shared relation remains",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_note_shared", async (database) => {
      const state = await setup(database);
      const result = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticNoteInTransaction(
          tx,
          noteRollbackInput(state),
        ),
      );
      assert.equal(result.result, "skipped");
      assert.equal(result.status, "committed");
      assert.equal(result.receipt.result, "skipped");
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT status, version
              FROM content_items
             WHERE id=${state.note.destinationId}
          `,
        ),
        [{ status: "active", version: 1 }],
      );
    });
  },
);

test(
  "M26 note rollback conflicts after a later owner edit",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_note_changed", async (database) => {
      const state = await setup(database);
      await database.sql`
        UPDATE content_items
           SET title='Owner edit', version=version+1
         WHERE id=${state.note.destinationId}
      `;
      const result = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticNoteInTransaction(
          tx,
          noteRollbackInput(state),
        ),
      );
      assert.equal(result.result, "conflict");
      assert.equal(result.status, "conflict");
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT status, version, title
              FROM content_items
             WHERE id=${state.note.destinationId}
          `,
        ),
        [{ status: "active", version: 2, title: "Owner edit" }],
      );
    });
  },
);

test(
  "M26 relation rollback transaction leaves no partial writes on failure",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_rel_atomic", async (database) => {
      const state = await setup(database);
      await assert.rejects(
        database.sql.begin(async (tx) => {
          await state.rollback.rollbackSyntheticNoteRelationInTransaction(
            tx,
            rollbackInput(state),
          );
          throw new Error("synthetic rollback failure after inverse");
        }),
        /synthetic rollback failure after inverse/,
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT relation_status, version
              FROM note_relations
             WHERE id=${state.link.destinationId}
          `,
        ),
        [{ relation_status: "active", version: 1 }],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT status FROM import_ledger_entries
             WHERE batch_id=${state.plan.batch.id} AND id=${state.link.id}
          `,
        ),
        [{ status: "committed" }],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT count(*)::int AS count
              FROM import_operation_receipts
             WHERE batch_id=${state.plan.batch.id} AND operation='rollback'
          `,
        ),
        [{ count: 0 }],
      );
    });
  },
);

test(
  "M26 relation rollback rejects a mis-stated ledger entry before inverse",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("m26_rb_rel_status", async (database) => {
      const state = await setup(database);
      await database.sql`
        UPDATE import_ledger_entries
           SET status='conflict'
         WHERE batch_id=${state.plan.batch.id}
           AND id=${state.link.id}
           AND sequence=${state.link.sequence}
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          state.rollback.rollbackSyntheticNoteRelationInTransaction(
            tx,
            rollbackInput(state),
          ),
        ),
        (error) => error?.code === "incomplete-apply-proof",
      );
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT relation_status, version
              FROM note_relations
             WHERE id=${state.link.destinationId}
          `,
        ),
        [{ relation_status: "active", version: 1 }],
      );
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT count(*)::int AS count
              FROM import_operation_receipts
             WHERE batch_id=${state.plan.batch.id} AND operation='rollback'
          `,
        ),
        [{ count: 0 }],
      );
    });
  },
);

for (const [name, mutateInput, expectedCode] of [
  [
    "stale fence",
    (input) => ({ ...input, leaseFence: input.leaseFence + 1 }),
    "stale-fence",
  ],
  ["expired lease", (input) => input, "lease-expired"],
]) {
  test(
    `M26 relation rollback rejects ${name} before inverse`,
    { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
    async () => {
      await withDisposableDatabase(
        `m26_rb_rel_${name.replace(/ /g, "_")}`,
        async (database) => {
          const state = await setup(database);
          if (name === "expired lease")
            await database.sql`
            UPDATE import_batches
               SET lease_expires_at=now()-interval '1 second'
             WHERE id=${state.plan.batch.id}
          `;
          await assert.rejects(
            database.sql.begin((tx) =>
              state.rollback.rollbackSyntheticNoteRelationInTransaction(
                tx,
                mutateInput(rollbackInput(state)),
              ),
            ),
            (error) => error?.code === expectedCode,
          );
          assert.deepEqual(
            Array.from(
              await database.sql`
              SELECT relation_status, version
                FROM note_relations
               WHERE id=${state.link.destinationId}
            `,
            ),
            [{ relation_status: "active", version: 1 }],
          );
          assert.deepEqual(
            Array.from(
              await database.sql`
              SELECT count(*)::int AS count
                FROM import_operation_receipts
               WHERE batch_id=${state.plan.batch.id} AND operation='rollback'
            `,
            ),
            [{ count: 0 }],
          );
        },
      );
    },
  );
}
