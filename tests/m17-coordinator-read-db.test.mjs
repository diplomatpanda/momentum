import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { admitCoordinatorInTransaction } from "../lib/db/coordinator-admission.ts";
import {
  CoordinatorReadError,
  readCoordinatorOwnerReviewInTransaction,
} from "../lib/db/coordinator-read.ts";
import { withDisposableDatabase } from "./disposable-database.mjs";

import {
  admissionInput,
  fixtureIds,
  seedCoordinatorSources,
} from "./fixtures/m17-coordinator-db.mjs";

async function applyHeldSchema(sql) {
  const [applied] =
    await sql`SELECT 1 FROM schema_migrations WHERE id='0033_m17_coordinator_schema'`;
  if (applied) return;
  const source = await readFile(
    new URL(
      "../held-migrations/0033_m17_coordinator_schema.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await sql.unsafe(source);
}

test(
  "typed coordinator owner read verifies immutable artifact and selection metadata",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_m17_coordinator_read",
      async (database) => {
        await applyHeldSchema(database.sql);
        await seedCoordinatorSources(database.sql);
        const input = admissionInput();
        const admitted = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => admitCoordinatorInTransaction(tx, input),
        );

        const review = await database.sql.begin(
          "isolation level repeatable read read only",
          (tx) =>
            readCoordinatorOwnerReviewInTransaction(tx, admitted.recipe.run.id),
        );
        assert.ok(review);
        assert.deepEqual(review.run, {
          id: admitted.recipe.run.id,
          requestId: admitted.recipe.run.requestId,
          status: "completed",
          reviewState: "pending",
          version: 2,
          scenario: "draft",
          adapterId: "mock",
          createdAt: review.run.createdAt,
          finishedAt: review.run.finishedAt,
        });
        assert.deepEqual(review.selection, {
          proposalVersion: admitted.recipe.request.scope.proposalVersion,
          immutableArtifactChecksum:
            admitted.recipe.request.scope.immutableArtifactChecksum,
          selectionFingerprint:
            admitted.recipe.request.scope.selectionFingerprint,
          sourceRefs: admitted.recipe.request.scope.sourceRefs,
        });
        assert.equal(review.artifact.body, admitted.recipe.artifact.body);
        assert.equal(
          review.artifact.checksum,
          admitted.recipe.artifact.checksum,
        );
        assert.equal(review.events.length, 2);
        assert.equal(
          await database.sql.begin(
            "isolation level repeatable read read only",
            (tx) =>
              readCoordinatorOwnerReviewInTransaction(tx, fixtureIds.quest),
          ),
          null,
        );

        await database.sql`
        UPDATE run_artifacts SET body='tampered'
        WHERE run_id=${admitted.recipe.run.id}
      `;
        await assert.rejects(
          database.sql.begin(
            "isolation level repeatable read read only",
            (tx) =>
              readCoordinatorOwnerReviewInTransaction(
                tx,
                admitted.recipe.run.id,
              ),
          ),
          (error) =>
            error instanceof CoordinatorReadError &&
            error.reason === "integrity" &&
            !Object.hasOwn(error, "artifact"),
        );
      },
    );
  },
);
