import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  readVaultApproval,
  recordVaultAcceptance,
  recordVaultApproval,
  vaultPermissionSnapshot,
} from "../scripts/vault/reviewed-authority.mjs";
import { withDisposableDatabase } from "./disposable-database.mjs";

const hash = (digit) => digit.repeat(64);

test(
  "reviewed vault batches require a current immutable approval and a distinct reconciliation",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    await withDisposableDatabase("momentum_m26_auth", async ({ sql }) => {
      const scope = {
        batch_id: randomUUID(),
        snapshot_fingerprint: hash("1"),
        manifest_checksum: hash("2"),
        selection_fingerprint: hash("3"),
        plan_checksum: hash("4"),
      };
      function insertBatch(permissionChecksum, snapshot = {}) {
        return sql`INSERT INTO import_batches (
          id, schema_version, source_kind, fixture_revision, source_fingerprint,
          manifest_checksum, mapping_fingerprint, permission_snapshot,
          permission_snapshot_checksum
        ) VALUES (
          ${scope.batch_id}, 1, 'vault-snapshot', 'reviewed-vault-fixture-v1',
          ${scope.snapshot_fingerprint}, ${scope.manifest_checksum},
          ${scope.selection_fingerprint}, ${sql.json(snapshot)}, ${permissionChecksum}
        )`;
      }

      await assert.rejects(insertBatch(hash("5")), /matching approval/);
      await assert.rejects(
        sql.begin((tx) => recordVaultApproval(tx, scope, "APPROVE any")),
        /exact approval confirmation/,
      );
      const confirmation = `APPROVE ${scope.plan_checksum}`;
      const approval = await sql.begin((tx) =>
        recordVaultApproval(tx, scope, confirmation),
      );
      const retry = await sql.begin((tx) =>
        recordVaultApproval(tx, scope, confirmation),
      );
      assert.deepEqual(retry, approval);
      await assert.rejects(
        sql.begin((tx) =>
          readVaultApproval(tx, { ...scope, plan_checksum: hash("0") }),
        ),
        /approval is missing or stale/,
      );
      await assert.rejects(
        sql`UPDATE import_scope_reviews SET plan_checksum = ${hash("6")} WHERE id = ${approval.id}`,
        /evidence is immutable/,
      );
      await assert.rejects(insertBatch(hash("5")), /matching approval/);
      await assert.rejects(
        insertBatch(approval.permission_snapshot_checksum),
        /matching approval/,
      );
      await insertBatch(
        approval.permission_snapshot_checksum,
        vaultPermissionSnapshot(approval),
      );

      const result = hash("7");
      await assert.rejects(
        sql.begin((tx) =>
          recordVaultAcceptance(tx, approval, result, `ACCEPT ${result}`),
        ),
        /requires a reconciled batch/,
      );
      await sql`INSERT INTO import_scope_revocations (scope_review_id) VALUES (${approval.id})`;
      await assert.rejects(
        sql.begin((tx) => readVaultApproval(tx, scope)),
        /approval has been revoked/,
      );
      await assert.rejects(
        sql`UPDATE import_batches SET state = 'applying' WHERE id = ${scope.batch_id}`,
        /matching approval/,
      );
    });
  },
);
