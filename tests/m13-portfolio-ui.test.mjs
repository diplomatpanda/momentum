import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPortfolioBatchResult,
  buildPortfolioOperations,
  MAX_PORTFOLIO_BATCH_OPERATIONS,
} from "../lib/portfolio-ui.ts";

const project = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Project",
  description: "",
  state: "active",
  archivedFromState: null,
  checkpoint: null,
  priority: 2,
  targetStartDate: null,
  targetEndDate: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 3,
  sourceTemplate: null,
  quests: [],
};
const quest = {
  id: "22222222-2222-4222-8222-222222222222",
  projectId: project.id,
  sourceItemId: null,
  activeRun: null,
  blocked: false,
  title: "Quest",
  notes: "",
  estimateMinutes: null,
  status: "ready",
  blockedReason: null,
  priority: 1,
  targetStartDate: null,
  targetEndDate: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 4,
  sourceTemplate: null,
  prerequisites: [],
  prerequisiteBlocked: false,
  parentQuestId: null,
  parentQuestTitle: null,
  milestoneId: null,
  milestoneTitle: null,
};
const view = {
  projects: [{ ...project, quests: [quest] }],
  standaloneQuests: [],
  order: "priority",
};

test("portfolio UI bounds and normalizes deterministic batch operations", () => {
  const drafts = {
    [`project:${project.id}`]: {
      priority: 4,
      targetWindow: { start: "2026-02-01", end: null },
    },
    [`quest:${quest.id}`]: { status: "review" },
  };
  const operations = buildPortfolioOperations(
    view,
    drafts,
    new Set(Object.keys(drafts)),
  );
  assert.deepEqual(
    operations.map(({ kind, id, version }) => ({ kind, id, version })),
    [
      { kind: "project", id: project.id, version: 3 },
      { kind: "quest", id: quest.id, version: 4 },
    ],
  );
  assert.equal(operations[0].patch.targetWindow.start, "2026-02-01");
  assert.equal(operations[1].patch.status, "review");
  const manyQuests = Array.from(
    { length: MAX_PORTFOLIO_BATCH_OPERATIONS + 2 },
    (_, index) => ({
      ...quest,
      id: `quest-${index}`,
      version: index + 1,
    }),
  );
  const many = Object.fromEntries(
    manyQuests.map((row) => [`quest:${row.id}`, { priority: 1 }]),
  );
  const manyView = { ...view, projects: [], standaloneQuests: manyQuests };
  assert.equal(
    buildPortfolioOperations(manyView, many, new Set(Object.keys(many))).length,
    MAX_PORTFOLIO_BATCH_OPERATIONS,
    "selection is bounded before the request is sent",
  );
});

test("partial results apply successes while preserving conflict drafts", () => {
  const drafts = {
    [`project:${project.id}`]: { priority: 4 },
    [`quest:${quest.id}`]: { status: "review" },
  };
  const result = {
    requestId: "33333333-3333-4333-8333-333333333333",
    replayed: false,
    outcome: "partial",
    applied: [{ kind: "project", id: project.id, version: 4 }],
    conflicts: [
      {
        kind: "quest",
        id: quest.id,
        reason: "stale",
        expectedVersion: 4,
        currentVersion: 5,
        current: { ...quest, version: 5, status: "in_progress" },
      },
    ],
  };
  const next = applyPortfolioBatchResult(
    view,
    drafts,
    new Set(Object.keys(drafts)),
    result,
  );
  assert.equal(next.view.projects[0].priority, 4);
  assert.equal(next.view.projects[0].version, 4);
  assert.equal(next.view.projects[0].quests[0].status, "in_progress");
  assert.equal(next.drafts[`quest:${quest.id}`].status, "review");
  assert.deepEqual([...next.selected], [`quest:${quest.id}`]);
  assert.equal(next.drafts[`project:${project.id}`], undefined);
});
