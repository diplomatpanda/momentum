import test from "node:test";
import assert from "node:assert/strict";
import {
  HQ_MIGRATION_FORMAT,
  approveHqMigrationPlan,
  applyHqMigrationDecisions,
  buildHqMigrationPlan,
  validateHqPlan,
} from "../scripts/vault/hq-apply.mjs";

const sha = "a".repeat(64);
const preview = {
  format: "momentum-hq-migration-preview-v1",
  source: { fingerprint: "b".repeat(64) },
  sourceFiles: [
    { path: "02 - Project List/store.md", sha256: sha },
    { path: "12 - Efforts/Projects/Alpha.md", sha256: sha },
    { path: "01 - Master Task List/store.md", sha256: sha },
    { path: "notes/alpha.md", sha256: sha },
  ],
  areas: [
    { key: "area:music", path: "02 - Project List/store.md", title: "Music" },
  ],
  projects: [
    {
      key: "project:alpha",
      path: "12 - Efforts/Projects/Alpha.md",
      title: "Alpha",
      parentSourceKey: "project:parent",
      areaSourceKey: "area:music",
      contextPath: "notes/alpha.md",
    },
  ],
  tasks: [
    {
      key: "task:one",
      path: "01 - Master Task List/store.md",
      title: "Do one",
      checked: false,
      projectSourceKey: "project:alpha",
    },
  ],
  notes: [
    {
      key: "note:alpha",
      path: "notes/alpha.md",
      title: "Alpha context",
      subtypes: ["resource"],
      fields: {
        tags: ["writing"],
        topics: ["planning"],
        type: "tool",
        created: "2026-01-02",
      },
      links: [],
    },
  ],
  reviews: [],
};

test("HQ preview becomes stable, source-bound writer plan", () => {
  const plan = buildHqMigrationPlan(preview, {
    batchId: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(plan.format, HQ_MIGRATION_FORMAT);
  assert.equal(plan.entries.length, 4);
  assert.equal(plan.entries[2].mapping.projectSourceKey, "project:alpha");
  assert.equal(
    plan.entries.find((entry) => entry.entryKind === "project").mapping
      .sourceNoteKey,
    "note:alpha",
  );
  assert.equal(
    plan.entries.find((entry) => entry.entryKind === "project").mapping
      .parentSourceKey,
    "project:parent",
  );
  assert.equal(
    plan.entries.find((entry) => entry.entryKind === "project").mapping
      .areaSourceKey,
    "area:music",
  );
  assert.ok(
    plan.entries
      .find((entry) => entry.entryKind === "note")
      .mapping.tags.includes("subtype:tool"),
  );
  assert.equal(
    plan.entries.find((entry) => entry.entryKind === "note").mapping.createdAt,
    "2026-01-02",
  );
  const approved = approveHqMigrationPlan(plan);
  assert.equal(approved.writerAuthorized, true);
  assert.doesNotThrow(() => validateHqPlan(approved));
});

test("HQ plan rejects mutation after approval", () => {
  const plan = buildHqMigrationPlan(preview, {
    batchId: "22222222-2222-4222-8222-222222222222",
  });
  const approved = approveHqMigrationPlan(plan);
  approved.entries[0].mapping.name = "Changed";
  assert.throws(() => validateHqPlan(approved), /plan-checksum-mismatch/);
});

test("HQ plan rejects duplicate source keys and unsafe paths", () => {
  const plan = buildHqMigrationPlan(preview, {
    batchId: "33333333-3333-4333-8333-333333333333",
  });
  plan.entries.push({ ...plan.entries[0] });
  assert.throws(
    () => validateHqPlan(approveHqMigrationPlan(plan)),
    /duplicate-source-key/,
  );
  const unsafe = buildHqMigrationPlan(preview, {
    batchId: "44444444-4444-4444-8444-444444444444",
  });
  unsafe.entries[0].sourcePath = "../escape.md";
  assert.throws(
    () => validateHqPlan(approveHqMigrationPlan(unsafe)),
    /invalid-source-path/,
  );
});

test("owner decisions can resolve a held promotion without weakening the checksum", () => {
  const plan = buildHqMigrationPlan(
    {
      ...preview,
      tasks: [{ ...preview.tasks[0], promotion: "review-promotion" }],
    },
    { batchId: "55555555-5555-4555-8555-555555555555" },
  );
  const selected = applyHqMigrationDecisions(plan, {
    "task:one": { decision: "create", mapping: { promotion: "quest" } },
  });
  const approved = approveHqMigrationPlan(selected);
  assert.equal(
    approved.entries.find((entry) => entry.sourceKey === "task:one").decision,
    "create",
  );
  assert.equal(
    approved.entries.find((entry) => entry.sourceKey === "task:one").entryKind,
    "quest-group",
  );
  const asProject = applyHqMigrationDecisions(plan, {
    "task:one": { decision: "create", promoteTo: "project" },
  });
  assert.equal(
    asProject.entries.find((entry) => entry.sourceKey === "task:one").entryKind,
    "project",
  );
  assert.throws(
    () => applyHqMigrationDecisions(plan, { "task:typo": "create" }),
    /unknown-owner-decision-source/,
  );
  assert.throws(
    () =>
      applyHqMigrationDecisions(plan, {
        "task:one": { decision: "create", sourcePath: "different.md" },
      }),
    /invalid-owner-decision-field/,
  );
  assert.doesNotThrow(() => validateHqPlan(approved));
});

test("duplicate task identities receive occurrence keys while preserving their identity group", () => {
  const plan = buildHqMigrationPlan(
    {
      ...preview,
      tasks: [
        {
          ...preview.tasks[0],
          key: "task:duplicate",
          line: 10,
          duplicateIdentity: true,
        },
        {
          ...preview.tasks[0],
          key: "task:duplicate",
          line: 11,
          duplicateIdentity: true,
        },
      ],
    },
    { batchId: "66666666-6666-4666-8666-666666666666" },
  );
  const tasks = plan.entries.filter((entry) => entry.entryKind === "quest");
  assert.equal(tasks.length, 2);
  assert.notEqual(tasks[0].sourceKey, tasks[1].sourceKey);
  assert.equal(tasks[0].mapping.identityKey, "task:duplicate");
  assert.equal(tasks[1].mapping.identityKey, "task:duplicate");
  assert.match(
    tasks[0].sourceKey,
    new RegExp(`:occurrence:${sha}:line:1[01]$`),
  );
  assert.match(
    tasks[1].sourceKey,
    new RegExp(`:occurrence:${sha}:line:1[01]$`),
  );
  assert.equal(tasks[0].decision, "unresolved");
  assert.equal(tasks[1].decision, "unresolved");
  assert.equal(tasks[0].mapping.duplicateHold, true);
  assert.equal(tasks[1].mapping.duplicateHold, true);
  assert.doesNotThrow(() => validateHqPlan(approveHqMigrationPlan(plan)));
});

test("full task review holds both duplicate occurrences and promotion candidates", () => {
  const plan = buildHqMigrationPlan(
    {
      ...preview,
      tasks: [
        {
          ...preview.tasks[0],
          key: "task:duplicate",
          line: 10,
          duplicateIdentity: true,
        },
        {
          ...preview.tasks[0],
          key: "task:duplicate",
          line: 11,
          duplicateIdentity: true,
        },
        {
          ...preview.tasks[0],
          key: "task:promotion-one",
          line: 12,
          promotion: "review-promotion",
        },
        {
          ...preview.tasks[0],
          key: "task:promotion-two",
          line: 13,
          promotion: "review-promotion",
        },
      ],
    },
    { batchId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
  );
  const taskEntries = plan.entries.filter(
    (entry) => entry.entryKind === "quest",
  );
  assert.equal(taskEntries.length, 4);
  assert.equal(
    taskEntries.filter((entry) => entry.decision === "unresolved").length,
    4,
  );
  assert.equal(
    taskEntries.filter((entry) => entry.mapping.duplicateHold).length,
    2,
  );
  assert.equal(
    taskEntries.filter(
      (entry) => entry.mapping.promotion === "review-promotion",
    ).length,
    2,
  );
  assert.doesNotThrow(() => validateHqPlan(approveHqMigrationPlan(plan)));
});

test("approved Quest grouping links member Tasks without duplicating them", () => {
  const groupedPreview = {
    ...preview,
    questGroups: [
      {
        key: "quest-group:one",
        sourcePath: "01 - Master Task List/store.md",
        prefix: "prefix",
        memberTaskKeys: ["task:one"],
        status: "needs-review",
      },
    ],
  };
  const plan = buildHqMigrationPlan(groupedPreview, {
    batchId: "77777777-7777-4777-8777-777777777777",
  });
  const selected = applyHqMigrationDecisions(plan, {
    "quest-group:one": {
      decision: "create",
      mapping: { title: "Prefix Quest" },
    },
  });
  const task = selected.entries.find((entry) => entry.sourceKey === "task:one");
  assert.equal(task.mapping.groupSourceKey, "quest-group:one");
  assert.doesNotThrow(() => validateHqPlan(approveHqMigrationPlan(selected)));
});

test("sensitive Notes remain held until an explicit owner decision", () => {
  const sensitivePreview = {
    ...preview,
    sourceFiles: [
      ...preview.sourceFiles,
      { path: "notes/credentials.md", sha256: sha },
    ],
    notes: [
      ...preview.notes,
      {
        key: "note:credentials",
        path: "notes/credentials.md",
        title: "Credentials",
        sensitiveReview: true,
        reconciliation: {
          status: "reuse",
          destinationId: "11111111-1111-4111-8111-111111111111",
        },
        subtypes: ["note"],
        fields: {},
        links: [],
      },
    ],
  };
  const plan = buildHqMigrationPlan(sensitivePreview, {
    batchId: "99999999-9999-4999-8999-999999999999",
  });
  const entry = plan.entries.find(
    (item) => item.sourceKey === "note:credentials",
  );
  assert.equal(entry.decision, "unresolved");
  assert.equal(entry.mapping.sensitiveHold, true);
  const selected = applyHqMigrationDecisions(plan, {
    "note:credentials": { decision: "reuse" },
  });
  assert.equal(
    selected.entries.find((item) => item.sourceKey === "note:credentials")
      .destinationId,
    "11111111-1111-4111-8111-111111111111",
  );
  assert.doesNotThrow(() => validateHqPlan(approveHqMigrationPlan(selected)));
});

test("fresh Note dispositions override the legacy index fallback", () => {
  const indexPath = "11 - Dashboards/11 - Dashboards.md";
  const legacyPath = "01 - Master Task List/01 - Master Task List.md";
  const migrationPreview = {
    ...preview,
    sourceFiles: [
      ...preview.sourceFiles,
      { path: indexPath, sha256: sha },
      { path: legacyPath, sha256: sha },
    ],
    notes: [
      ...preview.notes,
      {
        key: "note:fresh-index",
        path: indexPath,
        title: "Fresh index",
        disposition: "candidate",
        fields: {},
        subtypes: ["note"],
      },
      {
        key: "note:legacy-index",
        path: legacyPath,
        title: "Legacy index",
        fields: {},
        subtypes: ["note"],
      },
    ],
  };
  const plan = buildHqMigrationPlan(migrationPreview, {
    batchId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  });
  assert.ok(plan.entries.some((entry) => entry.sourcePath === indexPath));
  assert.equal(
    plan.entries.some((entry) => entry.sourcePath === legacyPath),
    false,
  );
});
