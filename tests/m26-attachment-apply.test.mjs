import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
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
  readFileSync(path.join(fixtureRoot, relativePath));
const plainRows = (rows) => Array.from(rows, (row) => ({ ...row }));

test(
  "M26 publishes the pinned PNG and commits attachment metadata once",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async (t) => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "momentum-m26-attachment-"),
    );
    t.after(() => rm(root, { recursive: true, force: true }));
    process.env.MOMENTUM_ASSET_ROOT = root;
    process.env.MOMENTUM_ASSET_MAX_BYTES = String(512 * 1024 * 1024);
    await withDisposableDatabase(
      "momentum_m26_attachment",
      async (database) => {
        process.env.DATABASE_URL = database.url;
        const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
        const ledger = await jiti.import("../lib/db/m26-import.ts");
        const canonical = await jiti.import("../lib/db/m26-canonical-apply.ts");
        const attachmentDal = await jiti.import("../lib/db/attachments.ts");
        const attachment = await jiti.import(
          "../lib/db/m26-attachment-apply.ts",
        );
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
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[3],
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[7],
          ],
        });
        const noteEntry = plan.entries.find(
          (entry) => entry.sourceKey === "vault:notes/Embed Note.md",
        );
        const attachmentEntry = plan.entries.find(
          (entry) => entry.entryKind === "attachment",
        );
        assert.ok(noteEntry && attachmentEntry);
        const bytes = readFixture("attachments/tiny.png");
        const started = await database.sql.begin((tx) =>
          ledger.beginSyntheticApplyInTransaction(tx, {
            scope,
            plan,
            expectedCounts: { notes: 1, attachments: 1 },
            leaseOwner: "m26-attachment-a",
            leaseMs: 60_000,
          }),
        );
        const sourceBodies = {
          "vault:notes/Embed Note.md": readFixture(
            "notes/Embed Note.md",
          ).toString("utf8"),
        };
        const baseInput = {
          plan,
          attachmentEntry,
          itemId: noteEntry.destinationId,
          batchId: plan.batch.id,
          leaseOwner: "m26-attachment-a",
          leaseFence: started.batch.leaseFence,
        };
        await database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalNotesInTransaction(tx, {
            plan,
            batchId: plan.batch.id,
            leaseOwner: baseInput.leaseOwner,
            leaseFence: baseInput.leaseFence,
            sourceBodies,
          }),
        );

        await assert.rejects(
          () =>
            attachment.publishSyntheticAttachment({
              ...baseInput,
              ownerKey: "other-owner",
              bytes,
            }),
          (error) => error?.code === "batch-conflict",
        );
        await assert.rejects(
          () =>
            attachment.publishSyntheticAttachment({
              ...baseInput,
              bytes: bytes.subarray(0, bytes.length - 1),
            }),
          (error) => error?.code === "asset-checksum-mismatch",
        );
        const tampered = Buffer.from(bytes);
        tampered[tampered.length - 1] ^= 1;
        await assert.rejects(
          () =>
            attachment.publishSyntheticAttachment({
              ...baseInput,
              bytes: tampered,
            }),
          (error) => error?.code === "asset-checksum-mismatch",
        );
        assert.deepEqual(
          plainRows(
            await database.sql`SELECT count(*)::int AS count FROM content_asset_blobs`,
          ),
          [{ count: 0 }],
        );

        await database.sql`
        UPDATE import_batches SET lease_expires_at=now()-interval '1 second'
        WHERE id=${plan.batch.id}
      `;
        await assert.rejects(
          () => attachment.publishSyntheticAttachment({ ...baseInput, bytes }),
          (error) => error?.code === "stale-fence",
        );
        const originalDateNow = Date.now;
        let recovered;
        let recoveredInput;
        let published;
        try {
          // Deliberately skew the application clock one year into the future.
          // Lease validity and settlement must continue to use DB now().
          const skewedNow = originalDateNow() + 365 * 24 * 60 * 60 * 1000;
          Date.now = () => skewedNow;
          recovered = await database.sql.begin((tx) =>
            ledger.claimSyntheticBatchLeaseInTransaction(tx, {
              batchId: plan.batch.id,
              leaseOwner: "m26-attachment-b",
              leaseMs: 60_000,
            }),
          );
          recovered = await database.sql.begin((tx) =>
            ledger.renewSyntheticBatchLeaseInTransaction(tx, {
              batchId: plan.batch.id,
              leaseOwner: "m26-attachment-b",
              leaseFence: recovered.leaseFence,
              leaseMs: 60_000,
            }),
          );
          const batchClock = plainRows(
            await database.sql`
              SELECT EXTRACT(EPOCH FROM (lease_expires_at - now()))::float8
                AS seconds
              FROM import_batches WHERE id=${plan.batch.id}
            `,
          )[0].seconds;
          assert.ok(batchClock > 55 && batchClock < 65);
          recoveredInput = {
            ...baseInput,
            leaseOwner: "m26-attachment-b",
            leaseFence: recovered.leaseFence,
          };
          published = await attachment.publishSyntheticAttachment({
            ...recoveredInput,
            bytes,
          });
          assert.equal(published.state, "published");
          const blobClock = plainRows(
            await database.sql`
              SELECT EXTRACT(EPOCH FROM (expires_at - now()))::float8
                AS seconds
              FROM import_blob_leases
              WHERE batch_id=${plan.batch.id}
                AND checksum_sha256=${attachmentEntry.mapping.blobChecksum}
            `,
          )[0].seconds;
          assert.ok(blobClock > 55 && blobClock < 65);
          await assert.rejects(
            database.sql.begin(async (tx) => {
              await attachment.applySyntheticAttachmentInTransaction(
                tx,
                recoveredInput,
              );
              throw new Error("simulated metadata transaction crash");
            }),
            /simulated metadata transaction crash/,
          );
        } finally {
          Date.now = originalDateNow;
        }
        await stat(published.path);
        assert.deepEqual(
          plainRows(
            await database.sql`SELECT count(*)::int AS count FROM content_item_attachments`,
          ),
          [{ count: 0 }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
              SELECT status, operation_receipt_checksum
              FROM import_ledger_entries
              WHERE batch_id=${plan.batch.id} AND id=${attachmentEntry.id}
            `,
          ),
          [{ status: "planned", operation_receipt_checksum: null }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
              SELECT state
              FROM import_blob_leases
              WHERE batch_id=${plan.batch.id}
                AND checksum_sha256=${attachmentEntry.mapping.blobChecksum}
            `,
          ),
          [{ state: "pending" }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
              SELECT count(*)::int AS count
              FROM import_operation_receipts
              WHERE batch_id=${plan.batch.id} AND entry_id=${attachmentEntry.id}
            `,
          ),
          [{ count: 0 }],
        );

        const wrongAttachmentId = "00000000-0000-4000-8000-000000000066";
        await database.sql`
          INSERT INTO content_item_attachments
            (id, owner_key, content_item_id, source_key, original_reference,
             source_media_type, detected_media_type, checksum_sha256,
             byte_size, position, caption, version)
          VALUES
            (${wrongAttachmentId}, 'local', ${noteEntry.destinationId},
             ${attachmentDal.canonicalSyntheticAttachmentSourceKey(
               attachmentEntry.destinationId,
             )}, 'attachments/tiny.png', NULL, 'image/png',
             ${attachmentEntry.mapping.blobChecksum},
             ${attachmentEntry.mapping.byteSize}, 0, NULL, 1)
        `;
        await assert.rejects(
          database.sql.begin((tx) =>
            attachment.applySyntheticAttachmentInTransaction(
              tx,
              recoveredInput,
            ),
          ),
          /different identity/,
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
              SELECT id FROM content_item_attachments
              WHERE content_item_id=${noteEntry.destinationId}
                AND source_key=${attachmentDal.canonicalSyntheticAttachmentSourceKey(
                  attachmentEntry.destinationId,
                )}
            `,
          ),
          [{ id: wrongAttachmentId }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
              SELECT status, operation_receipt_checksum
              FROM import_ledger_entries
              WHERE batch_id=${plan.batch.id} AND id=${attachmentEntry.id}
            `,
          ),
          [{ status: "planned", operation_receipt_checksum: null }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
              SELECT state
              FROM import_blob_leases
              WHERE batch_id=${plan.batch.id}
                AND checksum_sha256=${attachmentEntry.mapping.blobChecksum}
            `,
          ),
          [{ state: "pending" }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
              SELECT count(*)::int AS count
              FROM import_operation_receipts
              WHERE batch_id=${plan.batch.id} AND entry_id=${attachmentEntry.id}
            `,
          ),
          [{ count: 0 }],
        );
        await database.sql`
          DELETE FROM content_item_attachments WHERE id=${wrongAttachmentId}
        `;

        const first = await database.sql.begin((tx) =>
          attachment.applySyntheticAttachmentInTransaction(tx, recoveredInput),
        );
        assert.equal(first.result, "created");
        const replay = await database.sql.begin((tx) =>
          attachment.applySyntheticAttachmentInTransaction(tx, recoveredInput),
        );
        assert.equal(replay.result, "created");
        assert.deepEqual(
          {
            id: replay.attachment.id,
            sourceMediaType: replay.attachment.sourceMediaType,
            detectedMediaType: replay.attachment.detectedMediaType,
            checksumSha256: replay.attachment.checksumSha256,
            byteSize: replay.attachment.byteSize,
            position: replay.attachment.position,
            caption: replay.attachment.caption,
          },
          {
            id: first.attachment.id,
            sourceMediaType: null,
            detectedMediaType: "image/png",
            checksumSha256: attachmentEntry.mapping.blobChecksum,
            byteSize: attachmentEntry.mapping.byteSize,
            position: 0,
            caption: null,
          },
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
            SELECT status, blob_checksum_sha256 FROM import_ledger_entries
            WHERE batch_id=${plan.batch.id} AND id=${attachmentEntry.id}
          `,
          ),
          [
            {
              status: "committed",
              blob_checksum_sha256: attachmentEntry.mapping.blobChecksum,
            },
          ],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
            SELECT result, count(*)::int AS count FROM import_operation_receipts
            WHERE batch_id=${plan.batch.id} AND entry_id=${attachmentEntry.id}
            GROUP BY result
          `,
          ),
          [{ result: "created", count: 1 }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`SELECT count(*)::int AS count FROM content_item_attachments`,
          ),
          [{ count: 1 }],
        );
        await stat(published.path);
      },
    );
  },
);
