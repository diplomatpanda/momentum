import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { admitCoordinatorInTransaction } from "../lib/db/coordinator-admission.ts";
import {
  CoordinatorApplyReceiptError,
  recordCoordinatorApplyReceiptInTransaction,
} from "../lib/db/coordinator-apply-receipt.ts";
import { withDisposableDatabase } from "./disposable-database.mjs";

import {
  admissionInput,
  fixtureIds,
  seedCoordinatorSources,
} from "./fixtures/m17-coordinator-db.mjs";

async function applyHeldSql(sql, path) {
  const id = path.includes("0034")
    ? "0034_m17_coordinator_apply_receipts"
    : "0033_m17_coordinator_schema";
  const [applied] = await sql`SELECT 1 FROM schema_migrations WHERE id=${id}`;
  if (applied) return;
  await sql.unsafe(await readFile(new URL(path, import.meta.url), "utf8"));
}

test(
  "owner apply receipt is durable, replayable, and never applies edits",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m17_coordinator_receipt",
      async (database) => {
        await applyHeldSql(
          database.sql,
          "../held-migrations/0033_m17_coordinator_schema.sql",
        );
        await applyHeldSql(
          database.sql,
          "../held-migrations/0034_m17_coordinator_apply_receipts.sql",
        );
        await seedCoordinatorSources(database.sql);
        const input = admissionInput();
        const admitted = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => admitCoordinatorInTransaction(tx, input),
        );
        const selectedItemIds = input.preflight.selection.items
          .slice(0, 2)
          .map((item) => item.itemId);
        const receiptInput = {
          requestId: "30000000-0000-4000-8000-000000000021",
          runId: admitted.recipe.run.id,
          selectedItemIds,
        };
        const first = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => recordCoordinatorApplyReceiptInTransaction(tx, receiptInput),
        );
        assert.equal(first.created, true);
        assert.deepEqual(
          first.receipt.selectedItemIds,
          [...selectedItemIds].sort(),
        );
        assert.equal(first.receipt.runKind, "assistant_coordinator");
        assert.equal(first.receipt.result, "recorded");

        const replay = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => recordCoordinatorApplyReceiptInTransaction(tx, receiptInput),
        );
        assert.equal(replay.created, false);
        assert.deepEqual(replay.receipt, first.receipt);

        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            recordCoordinatorApplyReceiptInTransaction(tx, {
              ...receiptInput,
              selectedItemIds: [input.preflight.selection.items[2].itemId],
            }),
          ),
          (error) =>
            error instanceof CoordinatorApplyReceiptError &&
            error.reason === "conflict",
        );
        const [state] = await database.sql`
        SELECT r.status,r.review_state,r.version,p.name,p.version AS project_version,
          count(c.id)::int AS receipt_count
        FROM agent_runs r
        JOIN projects p ON p.id=${fixtureIds.project}
        LEFT JOIN coordinator_apply_receipts c ON c.run_id=r.id
        WHERE r.id=${admitted.recipe.run.id}
        GROUP BY r.status,r.review_state,r.version,p.name,p.version
      `;
        assert.deepEqual(
          { ...state },
          {
            status: "completed",
            review_state: "pending",
            version: 2,
            name: "Fixture project",
            project_version: 4,
            receipt_count: 1,
          },
        );
      },
    );
  },
);
