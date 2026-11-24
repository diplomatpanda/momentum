import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  canonicalQuestSourceProjection,
  coordinatorEditPayloadChecksum,
  coordinatorProposalChecksum,
  coordinatorSelectionFingerprint,
  coordinatorSourceChecksum,
  createCoordinatorFixture,
} from "../lib/coordinator-codec.ts";
import {
  CoordinatorPreflightError,
  preflightCoordinatorTx,
  rebuildCoordinatorSelection,
} from "../lib/db/coordinator-preflight.ts";
import { withDisposableDatabase } from "./disposable-database.mjs";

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

function inputFor(proposal = createCoordinatorFixture()) {
  const { selection, selectionFingerprint } = selectionFor(proposal);
  return {
    runId: fixtureIds.run,
    proposalVersion: 1,
    immutableArtifactChecksum: coordinatorProposalChecksum(proposal),
    proposal,
    selection,
    selectionFingerprint,
  };
}

function mockTransaction(overrides = {}) {
  const queries = [];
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
  const rows = {
    library: { ...library, ...(overrides.library ?? {}) },
    project: { ...project, ...(overrides.project ?? {}) },
    quest: { ...quest, ...(overrides.quest ?? {}) },
  };
  const extraQuests = overrides.extraQuests ?? [];
  const milestones = overrides.milestones ?? [];
  const tx = async (strings, ...values) => {
    const query = strings.join("?");
    queries.push(query);
    if (!/^\s*select\b/i.test(query))
      throw new Error(`preflight attempted a non-read query: ${query}`);
    const id = values[0];
    if (query.includes("FROM content_items"))
      return rows.library?.id === id ? [rows.library] : [];
    if (query.includes("FROM projects"))
      return rows.project?.id === id ? [rows.project] : [];
    if (query.includes("FROM quests q")) {
      const quest = [rows.quest, ...extraQuests].find((row) => row?.id === id);
      return quest ? [quest] : [];
    }
    if (query.includes("FROM project_milestones")) {
      const milestone = milestones.find((row) => row?.id === id);
      return milestone ? [milestone] : [];
    }
    throw new Error(`unhandled mock query: ${query}`);
  };
  return { tx, queries };
}

test("rebuilds a selection descriptor from the immutable proposal", () => {
  const proposal = createCoordinatorFixture();
  const input = inputFor(proposal);
  const rebuilt = rebuildCoordinatorSelection(
    proposal,
    input,
    input.immutableArtifactChecksum,
  );
  assert.equal(rebuilt.fingerprint, input.selectionFingerprint);
  assert.deepEqual(
    rebuilt.selection.items.map((item) => item.itemId),
    [
      "10000000-0000-4000-8000-000000000005",
      "10000000-0000-4000-8000-00000000000a",
      "10000000-0000-4000-8000-00000000000b",
      "10000000-0000-4000-8000-00000000000c",
      "10000000-0000-4000-8000-00000000000d",
    ],
  );
  assert.throws(
    () =>
      rebuildCoordinatorSelection(
        proposal,
        { ...input, selectionFingerprint: "f".repeat(64) },
        input.immutableArtifactChecksum,
      ),
    (error) =>
      error instanceof CoordinatorPreflightError &&
      error.reason === "invalid_selection",
  );
});

test("mock preflight is read-only and returns stable source and endpoint lock order", async () => {
  const { tx, queries } = mockTransaction();
  const result = await preflightCoordinatorTx(tx, inputFor());
  assert.equal(result.destination.id, "mock");
  assert.deepEqual(
    result.sources.map((source) => source.ref.kind),
    ["library", "project_checkpoint", "quest"],
  );
  assert.deepEqual(result.lockOrder.sources, [
    `library:${fixtureIds.library}`,
    `project_checkpoint:${fixtureIds.project}`,
    `quest:${fixtureIds.quest}`,
  ]);
  assert.deepEqual(result.lockOrder.projects, [fixtureIds.project]);
  assert.deepEqual(result.lockOrder.quests, [fixtureIds.quest]);
  assert.deepEqual(result.lockOrder.milestones, []);
  assert.ok(queries.every((query) => /^\s*select\b/i.test(query)));
});

test("locks existing target and prerequisite endpoints without synthetic IDs", async () => {
  const proposal = createCoordinatorFixture();
  const existingPrerequisiteId = "10000000-0000-4000-8000-0000000000ee";
  proposal.sourceRefs = proposal.sourceRefs.filter(
    (source) => source.kind !== "project_checkpoint",
  );
  proposal.prerequisiteEdits[0].payload = {
    ...proposal.prerequisiteEdits[0].payload,
    questId: fixtureIds.quest,
    prerequisiteQuestId: existingPrerequisiteId,
  };
  const result = await preflightCoordinatorTx(
    mockTransaction({
      extraQuests: [
        {
          id: existingPrerequisiteId,
          owner_key: "local",
          project_id: fixtureIds.project,
          project_owner_key: "local",
          project_state: "active",
          state: "active",
        },
      ],
    }).tx,
    inputFor(proposal),
  );
  assert.deepEqual(result.lockOrder.projects, [fixtureIds.project]);
  assert.deepEqual(result.lockOrder.quests, [
    fixtureIds.quest,
    existingPrerequisiteId,
  ]);
  assert.ok(
    !result.lockOrder.quests.includes("10000000-0000-4000-8000-00000000000c"),
  );
});

test("locks owning projects for external targets, references, and source-only quests", async () => {
  const proposal = createCoordinatorFixture();
  const externalTargetQuest = "10000000-0000-4000-8000-0000000000e1";
  const externalParentQuest = "10000000-0000-4000-8000-0000000000e2";
  const externalMilestone = "10000000-0000-4000-8000-0000000000e3";
  const targetProject = "10000000-0000-4000-8000-0000000000f1";
  const parentProject = "10000000-0000-4000-8000-0000000000f2";
  const milestoneProject = "10000000-0000-4000-8000-0000000000f3";
  const sourceOnlyQuest = "10000000-0000-4000-8000-0000000000e4";
  const sourceOnlyProject = "10000000-0000-4000-8000-0000000000f4";
  proposal.projectEdits[1].targetId = externalMilestone;
  proposal.projectEdits[1].expectedVersion = 1;
  proposal.questEdits[0].targetId = externalTargetQuest;
  proposal.questEdits[1].payload = {
    ...proposal.questEdits[1].payload,
    parentQuestId: externalParentQuest,
    milestoneId: externalMilestone,
  };
  const sourceOnlyProjection = canonicalQuestSourceProjection({
    kind: "quest",
    id: sourceOnlyQuest,
    version: 1,
    projectId: sourceOnlyProject,
    title: "Source only",
    notes: "Source only quest",
    estimateMinutes: null,
    status: "ready",
    blockedReason: null,
    parentQuestId: null,
    milestoneId: null,
  });
  proposal.sourceRefs.push({
    kind: "quest",
    id: sourceOnlyQuest,
    version: 1,
    checksum: coordinatorSourceChecksum("quest", sourceOnlyProjection),
  });
  const result = await preflightCoordinatorTx(
    mockTransaction({
      extraQuests: [
        {
          id: externalTargetQuest,
          owner_key: "local",
          version: 1,
          project_id: targetProject,
          project_owner_key: "local",
          project_state: "active",
          title: "Target",
          notes: "",
          estimate_minutes: null,
          status: "ready",
          blocked_reason: null,
          parent_quest_id: null,
          milestone_id: null,
        },
        {
          id: externalParentQuest,
          owner_key: "local",
          version: 1,
          project_id: parentProject,
          project_owner_key: "local",
          project_state: "active",
          title: "Parent",
          notes: "",
          estimate_minutes: null,
          status: "ready",
          blocked_reason: null,
          parent_quest_id: null,
          milestone_id: null,
        },
        {
          id: sourceOnlyQuest,
          owner_key: "local",
          version: 1,
          project_id: sourceOnlyProject,
          project_owner_key: "local",
          project_state: "active",
          title: "Source only",
          notes: "Source only quest",
          estimate_minutes: null,
          status: "ready",
          blocked_reason: null,
          parent_quest_id: null,
          milestone_id: null,
        },
      ],
      milestones: [
        {
          id: externalMilestone,
          owner_key: "local",
          project_id: milestoneProject,
          project_owner_key: "local",
          state: "active",
        },
      ],
    }).tx,
    inputFor(proposal),
  );
  for (const projectId of [
    targetProject,
    parentProject,
    milestoneProject,
    sourceOnlyProject,
  ])
    assert.ok(result.lockOrder.projects.includes(projectId), projectId);
});

for (const [label, edit] of [
  ["quest target", (proposal, id) => (proposal.questEdits[0].targetId = id)],
  [
    "milestone target",
    (proposal, id) => {
      proposal.projectEdits[1].targetId = id;
      proposal.projectEdits[1].expectedVersion = 1;
    },
  ],
  [
    "quest parent",
    (proposal, id) => (proposal.questEdits[1].payload.parentQuestId = id),
  ],
]) {
  test(`rejects a local ${label} whose owning project is foreign`, async () => {
    const proposal = createCoordinatorFixture();
    const foreignProject = "10000000-0000-4000-8000-0000000000f8";
    const endpointId = "10000000-0000-4000-8000-0000000000e8";
    edit(proposal, endpointId);
    const endpointRow =
      label === "milestone target"
        ? {
            id: endpointId,
            owner_key: "local",
            project_id: foreignProject,
            project_owner_key: "other",
            state: "active",
          }
        : {
            id: endpointId,
            owner_key: "local",
            version: 1,
            project_id: foreignProject,
            project_owner_key: "other",
            project_state: "active",
            title: "Foreign owner endpoint",
            notes: "",
            estimate_minutes: null,
            status: "ready",
            blocked_reason: null,
            parent_quest_id: null,
            milestone_id: null,
          };
    await assert.rejects(
      preflightCoordinatorTx(
        mockTransaction(
          label === "milestone target"
            ? { milestones: [endpointRow] }
            : { extraQuests: [endpointRow] },
        ).tx,
        inputFor(proposal),
      ),
      (error) =>
        error instanceof CoordinatorPreflightError &&
        error.reason === "foreign",
    );
  });
}

test("normalizes null checkpoint fields before the source guard and checksum", async () => {
  const proposal = createCoordinatorFixture();
  proposal.sourceRefs = proposal.sourceRefs.map((source) =>
    source.kind === "project_checkpoint"
      ? {
          ...source,
          checksum: coordinatorSourceChecksum(
            "project_checkpoint",
            "Decision: Keep the source linked.\nNext action: Not recorded.",
          ),
        }
      : source,
  );
  const result = await preflightCoordinatorTx(
    mockTransaction({ project: { next_action: null } }).tx,
    inputFor(proposal),
  );
  assert.equal(
    result.sources.find((source) => source.ref.kind === "project_checkpoint")
      ?.body,
    "Decision: Keep the source linked.\nNext action: Not recorded.",
  );
});

test("rejects a foreign source row before destination work", async () => {
  await assert.rejects(
    preflightCoordinatorTx(
      mockTransaction({ library: { owner_key: "other" } }).tx,
      inputFor(),
    ),
    (error) =>
      error instanceof CoordinatorPreflightError && error.reason === "foreign",
  );
});

for (const [label, overrides, reason] of [
  [
    "missing",
    { library: { id: "10000000-0000-4000-8000-0000000000fe" } },
    "missing",
  ],
  ["stale version", { library: { version: 9 } }, "stale_version"],
  [
    "stale checksum",
    { library: { body: "Changed source body." } },
    "stale_checksum",
  ],
]) {
  test(`rejects a ${label} source row before destination work`, async () => {
    await assert.rejects(
      preflightCoordinatorTx(mockTransaction(overrides).tx, inputFor()),
      (error) =>
        error instanceof CoordinatorPreflightError && error.reason === reason,
    );
  });
}

test("rejects an archived source before rebuilding external references", async () => {
  const { tx } = mockTransaction({
    library: {
      id: fixtureIds.library,
      owner_key: "local",
      version: 2,
      status: "archived",
      title: "Fixture source",
      body: "Source text for the fixture.",
    },
  });
  await assert.rejects(
    preflightCoordinatorTx(tx, inputFor()),
    (error) =>
      error instanceof CoordinatorPreflightError && error.reason === "archived",
  );
});

test("rejects an unresolved external endpoint", async () => {
  const externalId = "10000000-0000-4000-8000-0000000000ff";
  const proposal = createCoordinatorFixture();
  proposal.questEdits[1].payload.parentQuestId = externalId;
  const input = inputFor(proposal);
  await assert.rejects(
    preflightCoordinatorTx(mockTransaction().tx, input),
    (error) =>
      error instanceof CoordinatorPreflightError &&
      error.reason === "unresolved_reference",
  );
});

test(
  "disposable read-only transaction checks the immutable fixture without writes",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    await withDisposableDatabase("momentum_m17_preflight", async (database) => {
      const now = new Date();
      await database.sql`
        INSERT INTO content_items
          (id,request_id,kind,title,body,captured_at,created_at,updated_at,version)
        VALUES
          (${fixtureIds.library},${randomUUID()},'Note','Fixture source',
           'Source text for the fixture.',${now},${now},${now},2)
      `;
      await database.sql`
        INSERT INTO projects
          (id,request_id,name,state,created_at,updated_at,version,
           last_decision,next_action,checkpoint_at)
        VALUES
          (${fixtureIds.project},${randomUUID()},'Fixture project','active',
           ${now},${now},4,'Keep the source linked.','Review the plan.',${now})
      `;
      await database.sql`
        INSERT INTO project_milestones
          (id,request_id,project_id,title,position,version)
        VALUES
          (${fixtureIds.milestone},${randomUUID()},${fixtureIds.project},'Review',0,1)
      `;
      await database.sql`
        INSERT INTO quests
          (id,request_id,project_id,title,notes,estimate_minutes,status,
           milestone_id,created_at,updated_at,version)
        VALUES
          (${fixtureIds.quest},${randomUUID()},${fixtureIds.project},'Read the brief',
           'Keep the source linked.',30,'ready',${fixtureIds.milestone},
           ${now},${now},3)
      `;
      const before = await database.sql`
        SELECT
          (SELECT count(*) FROM content_items WHERE id=${fixtureIds.library}) AS library_count,
          (SELECT count(*) FROM projects WHERE id=${fixtureIds.project}) AS project_count,
          (SELECT count(*) FROM quests WHERE id=${fixtureIds.quest}) AS quest_count
      `;
      const result = await database.sql.begin(
        "isolation level repeatable read read only",
        (tx) => preflightCoordinatorTx(tx, inputFor()),
      );
      assert.equal(result.destination.id, "mock");
      const after = await database.sql`
        SELECT
          (SELECT count(*) FROM content_items WHERE id=${fixtureIds.library}) AS library_count,
          (SELECT count(*) FROM projects WHERE id=${fixtureIds.project}) AS project_count,
          (SELECT count(*) FROM quests WHERE id=${fixtureIds.quest}) AS quest_count
      `;
      assert.deepEqual(after, before);

      const sourceOnlyProject = "10000000-0000-4000-8000-0000000000f4";
      const sourceOnlyQuest = "10000000-0000-4000-8000-0000000000e4";
      const foreignProject = "10000000-0000-4000-8000-0000000000f8";
      const foreignQuest = "10000000-0000-4000-8000-0000000000e8";
      const foreignMilestone = "10000000-0000-4000-8000-0000000000e9";
      await database.sql`
        INSERT INTO projects
          (id,owner_key,request_id,name,state,created_at,updated_at,version)
        VALUES
          (${sourceOnlyProject},'local',${randomUUID()},'Source project','active',${now},${now},1),
          (${foreignProject},'other',${randomUUID()},'Foreign project','active',${now},${now},1)
      `;
      await database.sql`
        INSERT INTO quests
          (id,owner_key,request_id,project_id,title,notes,status,created_at,updated_at,version)
        VALUES
          (${sourceOnlyQuest},'local',${randomUUID()},${sourceOnlyProject},'Source only','Source only','ready',${now},${now},1),
          (${foreignQuest},'local',${randomUUID()},${foreignProject},'Foreign quest','Foreign','ready',${now},${now},1)
      `;
      await database.sql`
        INSERT INTO project_milestones
          (id,owner_key,request_id,project_id,title,position,version)
        VALUES
          (${foreignMilestone},'local',${randomUUID()},${foreignProject},'Foreign milestone',0,1)
      `;
      const sourceOnlyProjection = canonicalQuestSourceProjection({
        kind: "quest",
        id: sourceOnlyQuest,
        version: 1,
        projectId: sourceOnlyProject,
        title: "Source only",
        notes: "Source only",
        estimateMinutes: null,
        status: "ready",
        blockedReason: null,
        parentQuestId: null,
        milestoneId: null,
      });
      const sourceOnlyProposal = createCoordinatorFixture();
      sourceOnlyProposal.sourceRefs.push({
        kind: "quest",
        id: sourceOnlyQuest,
        version: 1,
        checksum: coordinatorSourceChecksum("quest", sourceOnlyProjection),
      });
      const sourceOnlyResult = await database.sql.begin(
        "isolation level repeatable read read only",
        (tx) => preflightCoordinatorTx(tx, inputFor(sourceOnlyProposal)),
      );
      assert.ok(
        sourceOnlyResult.lockOrder.projects.includes(sourceOnlyProject),
      );

      for (const [label, targetId, edit] of [
        [
          "quest target",
          foreignQuest,
          (proposal, id) => {
            proposal.questEdits[0].targetId = id;
            proposal.questEdits[0].expectedVersion = 1;
          },
        ],
        [
          "milestone target",
          foreignMilestone,
          (proposal, id) => {
            proposal.projectEdits[1].targetId = id;
            proposal.projectEdits[1].expectedVersion = 1;
          },
        ],
      ]) {
        const proposal = createCoordinatorFixture();
        edit(proposal, targetId);
        await assert.rejects(
          database.sql.begin(
            "isolation level repeatable read read only",
            (tx) => preflightCoordinatorTx(tx, inputFor(proposal)),
          ),
          (error) =>
            error instanceof CoordinatorPreflightError &&
            error.reason === "foreign",
          label,
        );
      }
    });
  },
);
