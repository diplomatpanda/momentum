import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { simulatedArtifact } from "../worker/simulation.ts";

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
    priorArtifact: { runId: "00000000-0000-4000-8000-000000000001", checksum, body: priorBody },
  });
  assert.match(result.body, /## Previous draft/);
  assert.match(result.body, /Keep the original evidence/);
});
