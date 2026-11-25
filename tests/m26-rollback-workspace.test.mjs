import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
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

async function setup(database, includeQuest = false) {
  process.env.DATABASE_URL = database.url;
  const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
  const ledger = await jiti.import("../lib/db/m26-import.ts");
  const workspace = await jiti.import("../lib/db/m26-workspace-apply.ts");
  const rollback = await jiti.import("../lib/db/m26-rollback.ts");
  const entries = [synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[0]];
  if (includeQuest) entries.push(synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[4]);
  const plan = synthetic.buildSyntheticImportPlan({
    scope: scope(synthetic),
    sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
    manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
    entries,
  });
  const started = await database.sql.begin((tx) =>
    ledger.beginSyntheticApplyInTransaction(tx, {
      scope: scope(synthetic),
      plan,
      expectedCounts: includeQuest
        ? { projects: 1, quests: 1 }
        : { projects: 1 },
      leaseOwner: "workspace-apply-owner",
      leaseMs: 60_000,
    }),
  );
  const lease = {
    plan,
    batchId: plan.batch.id,
    leaseOwner: "workspace-apply-owner",
    leaseFence: started.batch.leaseFence,
  };
  await database.sql.begin((tx) =>
    workspace.applySyntheticWorkspaceInTransaction(tx, lease),
  );
  const applied = await database.sql.begin((tx) =>
    ledger.finalizeSyntheticApplyInTransaction(tx, {
      plan,
      expectedCounts: includeQuest
        ? { projects: 1, quests: 1 }
        : { projects: 1 },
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
      leaseOwner: "workspace-rollback-owner",
      leaseMs: 60_000,
    }),
  );
  const project = plan.entries.find((entry) => entry.entryKind === "project");
  const quest = plan.entries.find((entry) => entry.entryKind === "quest");
  assert.ok(project);
  return { ledger, rollback, plan, project, quest, admitted };
}

function rollbackInput(state) {
  return {
    batchId: state.plan.batch.id,
    rollbackRequestId: state.admitted.authorization.rollbackRequestId,
    authorizationChecksum: state.admitted.authorization.confirmationChecksum,
    leaseOwner: "workspace-rollback-owner",
    leaseFence: state.admitted.batch.leaseFence,
    entryId: state.project.id,
    sequence: state.project.sequence,
  };
}

test(
  "M26 project inverse archives an unchanged batch-created project and replays exactly",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m26_rb_project_positive",
      async (database) => {
        const state = await setup(database);
        const result = await database.sql.begin((tx) =>
          state.rollback.rollbackSyntheticProjectInTransaction(
            tx,
            rollbackInput(state),
          ),
        );
        assert.equal(result.result, "archived");
        assert.equal(result.status, "rolled_back");
        const row = Array.from(
          await database.sql`
          SELECT id, state, archived_from_state, version
            FROM projects WHERE id=${state.project.destinationId}
        `,
        )[0];
        assert.deepEqual(row, {
          id: state.project.destinationId,
          state: "archived",
          archived_from_state: "idea",
          version: 2,
        });
        const replay = await database.sql.begin((tx) =>
          state.rollback.rollbackSyntheticProjectInTransaction(
            tx,
            rollbackInput(state),
          ),
        );
        assert.equal(replay.replayed, true);
        assert.equal(
          replay.receipt.receipt_checksum,
          result.receipt.receipt_checksum,
        );
        assert.equal(
          Array.from(
            await database.sql`
            SELECT count(*)::int AS count
              FROM import_operation_receipts
             WHERE batch_id=${state.plan.batch.id} AND operation='rollback'
          `,
          )[0].count,
          1,
        );
      },
    );
  },
);

test(
  "M26 project inverse preserves a later edit and the canonical project ID",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("m26_rb_project_edit", async (database) => {
      const state = await setup(database);
      await database.sql`
        UPDATE projects SET name='Owner edited project'
         WHERE id=${state.project.destinationId}
      `;
      const result = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticProjectInTransaction(
          tx,
          rollbackInput(state),
        ),
      );
      assert.equal(result.result, "conflict");
      assert.equal(result.evidence.reasonCode, "project-changed");
      const row = Array.from(
        await database.sql`
          SELECT id, name, state, version
            FROM projects WHERE id=${state.project.destinationId}
        `,
      )[0];
      assert.deepEqual(row, {
        id: state.project.destinationId,
        name: "Owner edited project",
        state: "idea",
        version: 1,
      });
    });
  },
);

test(
  "M26 project inverse archives a project with an unchanged batch child and retains the child",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("m26_rb_project_child", async (database) => {
      const state = await setup(database, true);
      const result = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticProjectInTransaction(
          tx,
          rollbackInput(state),
        ),
      );
      assert.equal(result.result, "archived");
      assert.equal(result.evidence.reasonCode, "batch-owned-unchanged");
      const row = Array.from(
        await database.sql`
          SELECT id, state, archived_from_state FROM projects
           WHERE id=${state.project.destinationId}
        `,
      )[0];
      assert.deepEqual(row, {
        id: state.project.destinationId,
        state: "archived",
        archived_from_state: "idea",
      });
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT id, project_id, status, version
              FROM quests WHERE id=${state.quest.destinationId}
          `,
        )[0],
        {
          id: state.quest.destinationId,
          project_id: state.project.destinationId,
          status: "ready",
          version: 1,
        },
      );
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT result, reason_code
              FROM import_operation_receipts
             WHERE batch_id=${state.plan.batch.id}
               AND entry_id=${state.quest.id}
               AND operation='rollback'
          `,
        )[0],
        { result: "skipped", reason_code: "retained-project-child" },
      );
      const replay = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticProjectInTransaction(
          tx,
          rollbackInput(state),
        ),
      );
      assert.equal(replay.replayed, true);
      assert.equal(
        Array.from(
          await database.sql`
            SELECT count(*)::int AS count
              FROM import_operation_receipts
             WHERE batch_id=${state.plan.batch.id} AND operation='rollback'
          `,
        )[0].count,
        2,
      );
    });
  },
);

test(
  "M26 project inverse retains a project when its child has an open run",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m26_rb_project_child_run",
      async (database) => {
        const state = await setup(database, true);
        const agent = Array.from(
          await database.sql`SELECT id FROM agents ORDER BY id LIMIT 1`,
        )[0];
        await database.sql`
        INSERT INTO agent_runs
          (id, quest_id, agent_id, request_id, scenario, status, scope, adapter_id)
        VALUES
          (${randomUUID()}, ${state.quest.destinationId}, ${agent.id},
           ${randomUUID()}, 'draft', 'queued', '{}'::jsonb, 'mock')
      `;
        const result = await database.sql.begin((tx) =>
          state.rollback.rollbackSyntheticProjectInTransaction(
            tx,
            rollbackInput(state),
          ),
        );
        assert.equal(result.result, "skipped");
        assert.equal(result.evidence.reasonCode, "active-run");
        assert.deepEqual(
          Array.from(
            await database.sql`
            SELECT state FROM projects WHERE id=${state.project.destinationId}
          `,
          )[0],
          { state: "idea" },
        );
        assert.equal(
          Array.from(
            await database.sql`
            SELECT count(*)::int AS count
              FROM import_operation_receipts
             WHERE batch_id=${state.plan.batch.id}
               AND entry_id=${state.quest.id}
               AND operation='rollback'
          `,
          )[0].count,
          0,
        );
      },
    );
  },
);

test(
  "M26 project inverse retains a project when its child was edited",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m26_rb_project_child_edit",
      async (database) => {
        const state = await setup(database, true);
        await database.sql`
        UPDATE quests SET title='Owner edited child'
         WHERE id=${state.quest.destinationId}
      `;
        const result = await database.sql.begin((tx) =>
          state.rollback.rollbackSyntheticProjectInTransaction(
            tx,
            rollbackInput(state),
          ),
        );
        assert.equal(result.result, "skipped");
        assert.equal(result.evidence.reasonCode, "shared-reference");
        assert.deepEqual(
          Array.from(
            await database.sql`
            SELECT state FROM projects
             WHERE id=${state.project.destinationId}
          `,
          )[0],
          { state: "idea" },
        );
        assert.equal(
          Array.from(
            await database.sql`
            SELECT title FROM quests WHERE id=${state.quest.destinationId}
          `,
          )[0].title,
          "Owner edited child",
        );
      },
    );
  },
);

test(
  "M26 project inverse retains a project with a foreign-owned child",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "m26_rb_project_child_foreign",
      async (database) => {
        const state = await setup(database, true);
        await database.sql`
        UPDATE quests SET owner_key='foreign'
         WHERE id=${state.quest.destinationId}
      `;
        const result = await database.sql.begin((tx) =>
          state.rollback.rollbackSyntheticProjectInTransaction(
            tx,
            rollbackInput(state),
          ),
        );
        assert.equal(result.result, "skipped");
        assert.equal(result.evidence.reasonCode, "shared-reference");
        assert.deepEqual(
          Array.from(
            await database.sql`
            SELECT state FROM projects WHERE id=${state.project.destinationId}
          `,
          )[0],
          { state: "idea" },
        );
        assert.deepEqual(
          Array.from(
            await database.sql`
            SELECT owner_key, id FROM quests WHERE id=${state.quest.destinationId}
          `,
          )[0],
          { owner_key: "foreign", id: state.quest.destinationId },
        );
      },
    );
  },
);

test(
  "M26 project inverse preserves a foreign-owned canonical ID",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("m26_rb_project_foreign", async (database) => {
      const state = await setup(database);
      await database.sql`
        UPDATE projects SET owner_key='foreign'
         WHERE id=${state.project.destinationId}
      `;
      const result = await database.sql.begin((tx) =>
        state.rollback.rollbackSyntheticProjectInTransaction(
          tx,
          rollbackInput(state),
        ),
      );
      assert.equal(result.result, "conflict");
      assert.equal(result.evidence.reasonCode, "foreign-owner");
      assert.deepEqual(
        Array.from(
          await database.sql`
            SELECT id, owner_key, state
              FROM projects WHERE id=${state.project.destinationId}
          `,
        )[0],
        {
          id: state.project.destinationId,
          owner_key: "foreign",
          state: "idea",
        },
      );
    });
  },
);
