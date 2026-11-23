import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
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

function acceptanceInput(admitted, requestId) {
  const scope = admitted.recipe.request.scope;
  return {
    requestId,
    runId: admitted.recipe.run.id,
    expectedVersion: admitted.recipe.run.version,
    proposalVersion: scope.proposalVersion,
    immutableArtifactChecksum: scope.immutableArtifactChecksum,
    selectionFingerprint: scope.selectionFingerprint,
    selectedItemIds: admissionInput().preflight.selection.items.map(
      (item) => item.itemId,
    ),
  };
}

test(
  "coordinator owner acceptance is explicit, replayable, and has no domain effect",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m17_coordinator_acceptance",
      async (database) => {
        const { createJiti } = await import("jiti");
        const jiti = createJiti(import.meta.url, { interopDefault: false });
        const {
          acceptCoordinatorInTransaction,
          readCoordinatorAcceptedProofInTransaction,
        } = await jiti.import("../lib/db/coordinator-acceptance.ts");
        const { admitCoordinatorInTransaction } = await jiti.import(
          "../lib/db/coordinator-admission.ts",
        );
        await applyHeldSql(
          database.sql,
          "../held-migrations/0033_m17_coordinator_schema.sql",
        );
        await seedCoordinatorSources(database.sql);
        const admitted = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => admitCoordinatorInTransaction(tx, admissionInput()),
        );
        const base = acceptanceInput(
          admitted,
          "30000000-0000-4000-8000-000000000031",
        );

        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            acceptCoordinatorInTransaction(tx, {
              ...base,
              requestId: "30000000-0000-4000-8000-000000000032",
              expectedVersion: 1,
            }),
          ),
          /no longer pending at the expected version/i,
        );
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            acceptCoordinatorInTransaction(tx, {
              ...base,
              requestId: "30000000-0000-4000-8000-000000000033",
              immutableArtifactChecksum: "f".repeat(64),
            }),
          ),
          /approval identity is stale/i,
        );
        await assert.rejects(
          database.sql`
            UPDATE agent_runs
            SET review_state='accepted', version=3
            WHERE id=${fixtureIds.run} AND review_state='pending' AND version=2
          `,
          /immutable acceptance event/i,
        );

        const contenders = [
          base,
          { ...base, requestId: "30000000-0000-4000-8000-000000000034" },
        ];
        const outcomes = await Promise.allSettled(
          contenders.map((input) =>
            database.sql.begin("isolation level repeatable read", (tx) =>
              acceptCoordinatorInTransaction(tx, input),
            ),
          ),
        );
        const winnerIndex = outcomes.findIndex(
          (outcome) => outcome.status === "fulfilled" && outcome.value.created,
        );
        assert.notEqual(winnerIndex, -1);
        const loser = outcomes[1 - winnerIndex];
        assert.equal(loser.status, "rejected");
        if (loser.reason?.code === "40001")
          assert.match(String(loser.reason.message), /serialize|concurrent/i);
        else assert.match(String(loser.reason?.message), /no longer pending/i);
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            acceptCoordinatorInTransaction(tx, contenders[1 - winnerIndex]),
          ),
          /no longer pending/i,
        );
        const winner = outcomes[winnerIndex];
        assert.equal(winner.status, "fulfilled");
        const first = winner.value;
        assert.equal(first.proof.expectedVersion, 2);
        assert.equal(first.proof.acceptedVersion, 3);
        assert.equal(first.proof.eventSequence, 3);

        const replay = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => acceptCoordinatorInTransaction(tx, contenders[winnerIndex]),
        );
        assert.equal(replay.created, false);
        assert.deepEqual(replay.proof, first.proof);

        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            acceptCoordinatorInTransaction(tx, {
              ...contenders[winnerIndex],
              selectedItemIds: [contenders[winnerIndex].selectedItemIds[0]],
            }),
          ),
          /different coordinator review/i,
        );

        const proof = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => readCoordinatorAcceptedProofInTransaction(tx, fixtureIds.run),
        );
        assert.deepEqual(proof, first.proof);

        const [state] = await database.sql`
          SELECT r.status,r.review_state,r.version,
            (SELECT count(*)::int FROM agent_runs) AS run_count,
            (SELECT count(*)::int FROM projects) AS project_count,
            (SELECT version FROM projects WHERE id=${fixtureIds.project}) AS project_version,
            (SELECT version FROM quests WHERE id=${fixtureIds.quest}) AS quest_version,
            (SELECT count(*)::int FROM run_events WHERE run_id=${fixtureIds.run}) AS event_count
          FROM agent_runs r WHERE r.id=${fixtureIds.run}
        `;
        assert.deepEqual(state, {
          status: "completed",
          review_state: "accepted",
          version: 3,
          run_count: 1,
          project_count: 1,
          project_version: 4,
          quest_version: 3,
          event_count: 3,
        });

        await database.sql`
          UPDATE run_events
          SET payload=jsonb_set(payload,'{approvalFingerprint}',to_jsonb(${"0".repeat(64)}::text))
          WHERE run_id=${fixtureIds.run} AND type='accepted'
        `;
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            readCoordinatorAcceptedProofInTransaction(tx, fixtureIds.run),
          ),
          /identity checksum is invalid/i,
        );
      },
      { sqlOptions: { max: 2 } },
    );
  },
);
