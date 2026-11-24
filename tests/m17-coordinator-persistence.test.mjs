import assert from "node:assert/strict";
import { test } from "node:test";
import {
  coordinatorEditPayloadChecksum,
  coordinatorProposalChecksum,
  coordinatorSelectionFingerprint,
  createCoordinatorFixture,
} from "../lib/coordinator-codec.ts";
import {
  CoordinatorPreflightError,
  preflightCoordinatorTx,
} from "../lib/db/coordinator-preflight.ts";
import {
  CoordinatorPersistenceError,
  buildCoordinatorPersistenceRecipe,
  compareCoordinatorReplay,
  coordinatorRequestFingerprint,
  validateCoordinatorPersistenceRecipe,
} from "../lib/coordinator-persistence.ts";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";

const fixtureIds = {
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

function mockTransaction() {
  const library = {
    id: fixtureIds.library,
    owner_key: "local",
    version: 2,
    status: "active",
    title: "Fixture source",
    body: "Source text for the fixture.",
  };
  const project = {
    id: fixtureIds.project,
    owner_key: "local",
    version: 4,
    name: "Fixture project",
    state: "active",
    last_decision: "Keep the source linked.",
    next_action: "Review the plan.",
    checkpoint_at: new Date(),
  };
  const quest = {
    id: fixtureIds.quest,
    owner_key: "local",
    version: 3,
    project_id: fixtureIds.project,
    title: "Read the brief",
    notes: "Keep the source linked.",
    estimate_minutes: 30,
    status: "ready",
    blocked_reason: null,
    parent_quest_id: null,
    milestone_id: fixtureIds.milestone,
    project_owner_key: "local",
    project_state: "active",
  };
  return async (strings, ...values) => {
    const query = strings.join("?");
    if (!/^\s*select\b/i.test(query))
      throw new Error(`preflight attempted a non-read query: ${query}`);
    const id = values[0];
    if (query.includes("FROM content_items"))
      return library.id === id ? [library] : [];
    if (query.includes("FROM projects"))
      return project.id === id ? [project] : [];
    if (query.includes("FROM quests q")) return quest.id === id ? [quest] : [];
    if (query.includes("FROM project_milestones")) return [];
    throw new Error(`unhandled mock query: ${query}`);
  };
}

async function fixturePreflight() {
  const proposal = createCoordinatorFixture();
  const { selection, selectionFingerprint } = selectionFor(proposal);
  return preflightCoordinatorTx(mockTransaction(), {
    runId: fixtureIds.run,
    proposalVersion: 1,
    immutableArtifactChecksum: coordinatorProposalChecksum(proposal),
    proposal,
    selection,
    selectionFingerprint,
  });
}

function inputFor(preflight, overrides = {}) {
  return {
    assistantRequestId: "10000000-0000-4000-8000-0000000000e1",
    requestId: "10000000-0000-4000-8000-0000000000e2",
    attemptRequestId: "10000000-0000-4000-8000-0000000000e3",
    question: preflight.proposal.goal,
    preflight,
    ...overrides,
  };
}

test("builds the bounded fixture persistence recipe from checked preflight", async () => {
  const preflight = await fixturePreflight();
  const recipe = buildCoordinatorPersistenceRecipe(inputFor(preflight));

  assert.deepEqual(Object.keys(recipe.request.scope).sort(), [
    "destination",
    "fixtureRevision",
    "goal",
    "immutableArtifactChecksum",
    "proposalVersion",
    "selectionFingerprint",
    "sourceRefs",
  ]);
  assert.equal(recipe.request.kind, "coordinator");
  assert.equal(recipe.run.scope.kind, "assistant_coordinator");
  const runScopeBase = Object.fromEntries(
    Object.entries(recipe.run.scope).filter(([key]) => key !== "kind"),
  );
  assert.deepEqual(runScopeBase, recipe.request.scope);
  assert.equal(recipe.request.question, preflight.proposal.goal);
  assert.equal(recipe.artifact.body, canonicalJson(preflight.proposal));
  assert.equal(
    recipe.artifact.checksum,
    recipe.request.scope.immutableArtifactChecksum,
  );
  assert.equal(
    recipe.request.fingerprint,
    coordinatorRequestFingerprint(recipe.request.scope),
  );
  assert.deepEqual(recipe.events, [
    {
      sequence: 1,
      type: "queued",
      requestId: recipe.run.requestId,
      payload: {
        assistantRequestId: recipe.request.id,
        destination: "mock",
        kind: "assistant_coordinator",
      },
    },
    {
      sequence: 2,
      type: "assistant_completed",
      payload: {
        assistantRequestId: recipe.request.id,
        kind: "assistant_coordinator",
        immutableArtifactChecksum: recipe.artifact.checksum,
        selectionFingerprint: recipe.request.scope.selectionFingerprint,
        proposalVersion: 1,
      },
    },
  ]);
  assert.equal("requestId" in recipe.events[1], false);
  assert.deepEqual(validateCoordinatorPersistenceRecipe(recipe), recipe);
});

test("same logical request replays with a flexible row ID but bound attempt ID", async () => {
  const preflight = await fixturePreflight();
  const saved = buildCoordinatorPersistenceRecipe(inputFor(preflight));
  const candidate = buildCoordinatorPersistenceRecipe(
    inputFor(preflight, {
      assistantRequestId: "10000000-0000-4000-8000-0000000000e4",
    }),
  );
  const replay = compareCoordinatorReplay(saved, candidate);
  assert.equal(replay.kind, "replay");
  assert.deepEqual(replay.recipe, saved);

  const reorderedPreflight = structuredClone(preflight);
  reorderedPreflight.selection.items.reverse();
  const normalizedReplay = buildCoordinatorPersistenceRecipe(
    inputFor(reorderedPreflight, {
      assistantRequestId: "10000000-0000-4000-8000-0000000000e4",
    }),
  );
  assert.equal(
    compareCoordinatorReplay(saved, normalizedReplay).kind,
    "replay",
  );
  assert.throws(
    () =>
      compareCoordinatorReplay(
        saved,
        buildCoordinatorPersistenceRecipe(
          inputFor(preflight, {
            assistantRequestId: "10000000-0000-4000-8000-0000000000e4",
            attemptRequestId: "10000000-0000-4000-8000-0000000000e5",
          }),
        ),
      ),
    (error) =>
      error instanceof CoordinatorPersistenceError &&
      error.reason === "request_conflict",
  );
  assert.throws(
    () =>
      buildCoordinatorPersistenceRecipe(
        inputFor(preflight, { fixtureRevision: "m17-coordinator-fixture-v2" }),
      ),
    (error) =>
      error instanceof CoordinatorPersistenceError &&
      error.reason === "invalid",
  );
});

test("rejects artifact, event, selection, and goal tampering before persistence", async () => {
  const preflight = await fixturePreflight();
  const recipe = buildCoordinatorPersistenceRecipe(inputFor(preflight));

  const artifactTamper = structuredClone(recipe);
  artifactTamper.artifact.body = artifactTamper.artifact.body.replace(
    "linked plan",
    "tampered plan",
  );
  assert.throws(
    () => validateCoordinatorPersistenceRecipe(artifactTamper),
    (error) =>
      error instanceof CoordinatorPersistenceError &&
      error.reason === "integrity",
  );

  const eventTamper = structuredClone(recipe);
  eventTamper.events[1].payload.selectionFingerprint = "0".repeat(64);
  assert.throws(
    () => validateCoordinatorPersistenceRecipe(eventTamper),
    (error) =>
      error instanceof CoordinatorPersistenceError &&
      error.reason === "integrity",
  );

  const runScopeTamper = structuredClone(recipe);
  runScopeTamper.run.scope.goal = "different";
  assert.throws(
    () => validateCoordinatorPersistenceRecipe(runScopeTamper),
    (error) =>
      error instanceof CoordinatorPersistenceError &&
      error.reason === "integrity",
  );

  const selectionTamper = structuredClone(preflight);
  selectionTamper.selection.items[0].payloadChecksum = "0".repeat(64);
  assert.throws(
    () => buildCoordinatorPersistenceRecipe(inputFor(selectionTamper)),
    (error) => error instanceof CoordinatorPreflightError,
  );

  assert.throws(
    () =>
      buildCoordinatorPersistenceRecipe(
        inputFor(preflight, { question: "A different goal" }),
      ),
    (error) =>
      error instanceof CoordinatorPersistenceError &&
      error.reason === "invalid",
  );
});
