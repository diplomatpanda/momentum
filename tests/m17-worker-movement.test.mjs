import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { normalizeCoordinatorArtifact, validateMovementDraftBody } =
  await jiti.import("../lib/movement-execution.ts");
const { canonicalJson, coordinatorSourceChecksum } = await jiti.import(
  "../lib/coordinator-codec.ts",
);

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
    /without source citations/,
  );
  assert.match(
    validateMovementDraftBody("Unsupported [source 2]", {
      ...scope,
      kind: "assistant_guide_live",
    }),
    /outside the confirmed Movement scope/,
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
    projectEdits: [],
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
