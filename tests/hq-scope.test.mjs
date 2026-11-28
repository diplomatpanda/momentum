import assert from "node:assert/strict";
import { test } from "node:test";
import { scopePreview } from "../scripts/vault/hq-migrate.mjs";

test("selecting a Quest includes its Tasks, Project ancestry, area and source Note once", () => {
  const preview = {
    areas: [{ key: "area" }],
    projects: [
      { key: "parent", areaSourceKey: "area" },
      {
        key: "child",
        parentProjectSourceKey: "parent",
        contextPath: "project.md",
      },
    ],
    tasks: [{ key: "task", projectSourceKey: "child" }, { key: "unselected" }],
    questGroups: [{ key: "quest", memberTaskKeys: ["task"] }],
    notes: [{ key: "context", path: "project.md" }],
  };
  const selected = scopePreview(preview, ["quest", "task"]);
  assert.deepEqual(selected.projects, preview.projects);
  assert.deepEqual(selected.areas, preview.areas);
  assert.deepEqual(selected.notes, preview.notes);
  assert.deepEqual(selected.questGroups, preview.questGroups);
  assert.deepEqual(selected.tasks, [preview.tasks[0]]);
});

test("missing and ambiguous scoped source identities cannot select an arbitrary row", () => {
  assert.throws(
    () =>
      scopePreview({ tasks: [{ key: "duplicate" }, { key: "duplicate" }] }, [
        "duplicate",
      ]),
    /ambiguous/,
  );
  assert.throws(
    () =>
      scopePreview({ tasks: [{ key: "task", projectSourceKey: "missing" }] }, [
        "task",
      ]),
    /missing/,
  );
});

test("an occurrence selector can select one duplicate without conflating its identity group", () => {
  const preview = {
    tasks: [
      { key: "duplicate", line: 10, title: "same" },
      { key: "duplicate", line: 11, title: "same" },
    ],
  };
  const selected = scopePreview(preview, [{ key: "duplicate", line: 11 }]);
  assert.deepEqual(selected.tasks, [preview.tasks[1]]);
});
