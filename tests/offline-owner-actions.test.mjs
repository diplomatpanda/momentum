import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { weeklyRefs, updateWeeklyRefs, offlineAutoStart } = await createJiti(
  import.meta.url,
).import("../lib/offline-owner-actions.ts");

test("offline week edits preserve review membership, identity and relative ordering", () => {
  const refs = weeklyRefs({
    items: [
      { reviewItemId: "r" },
      { kind: "task", id: "t" },
      { questGroupId: "q" },
    ],
  });
  assert.deepEqual(
    refs.map((r) => r.kind),
    ["review", "task", "quest"],
  );
  assert.deepEqual(updateWeeklyRefs(refs, refs[2], "earlier"), [
    refs[0],
    refs[2],
    refs[1],
  ]);
  assert.deepEqual(updateWeeklyRefs(refs, refs[1], "toggle"), [
    refs[0],
    refs[2],
  ]);
});
test("queued Auto uses matching eligible crew, its runner and effective prompt", () => {
  const crew = (id, templateId, harness, grant = true) => ({
    kind: "crew",
    id,
    version: 3,
    payload: {
      templateId,
      name: id,
      defaultHarnessId: harness,
      canWriteDraft: grant,
      enabled: true,
    },
  });
  const records = [
    crew("a", "sage", "opencode"),
    crew("b", "patch", "opencode"),
    crew("c", "patch", "mock"),
    crew("d", "patch", "opencode", false),
    { kind: "quest", id: "q", payload: { title: "fix code", notes: "debug" } },
    {
      kind: "prompt",
      id: "quest-assignment:b",
      version: 2,
      payload: { body: "personal prompt" },
    },
  ];
  assert.deepEqual(offlineAutoStart(records, "q", "fix code"), {
    selection: "auto",
    agentId: "b",
    agentVersion: 3,
    executionMode: "live",
    harnessId: "opencode",
    goal: "fix code",
    includeQuestNotes: true,
    promptBody: "personal prompt",
    promptVersion: 2,
  });
  assert.equal(
    offlineAutoStart(
      records.filter((r) => r.kind !== "crew"),
      "q",
      "fix code",
    ),
    null,
  );
});
