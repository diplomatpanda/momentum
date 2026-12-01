import assert from "node:assert/strict";
import test from "node:test";
import { parseScope } from "../worker-dist/worker/scope.js";

const base = {
  goal: "Prepare a short draft",
  questTitle: "Task",
  questNotes: null,
  items: [],
  capabilityIds: ["write_draft"],
};
const selection = { quest: true, project: false };
const quest = { id: "quest-id", version: 2, title: "Quest", notes: "Notes" };
const skill = {
  id: "skill-id",
  name: "Draft outline",
  version: 3,
  kind: "skill",
  body: "Outline the result before composing it.",
};

test("existing run scopes and selected Crew snapshots parse", () => {
  assert.equal(parseScope(base).assignmentContext, undefined);
  const assignmentContext = { version: 1, selection, quest };
  const crewAssets = [skill];
  const scope = parseScope({ ...base, assignmentContext, crewAssets });
  assert.deepEqual(scope.assignmentContext, assignmentContext);
  assert.deepEqual(scope.crewAssets, crewAssets);
});

test("the worker rejects hidden parent content and malformed or duplicate asset snapshots", () => {
  assert.equal(
    parseScope({
      ...base,
      assignmentContext: {
        version: 1,
        selection: { quest: false, project: false },
        quest,
      },
    }),
    null,
  );
  for (const crewAssets of [
    [skill, skill],
    [{ ...skill, version: -1 }],
    [{ ...skill, runtimeKey: "search_selected_library" }],
    [{ ...skill, kind: "tool" }],
  ]) {
    assert.equal(parseScope({ ...base, crewAssets }), null);
  }
  assert.equal(
    parseScope({ ...base, kind: "library_enrichment", crewAssets: [skill] }),
    null,
  );
});
