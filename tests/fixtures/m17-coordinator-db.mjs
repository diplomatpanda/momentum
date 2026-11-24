import { randomUUID } from "node:crypto";
import {
  coordinatorEditPayloadChecksum,
  coordinatorProposalChecksum,
  coordinatorSelectionFingerprint,
  createCoordinatorFixture,
} from "../../lib/coordinator-codec.ts";

export const fixtureIds = {
  run: "10000000-0000-4000-8000-000000000001",
  project: "10000000-0000-4000-8000-000000000002",
  quest: "10000000-0000-4000-8000-000000000003",
  milestone: "10000000-0000-4000-8000-000000000005",
  library: "10000000-0000-4000-8000-000000000006",
};

function selectionFor(proposal) {
  const edits = [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ];
  const selection = {
    runId: fixtureIds.run,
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
    selection,
    selectionFingerprint: coordinatorSelectionFingerprint(selection),
  };
}

export async function seedCoordinatorSources(sql) {
  const now = new Date("2026-01-01T00:00:00Z");
  await sql`
    INSERT INTO content_items
      (id, owner_key, request_id, kind, title, body, status,
       captured_at, created_at, updated_at, version)
    VALUES
      (${fixtureIds.library}, 'local', ${randomUUID()}, 'Link',
       'Fixture source', 'Source text for the fixture.', 'active',
       ${now}, ${now}, ${now}, 2)
  `;
  await sql`
    INSERT INTO projects
      (id, owner_key, request_id, name, description, state, last_decision,
       next_action, checkpoint_at, created_at, updated_at, version)
    VALUES
      (${fixtureIds.project}, 'local', ${randomUUID()}, 'Fixture project',
       'A deterministic project.', 'active', 'Keep the source linked.',
       'Review the plan.', ${now}, ${now}, ${now}, 4)
  `;
  await sql`
    INSERT INTO project_milestones
      (id, owner_key, request_id, project_id, title, position,
       completed_at, version)
    VALUES
      (${fixtureIds.milestone}, 'local', ${randomUUID()}, ${fixtureIds.project},
       'Fixture milestone', 0, NULL, 1)
  `;
  await sql`
    INSERT INTO quests
      (id, owner_key, request_id, project_id, title, notes, estimate_minutes,
       status, blocked_reason, created_at, updated_at, version,
       parent_quest_id, milestone_id)
    VALUES
      (${fixtureIds.quest}, 'local', ${randomUUID()}, ${fixtureIds.project},
       'Read the brief', 'Keep the source linked.', 30, 'ready', NULL,
       ${now}, ${now}, 3, NULL, ${fixtureIds.milestone})
  `;
}

export function admissionInput() {
  const proposal = createCoordinatorFixture();
  const { selection, selectionFingerprint } = selectionFor(proposal);
  return {
    assistantRequestId: "10000000-0000-4000-8000-0000000000e1",
    requestId: "10000000-0000-4000-8000-0000000000e2",
    attemptRequestId: "10000000-0000-4000-8000-0000000000e3",
    question: proposal.goal,
    preflight: {
      runId: fixtureIds.run,
      proposalVersion: 1,
      immutableArtifactChecksum: coordinatorProposalChecksum(proposal),
      proposal,
      selection,
      selectionFingerprint,
    },
  };
}
