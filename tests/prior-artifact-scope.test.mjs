import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { simulatedArtifact } from "../worker-dist/worker/simulation.js";
import { buildDraftPrompt } from "../scripts/workstation-executor.mjs";

test("quest revisions carry the prior draft into the deterministic adapter input", () => {
  const priorBody = "# Earlier draft\n\nKeep the original evidence.";
  const checksum = createHash("sha256").update(priorBody).digest("hex");
  const result = simulatedArtifact({
    kind: "quest",
    goal: "Improve the draft",
    questTitle: "A quest",
    questNotes: null,
    items: [],
    capabilityIds: ["write_draft"],
    priorArtifact: {
      runId: "00000000-0000-4000-8000-000000000001",
      checksum,
      body: priorBody,
      end: null,
    },
  });
  assert.match(result.body, /## Previous draft/);
  assert.match(result.body, /Keep the original evidence/);
});

test("workstation executor sends only the approved prior draft text", () => {
  const input = {
    goal: "Revise the closing sentence",
    companion: { instructions: "Produce a short draft" },
    sources: [],
    revisionFeedback: "Keep the original opening",
  };
  const excerpt = "Unique approved sentence from an earlier draft";
  const prompt = buildDraftPrompt({ ...input, priorDraft: { body: excerpt } });
  assert.ok(prompt.includes(excerpt));
  assert.ok(!buildDraftPrompt(input).includes(excerpt));
  assert.throws(() => buildDraftPrompt({ ...input, priorDraft: { body: {} } }));
});
