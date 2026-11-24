import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  MOVEMENT_MISSING_EVIDENCE,
  normalizeCoordinatorArtifact,
  validateMovementDraftBody,
} = await jiti.import("../lib/movement-execution.ts");
const { parseScope } = await jiti.import("../worker/scope.ts");
const {
  canonicalJson,
  canonicalQuestSourceProjection,
  coordinatorSourceChecksum,
} = await jiti.import("../lib/coordinator-codec.ts");

const source = {
  kind: "library",
  id: "10000000-0000-4000-8000-000000000006",
  version: 2,
  title: "Garden note",
  body: "Keep the planting plan linked.",
  checksum: coordinatorSourceChecksum(
    "library",
    "Keep the planting plan linked.",
  ),
};
const scope = {
  kind: "assistant_coordinator",
  goal: "Plan the next planting",
  questTitle: "",
  questNotes: null,
  items: [],
  capabilityIds: ["read_library", "write_draft"],
  guideSources: [source],
  movement: {
    agentVersion: 3,
    destination: "opencode",
    target: { kind: "new_project", title: "Garden" },
  },
};

test("live Movement prose requires bounded source markers", () => {
  assert.equal(
    validateMovementDraftBody("The plan is supported. [source 1]", {
      ...scope,
      kind: "assistant_guide_live",
    }),
    null,
  );
  assert.match(
    validateMovementDraftBody("The plan is supported.", {
      ...scope,
      kind: "assistant_briefing",
    }),
    /uncited Movement line/,
  );
  assert.match(
    validateMovementDraftBody("Unsupported [source 2]", {
      ...scope,
      kind: "assistant_guide_live",
    }),
    /outside the confirmed Movement scope/,
  );
  assert.match(
    validateMovementDraftBody("Grounded [source 1]\nUncited continuation", {
      ...scope,
      kind: "assistant_guide_live",
    }),
    /uncited Movement line/,
  );
  assert.equal(
    validateMovementDraftBody(MOVEMENT_MISSING_EVIDENCE, {
      ...scope,
      kind: "assistant_briefing",
    }),
    null,
  );
  assert.match(
    validateMovementDraftBody("Grounded [source 01]", {
      ...scope,
      kind: "assistant_guide_live",
    }),
    /outside the confirmed Movement scope/,
  );
});

test("persisted Movement scopes reject malformed or mode-incompatible sources", () => {
  const liveScope = {
    ...scope,
    kind: "assistant_guide_live",
    movement: {
      ...scope.movement,
      target: null,
    },
    guideSources: [
      {
        ...source,
        kind: "run",
        href: "/runs/10000000-0000-4000-8000-000000000006",
      },
    ],
  };
  assert.ok(parseScope(liveScope));
  assert.equal(
    parseScope({
      ...liveScope,
      kind: "assistant_coordinator",
    }),
    null,
  );
  assert.equal(
    parseScope({
      ...liveScope,
      guideSources: [{ ...liveScope.guideSources[0], id: "not-a-uuid" }],
    }),
    null,
  );
  assert.equal(
    parseScope({
      ...liveScope,
      guideSources: [
        { ...liveScope.guideSources[0], checksum: "A".repeat(64) },
      ],
    }),
    null,
  );
  assert.equal(
    parseScope({
      ...liveScope,
      guideSources: [{ ...liveScope.guideSources[0], injected: true }],
    }),
    null,
  );
});

test("coordinator output is canonical and cannot cite outside scope", () => {
  const proposal = {
    contractVersion: 1,
    kind: "assistant_coordinator_proposal",
    goal: scope.goal,
    sourceRefs: [
      {
        kind: source.kind,
        id: source.id,
        version: source.version,
        checksum: source.checksum,
      },
    ],
    projectEdits: [
      {
        itemId: "10000000-0000-4000-8000-00000000000a",
        targetId: null,
        expectedVersion: null,
        kind: "project",
        payload: { name: "Garden plan" },
      },
    ],
    questEdits: [],
    prerequisiteEdits: [],
    recommendations: { assignments: [], equipment: [] },
  };
  const normalized = normalizeCoordinatorArtifact(
    JSON.stringify(proposal, null, 2),
    scope,
  );
  assert.equal("error" in normalized, false);
  if (!("error" in normalized))
    assert.equal(normalized.body, canonicalJson(proposal));
  assert.match(
    normalizeCoordinatorArtifact(
      JSON.stringify({ ...proposal, projectEdits: [] }),
      scope,
    ).error,
    /empty proposal/,
  );

  const outside = {
    ...proposal,
    sourceRefs: [
      {
        ...proposal.sourceRefs[0],
        id: "10000000-0000-4000-8000-000000000007",
      },
    ],
  };
  assert.match(
    normalizeCoordinatorArtifact(JSON.stringify(outside), scope).error,
    /outside the confirmed scope/,
  );
});

test("new-project and standalone coordinator targets stay mode-bounded", () => {
  const projectId = "10000000-0000-4000-8000-000000000002";
  const questId = "10000000-0000-4000-8000-000000000003";
  const newProjectWithExistingEdit = {
    contractVersion: 1,
    kind: "assistant_coordinator_proposal",
    goal: scope.goal,
    sourceRefs: [],
    projectEdits: [
      {
        itemId: "10000000-0000-4000-8000-00000000000a",
        targetId: projectId,
        expectedVersion: 4,
        kind: "project",
        payload: { description: "Unrelated project change" },
      },
    ],
    questEdits: [],
    prerequisiteEdits: [],
    recommendations: { assignments: [], equipment: [] },
  };
  assert.match(
    normalizeCoordinatorArtifact(
      JSON.stringify(newProjectWithExistingEdit),
      scope,
    ).error,
    /new-project plan/,
  );

  const quest = canonicalQuestSourceProjection({
    kind: "quest",
    id: questId,
    version: 3,
    projectId: null,
    title: "Standalone quest",
    notes: "Notes",
    estimateMinutes: null,
    status: "ready",
    blockedReason: null,
    parentQuestId: null,
    milestoneId: null,
  });
  const questSource = {
    kind: "quest",
    id: questId,
    version: 3,
    title: quest.title,
    body: canonicalJson(quest),
    checksum: coordinatorSourceChecksum("quest", quest),
  };
  const standaloneScope = {
    ...scope,
    movement: {
      ...scope.movement,
      target: { kind: "standalone" },
    },
    guideSources: [questSource],
  };
  const standaloneNewQuest = {
    contractVersion: 1,
    kind: "assistant_coordinator_proposal",
    goal: standaloneScope.goal,
    sourceRefs: [],
    projectEdits: [],
    questEdits: [
      {
        itemId: "10000000-0000-4000-8000-00000000000b",
        targetId: null,
        expectedVersion: null,
        kind: "quest",
        payload: { title: "A standalone task" },
      },
    ],
    prerequisiteEdits: [],
    recommendations: { assignments: [], equipment: [] },
  };
  assert.equal(
    "error" in
      normalizeCoordinatorArtifact(
        JSON.stringify(standaloneNewQuest),
        standaloneScope,
      ),
    false,
  );
  const standaloneExisting = {
    ...standaloneNewQuest,
    questEdits: [
      {
        ...standaloneNewQuest.questEdits[0],
        itemId: "10000000-0000-4000-8000-00000000000c",
        targetId: questId,
        expectedVersion: 3,
        payload: { notes: "Refined standalone notes." },
      },
    ],
    sourceRefs: [
      {
        kind: "quest",
        id: questId,
        version: 3,
        checksum: questSource.checksum,
      },
    ],
  };
  assert.equal(
    "error" in
      normalizeCoordinatorArtifact(
        JSON.stringify(standaloneExisting),
        standaloneScope,
      ),
    false,
  );
  const linked = {
    ...standaloneNewQuest,
    questEdits: [
      {
        ...standaloneNewQuest.questEdits[0],
        payload: { title: "Linked", projectId },
      },
    ],
  };
  assert.match(
    normalizeCoordinatorArtifact(JSON.stringify(linked), standaloneScope).error,
    /standalone quest/,
  );
});

test("existing-project coordinator edits stay bound to reviewed quest sources", () => {
  const projectId = "10000000-0000-4000-8000-000000000002";
  const questId = "10000000-0000-4000-8000-000000000003";
  const quest = canonicalQuestSourceProjection({
    kind: "quest",
    id: questId,
    version: 3,
    projectId,
    title: "Read the brief",
    notes: "Keep the source linked.",
    estimateMinutes: 30,
    status: "ready",
    blockedReason: null,
    parentQuestId: null,
    milestoneId: null,
  });
  const questSource = {
    kind: "quest",
    id: questId,
    version: 3,
    title: quest.title,
    body: canonicalJson(quest),
    checksum: coordinatorSourceChecksum("quest", quest),
  };
  const existingScope = {
    ...scope,
    guideSources: [questSource],
    movement: {
      agentVersion: 3,
      destination: "opencode",
      target: {
        kind: "existing_project",
        projectId,
        version: 4,
        title: "Garden",
      },
    },
  };
  const proposal = {
    contractVersion: 1,
    kind: "assistant_coordinator_proposal",
    goal: existingScope.goal,
    sourceRefs: [
      {
        kind: "quest",
        id: questId,
        version: 3,
        checksum: questSource.checksum,
      },
    ],
    projectEdits: [],
    questEdits: [
      {
        itemId: "10000000-0000-4000-8000-00000000000b",
        targetId: questId,
        expectedVersion: 3,
        kind: "quest",
        payload: { notes: "Refined notes." },
      },
    ],
    prerequisiteEdits: [],
    recommendations: { assignments: [], equipment: [] },
  };
  assert.equal(
    "error" in
      normalizeCoordinatorArtifact(JSON.stringify(proposal), existingScope),
    false,
  );

  const unsupportedMilestone = {
    ...proposal,
    projectEdits: [
      {
        itemId: "10000000-0000-4000-8000-00000000000d",
        targetId: null,
        expectedVersion: null,
        kind: "milestone",
        payload: { projectId, title: "Unsupported milestone" },
      },
    ],
  };
  assert.match(
    normalizeCoordinatorArtifact(
      JSON.stringify(unsupportedMilestone),
      existingScope,
    ).error,
    /cannot edit milestones/,
  );
  const unrelated = {
    ...proposal,
    questEdits: [
      {
        ...proposal.questEdits[0],
        targetId: "10000000-0000-4000-8000-00000000000c",
      },
    ],
  };
  assert.match(
    normalizeCoordinatorArtifact(JSON.stringify(unrelated), existingScope)
      .error,
    /outside the confirmed project/,
  );

  const changedTarget = {
    ...existingScope,
    movement: {
      ...existingScope.movement,
      target: {
        kind: "existing_project",
        projectId: "10000000-0000-4000-8000-000000000004",
        version: 1,
        title: "Other",
      },
    },
  };
  assert.match(
    normalizeCoordinatorArtifact(JSON.stringify(proposal), changedTarget).error,
    /outside the confirmed project/,
  );
});
