import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  coordinatorEditPayloadChecksum,
  coordinatorProposalChecksum,
  coordinatorSelectionFingerprint,
  createCoordinatorFixture,
} from "../lib/coordinator-codec.ts";
import { withDisposableDatabase } from "./disposable-database.mjs";

const ids = {
  run: "10000000-0000-4000-8000-000000000001",
  project: "10000000-0000-4000-8000-000000000002",
  quest: "10000000-0000-4000-8000-000000000003",
  milestone: "10000000-0000-4000-8000-000000000005",
  library: "10000000-0000-4000-8000-000000000006",
  projectItem: "10000000-0000-4000-8000-00000000000a",
  questItemA: "10000000-0000-4000-8000-00000000000b",
};

function selectedInput(
  proposal,
  itemIds,
  runId = ids.run,
  requestId = randomUUID(),
) {
  const edits = [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ].filter((edit) => itemIds.includes(edit.itemId));
  const selection = {
    runId,
    proposalVersion: 1,
    immutableArtifactChecksum: coordinatorProposalChecksum(proposal),
    items: edits.map((edit) => ({
      itemId: edit.itemId,
      kind: edit.kind,
      targetId: edit.targetId,
      expectedVersion: edit.expectedVersion,
      payloadChecksum: coordinatorEditPayloadChecksum(edit),
    })),
  };
  return {
    requestId,
    runId,
    proposalVersion: 1,
    immutableArtifactChecksum: coordinatorProposalChecksum(proposal),
    proposal,
    selection,
    selectionFingerprint: coordinatorSelectionFingerprint(selection),
  };
}

async function seed(sql) {
  const now = new Date("2026-01-01T00:00:00Z");
  await sql`
    INSERT INTO content_items
      (id,owner_key,request_id,kind,title,body,status,captured_at,created_at,updated_at,version)
    VALUES
      (${ids.library},'local',${randomUUID()},'Link','Fixture source',
       'Source text for the fixture.','active',${now},${now},${now},2)
  `;
  await sql`
    INSERT INTO projects
      (id,owner_key,request_id,name,description,state,last_decision,next_action,
       checkpoint_at,created_at,updated_at,version)
    VALUES
      (${ids.project},'local',${randomUUID()},'Fixture project',
       'A deterministic project.','active','Keep the source linked.',
       'Review the plan.',${now},${now},${now},4)
  `;
  await sql`
    INSERT INTO project_milestones
      (id,owner_key,request_id,project_id,title,position,completed_at,version)
    VALUES
      (${ids.milestone},'local',${randomUUID()},${ids.project},
       'Fixture milestone',0,NULL,1)
  `;
  await sql`
    INSERT INTO quests
      (id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,
       blocked_reason,created_at,updated_at,version,parent_quest_id,milestone_id,
       source_item_id)
    VALUES
      (${ids.quest},'local',${randomUUID()},${ids.project},'Read the brief',
       'Keep the source linked.',30,'ready',NULL,${now},${now},3,NULL,
       ${ids.milestone},${ids.library})
  `;
}

async function readState(sql) {
  const [row] = await sql`
    SELECT p.name,p.version AS project_version,q.status,q.version AS quest_version,
      q.source_item_id
    FROM projects p JOIN quests q ON q.project_id=p.id
    WHERE p.id=${ids.project} AND q.id=${ids.quest}
  `;
  return { ...row };
}

test(
  "disposable coordinator apply proof binds selection, rolls back groups, and replays",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_m17_apply_proof",
      async (database) => {
        const { createJiti } = await import("jiti");
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          interopDefault: false,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const { applyCoordinatorSelectionProofInTransaction } =
          await jiti.import("../lib/db/coordinator-apply-proof.ts");
        await seed(database.sql);
        await database.sql.unsafe(`
          CREATE TEMP TABLE m17_coordinator_apply_proof_receipts (
            request_id UUID PRIMARY KEY,
            run_id UUID NOT NULL,
            proposal_version INTEGER NOT NULL,
            immutable_artifact_checksum TEXT NOT NULL,
            selection_fingerprint TEXT NOT NULL,
            item_ids JSONB NOT NULL,
            result JSONB NOT NULL
          ) ON COMMIT PRESERVE ROWS
        `);
        const proposal = structuredClone(createCoordinatorFixture());
        proposal.projectEdits = proposal.projectEdits.map((edit) =>
          edit.itemId === ids.projectItem
            ? { ...edit, payload: { name: "Reviewed project" } }
            : edit,
        );
        const input = selectedInput(proposal, [
          ids.projectItem,
          ids.questItemA,
        ]);
        const before = await readState(database.sql);

        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            applyCoordinatorSelectionProofInTransaction(tx, {
              ...input,
              failAfterItem: 1,
            }),
          ),
          /Injected apply-proof failure/,
        );
        assert.deepEqual(await readState(database.sql), before);
        const [failedReceipt] = await database.sql`
          SELECT count(*)::int AS count
          FROM m17_coordinator_apply_proof_receipts
        `;
        assert.equal(failedReceipt.count, 0);

        const raceInput = selectedInput(
          proposal,
          [ids.projectItem, ids.questItemA],
          ids.run,
          "10000000-0000-4000-8000-000000000012",
        );
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            applyCoordinatorSelectionProofInTransaction(tx, {
              ...raceInput,
              afterInitialPreflight: async (raceTx) => {
                await raceTx`
                  UPDATE projects
                  SET version=version+1
                  WHERE id=${ids.project}
                `;
              },
            }),
          ),
          /has changed version/,
        );
        assert.deepEqual(await readState(database.sql), before);

        const first = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => applyCoordinatorSelectionProofInTransaction(tx, input),
        );
        assert.equal(first.created, true);
        assert.deepEqual(first.receipt.items, [
          {
            itemId: ids.projectItem,
            kind: "project",
            targetId: ids.project,
            version: 5,
          },
          {
            itemId: ids.questItemA,
            kind: "quest",
            targetId: ids.quest,
            version: 4,
          },
        ]);
        const applied = await readState(database.sql);
        assert.deepEqual(applied, {
          name: "Reviewed project",
          project_version: 5,
          status: "in_progress",
          quest_version: 4,
          source_item_id: ids.library,
        });

        const replay = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => applyCoordinatorSelectionProofInTransaction(tx, input),
        );
        assert.equal(replay.created, false);
        assert.deepEqual(replay.receipt, first.receipt);
        const [receiptCount] = await database.sql`
          SELECT count(*)::int AS count
          FROM m17_coordinator_apply_proof_receipts
        `;
        assert.equal(receiptCount.count, 1);

        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            applyCoordinatorSelectionProofInTransaction(tx, {
              ...input,
              selectionFingerprint: "a".repeat(64),
            }),
          ),
          /different reviewed selection/,
        );

        const stale = selectedInput(
          proposal,
          [ids.projectItem, ids.questItemA],
          "10000000-0000-4000-8000-000000000011",
        );
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            applyCoordinatorSelectionProofInTransaction(tx, stale),
          ),
          /has changed version/,
        );
        assert.deepEqual(await readState(database.sql), applied);
      },
      { sqlOptions: { max: 1 } },
    );
  },
);
