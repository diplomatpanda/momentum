import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, appendFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { withDisposableDatabase } from "./disposable-database.mjs";
import { exportSyntheticNoteRelationFixture } from "../scripts/m20-export.mjs";
import { verifyAndRecordBackup } from "../scripts/record-verified-backup.mjs";
test(
  "only successfully verified bundles and restore drills appear in Recovery",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "momentum-verified-receipt-"));
    const bundleDirectory = join(dir, "bundle");
    try {
      await exportSyntheticNoteRelationFixture(bundleDirectory, {
        grouping: true,
        media: true,
      });
      await withDisposableDatabase(
        "momentum_m20_verified_receipts",
        async ({ sql }) => {
          const id = await verifyAndRecordBackup({
            sql,
            bundleDirectory,
            label: "First drill",
            drill: true,
          });
          const [row] =
            await sql`SELECT included,verified,restored_at,verifier FROM verified_backup_receipts WHERE id=${id}`;
          assert.equal(row.verified, true);
          assert.ok(row.restored_at);
          assert.ok(Object.keys(row.included).length);
          assert.equal(row.verifier, "momentum-bundle-verifier/1");
          await appendFile(
            join(bundleDirectory, "records.jsonl"),
            "corrupted\n",
          );
          await assert.rejects(
            verifyAndRecordBackup({
              sql,
              bundleDirectory,
              label: "Damaged bundle",
            }),
          );
          assert.equal(
            (
              await sql`SELECT count(*)::int AS n FROM verified_backup_receipts`
            )[0].n,
            1,
          );
        },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
