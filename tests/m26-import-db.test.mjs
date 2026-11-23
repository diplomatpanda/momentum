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
  "M26 ledger enforces authoritative permission and terminal transitions",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    await withDisposableDatabase("momentum_m26_ledger", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const attachments = await jiti.import("../lib/db/attachments.ts");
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
          receiptChecksum: "1".repeat(64),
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
      const malformedAttachmentId = randomUUID();
      await assert.rejects(
        database.sql.begin((tx) =>
          attachments.createContentItemAttachmentInTransaction(tx, {
            itemId: randomUUID(),
            attachmentId: malformedAttachmentId,
            sourceKey: attachments.canonicalSyntheticAttachmentSourceKey(
              malformedAttachmentId,
            ),
            ledgerSourceKey: plan.entries[0].sourceKey,
            originalReference: "attachments/tiny.png",
            detectedMediaType: "image/png",
            checksumSha256: "0".repeat(64),
            byteSize: 3752,
            position: 0,
            batchId: plan.batch.id,
            leaseOwner: "m26-db-test",
            leaseFence: result.batch.leaseFence,
          }),
        ),
        (error) => error?.code === "batch-conflict",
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
      const attachmentEntries =
        synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR.filter(
          (descriptor) =>
            descriptor.entryKind === "note" ||
            descriptor.entryKind === "attachment",
        ).map((descriptor) => ({
          ...descriptor,
          candidateDestinations: [],
          reasonCode: null,
          retryClass: null,
        }));
      const attachmentPlan = synthetic.buildSyntheticImportPlan({
        scope,
        sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: attachmentEntries,
      });
      const attachmentEntry = attachmentPlan.entries.find(
        (entry) => entry.entryKind === "attachment",
      );
      assert.ok(attachmentEntry?.destinationId);
      const attachmentRun = await database.sql.begin((tx) =>
        ledger.beginSyntheticApplyInTransaction(tx, {
          scope,
          plan: attachmentPlan,
          expectedCounts: { notes: 2, attachments: 1 },
          leaseOwner: "m26-attachment-test",
          leaseMs: 60_000,
        }),
      );
      assert.equal(typeof attachmentRun.batch.leaseFence, "number");
      assert.equal(Number.isSafeInteger(attachmentRun.batch.leaseFence), true);
      const wrongLocalItem = randomUUID();
      const now = new Date("2026-01-05T12:00:00Z");
      await database.sql`
        INSERT INTO content_items
          (id, owner_key, request_id, kind, title, body, status, captured_at, created_at, updated_at)
        VALUES
          (${wrongLocalItem}, 'local', ${randomUUID()}, 'Note', 'Wrong owner target', 'synthetic fixture test', 'active', ${now}, ${now}, ${now})
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          attachments.createContentItemAttachmentInTransaction(tx, {
            itemId: wrongLocalItem,
            attachmentId: attachmentEntry.destinationId,
            sourceKey: attachments.canonicalSyntheticAttachmentSourceKey(
              attachmentEntry.destinationId,
            ),
            ledgerSourceKey: attachmentEntry.sourceKey,
            originalReference: "attachments/tiny.png",
            detectedMediaType: "image/png",
            checksumSha256:
              "018bec67a07633bea3c096f12539d091e6f69a42e76341d9cec174e50fdbc74c",
            byteSize: 3752,
            position: 0,
            batchId: attachmentPlan.batch.id,
            leaseOwner: "m26-attachment-test",
            leaseFence: attachmentRun.batch.leaseFence,
          }),
        ),
        (error) => error?.code === "asset-checksum-mismatch",
      );
    });
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  },
);
