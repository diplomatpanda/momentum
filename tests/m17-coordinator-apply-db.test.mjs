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

async function loadModules() {
  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url, {
    interopDefault: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  return {
    ...(await jiti.import("../lib/db/coordinator-admission.ts")),
    ...(await jiti.import("../lib/db/coordinator-acceptance.ts")),
    ...(await jiti.import("../lib/db/coordinator-apply.ts")),
    ...(await jiti.import("../lib/coordinator-codec.ts")),
  };
}

function preparedAdmission(codec, { moveQuest = false } = {}) {
  const input = admissionInput();
  const proposal = structuredClone(input.preflight.proposal);
  proposal.projectEdits = proposal.projectEdits.map((edit) =>
    edit.itemId === "10000000-0000-4000-8000-00000000000a"
      ? { ...edit, payload: { name: "Reviewed project" } }
      : edit,
  );
  if (moveQuest)
    proposal.questEdits = proposal.questEdits.map((edit) =>
      edit.itemId === "10000000-0000-4000-8000-00000000000b"
        ? {
            ...edit,
            payload: {
              projectId: "10000000-0000-4000-8000-000000000002",
              milestoneId: null,
              status: "in_progress",
            },
          }
        : edit,
    );
  const edits = [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ];
  const immutableArtifactChecksum = codec.coordinatorProposalChecksum(proposal);
  const selection = {
    runId: input.preflight.runId,
    proposalVersion: input.preflight.proposalVersion,
    immutableArtifactChecksum,
    items: edits.map((edit) => ({
      itemId: edit.itemId,
      kind: edit.kind,
      targetId: edit.targetId,
      expectedVersion: edit.expectedVersion,
      payloadChecksum: codec.coordinatorEditPayloadChecksum(edit),
    })),
  };
  return {
    ...input,
    preflight: {
      ...input.preflight,
      proposal,
      immutableArtifactChecksum,
      selection,
      selectionFingerprint: codec.coordinatorSelectionFingerprint(selection),
    },
  };
}

function acceptanceInput(admitted, selectedItemIds, requestId) {
  const scope = admitted.recipe.request.scope;
  return {
    requestId,
    runId: admitted.recipe.run.id,
    expectedVersion: admitted.recipe.run.version,
    proposalVersion: scope.proposalVersion,
    immutableArtifactChecksum: scope.immutableArtifactChecksum,
    selectionFingerprint: scope.selectionFingerprint,
    selectedItemIds,
  };
}

async function setup(database, modules, options) {
  await applyHeldSql(
    database.sql,
    "../held-migrations/0033_m17_coordinator_schema.sql",
  );
  await applyHeldSql(
    database.sql,
    "../held-migrations/0034_m17_coordinator_apply_receipts.sql",
  );
  await seedCoordinatorSources(database.sql);
  const admission = preparedAdmission(modules, options);
  const admitted = await database.sql.begin(
    "isolation level repeatable read",
    (tx) => modules.admitCoordinatorInTransaction(tx, admission),
  );
  return { admitted };
}

test(
  "coordinator apply mutates reviewed scalar fields once and replays exact result",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m17_coordinator_apply",
      async (database) => {
        const modules = await loadModules();
        const { admitted } = await setup(database, modules);
        const selectedItemIds = [
          "10000000-0000-4000-8000-00000000000a",
          "10000000-0000-4000-8000-00000000000b",
        ];
        await database.sql.begin("isolation level repeatable read", (tx) =>
          modules.acceptCoordinatorInTransaction(
            tx,
            acceptanceInput(
              admitted,
              selectedItemIds,
              "30000000-0000-4000-8000-000000000051",
            ),
          ),
        );
        const applyInput = {
          requestId: "30000000-0000-4000-8000-000000000061",
          runId: fixtureIds.run,
        };
        const first = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => modules.applyCoordinatorInTransaction(tx, applyInput),
        );
        assert.equal(first.created, true);
        assert.deepEqual(first.result.items, [
          {
            itemId: selectedItemIds[0],
            kind: "project",
            targetId: fixtureIds.project,
            expectedVersion: 4,
            resultingVersion: 5,
          },
          {
            itemId: selectedItemIds[1],
            kind: "quest",
            targetId: fixtureIds.quest,
            expectedVersion: 3,
            resultingVersion: 4,
          },
        ]);
        const [state] = await database.sql`
          SELECT p.name,p.version AS project_version,q.status,q.version AS quest_version,
            (SELECT count(*)::int FROM agent_runs) AS run_count,
            (SELECT count(*)::int FROM coordinator_apply_results) AS result_count
          FROM projects p JOIN quests q ON q.project_id=p.id
          WHERE p.id=${fixtureIds.project} AND q.id=${fixtureIds.quest}
        `;
        assert.deepEqual(state, {
          name: "Reviewed project",
          project_version: 5,
          status: "in_progress",
          quest_version: 4,
          run_count: 1,
          result_count: 1,
        });
        const replay = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => modules.applyCoordinatorInTransaction(tx, applyInput),
        );
        assert.equal(replay.created, false);
        assert.deepEqual(replay.result, first.result);
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            modules.applyCoordinatorInTransaction(tx, {
              requestId: "30000000-0000-4000-8000-000000000062",
              runId: fixtureIds.run,
            }),
          ),
          /already has an apply result/i,
        );
        await assert.rejects(
          database.sql`
            UPDATE coordinator_apply_results SET result='{}'::jsonb
            WHERE request_id=${applyInput.requestId}
          `,
          /append-only/i,
        );
      },
      { sqlOptions: { max: 2 } },
    );
  },
);

test(
  "coordinator apply rejects stale proof and rolls back unsupported items",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m17_coordinator_apply_atomic",
      async (database) => {
        const modules = await loadModules();
        const { admitted } = await setup(database, modules);
        const unsupportedItemIds = [
          "10000000-0000-4000-8000-00000000000a",
          "10000000-0000-4000-8000-00000000000c",
        ];
        await database.sql.begin("isolation level repeatable read", (tx) =>
          modules.acceptCoordinatorInTransaction(
            tx,
            acceptanceInput(
              admitted,
              unsupportedItemIds,
              "30000000-0000-4000-8000-000000000071",
            ),
          ),
        );
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            modules.applyCoordinatorInTransaction(tx, {
              requestId: "30000000-0000-4000-8000-000000000072",
              runId: fixtureIds.run,
            }),
          ),
          /new quest records are not supported/i,
        );
        const [state] = await database.sql`
          SELECT p.name,p.version AS project_version,q.version AS quest_version,
            (SELECT count(*)::int FROM coordinator_apply_results) AS result_count
          FROM projects p JOIN quests q ON q.project_id=p.id
          WHERE p.id=${fixtureIds.project} AND q.id=${fixtureIds.quest}
        `;
        assert.deepEqual(state, {
          name: "Fixture project",
          project_version: 4,
          quest_version: 3,
          result_count: 0,
        });
        await database.sql`
          UPDATE run_artifacts SET body='tampered', checksum=${"0".repeat(64)}
          WHERE run_id=${fixtureIds.run}
        `;
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            modules.applyCoordinatorInTransaction(tx, {
              requestId: "30000000-0000-4000-8000-000000000073",
              runId: fixtureIds.run,
            }),
          ),
          /artifact|integrity|malformed/i,
        );
      },
      { sqlOptions: { max: 2 } },
    );
  },
);

test(
  "coordinator apply rejects a target changed after owner acceptance",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m17_coordinator_apply_stale",
      async (database) => {
        const modules = await loadModules();
        const { admitted } = await setup(database, modules);
        const selectedItemIds = [
          "10000000-0000-4000-8000-00000000000a",
          "10000000-0000-4000-8000-00000000000b",
        ];
        await database.sql.begin("isolation level repeatable read", (tx) =>
          modules.acceptCoordinatorInTransaction(
            tx,
            acceptanceInput(
              admitted,
              selectedItemIds,
              "30000000-0000-4000-8000-000000000081",
            ),
          ),
        );
        await database.sql`
          UPDATE projects SET name='Concurrent edit',version=5
          WHERE id=${fixtureIds.project} AND version=4
        `;
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            modules.applyCoordinatorInTransaction(tx, {
              requestId: "30000000-0000-4000-8000-000000000082",
              runId: fixtureIds.run,
            }),
          ),
          /changed version|stale/i,
        );
        const [state] = await database.sql`
          SELECT name,version,(SELECT count(*)::int FROM coordinator_apply_results) AS result_count
          FROM projects WHERE id=${fixtureIds.project}
        `;
        assert.deepEqual(state, {
          name: "Concurrent edit",
          version: 5,
          result_count: 0,
        });
      },
      { sqlOptions: { max: 2 } },
    );
  },
);

test(
  "coordinator apply rejects a reviewed quest move while allowing unchanged graph references",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m17_coordinator_apply_move",
      async (database) => {
        const modules = await loadModules();
        const { admitted } = await setup(database, modules, {
          moveQuest: true,
        });
        await database.sql.begin("isolation level repeatable read", (tx) =>
          modules.acceptCoordinatorInTransaction(
            tx,
            acceptanceInput(
              admitted,
              ["10000000-0000-4000-8000-00000000000b"],
              "30000000-0000-4000-8000-000000000091",
            ),
          ),
        );
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            modules.applyCoordinatorInTransaction(tx, {
              requestId: "30000000-0000-4000-8000-000000000092",
              runId: fixtureIds.run,
            }),
          ),
          /Quest graph moves are not supported/i,
        );
        const [state] = await database.sql`
          SELECT project_id,status,version
          FROM quests WHERE id=${fixtureIds.quest}
        `;
        assert.deepEqual(state, {
          project_id: fixtureIds.project,
          status: "ready",
          version: 3,
        });
      },
      { sqlOptions: { max: 2 } },
    );
  },
);
