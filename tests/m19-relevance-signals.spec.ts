import { expect, test } from "@playwright/test";
import {
  deriveRelevanceSignals,
  type RelevanceSnapshot,
} from "../lib/relevance-signals";
import { shouldHideRelevanceSuggestion } from "../lib/relevance-decisions";

const asOf = "2026-01-10T12:00:00.000Z";
const recentWindowMs = 7 * 24 * 60 * 60 * 1000;

function item(id: string, tags: string[] = [], updatedAt = asOf) {
  return { id, status: "active" as const, tags, updatedAt };
}

function base(overrides: Partial<RelevanceSnapshot> = {}): RelevanceSnapshot {
  return {
    currentDiscoverItemId: null,
    discoverDecisions: [],
    libraryItems: [],
    projects: [],
    projectLinks: [],
    questLinks: [],
    checkpoints: [],
    events: [],
    quests: [],
    prerequisites: [],
    ...overrides,
  };
}

function derive(snapshot: RelevanceSnapshot) {
  return deriveRelevanceSignals(snapshot, { asOf, recentWindowMs });
}

test.describe("M19-01 relevance signals", () => {
  test("uses exact persisted tags and ignores near text", () => {
    const signals = derive(
      base({
        candidateItemIds: ["candidate"],
        libraryItems: [
          item("candidate", ["garden"]),
          item("exact", ["garden"]),
          item("near", ["gardening"]),
        ],
      }),
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      kind: "shared_tag",
      qualifier: "tag:garden",
    });
    expect(signals[0].evidence).toHaveLength(2);
    expect(
      new Set(signals[0].evidence.map((ref) => `${ref.kind}:${ref.id}`)).size,
    ).toBe(2);
  });

  test("derives links and checkpoint field identity from canonical records", () => {
    const signals = derive(
      base({
        candidateItemIds: ["candidate"],
        libraryItems: [item("candidate")],
        projects: [{ id: "project", state: "active", updatedAt: asOf }],
        projectLinks: [{ itemId: "candidate", projectId: "project" }],
        checkpoints: [
          {
            projectId: "project",
            lastDecision: "A real decision",
            nextAction: "A real next action",
            savedAt: asOf,
          },
        ],
      }),
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      kind: "checkpoint",
      qualifier: "checkpoint.nextAction",
      evidence: [
        { kind: "library", id: "candidate" },
        { kind: "project", id: "project", field: "checkpoint.nextAction" },
      ],
    });
  });

  test("excludes current, kept, active-skip, archived, and stale records", () => {
    const snapshot = base({
      candidateItemIds: ["current", "kept", "skipped", "archived", "stale"],
      currentDiscoverItemId: "current",
      discoverDecisions: [
        { itemId: "kept", decision: "kept", skippedUntil: null },
        {
          itemId: "skipped",
          decision: "skipped",
          skippedUntil: "2026-01-11T00:00:00.000Z",
        },
      ],
      libraryItems: [
        item("current", ["same"]),
        item("kept", ["same"]),
        item("skipped", ["same"]),
        { ...item("archived", ["same"]), status: "archived" },
        item("stale", ["same"], "2025-01-01T00:00:00.000Z"),
        item("related", ["same"]),
      ],
      projects: [
        { id: "archived-project", state: "archived", updatedAt: asOf },
        {
          id: "stale-project",
          state: "active",
          updatedAt: "2025-01-01T00:00:00.000Z",
        },
      ],
      projectLinks: [
        { itemId: "archived", projectId: "archived-project" },
        { itemId: "stale", projectId: "stale-project" },
      ],
      checkpoints: [
        {
          projectId: "archived-project",
          lastDecision: "old",
          nextAction: "old",
          savedAt: asOf,
        },
        {
          projectId: "stale-project",
          lastDecision: "old",
          nextAction: "old",
          savedAt: asOf,
        },
      ],
    });
    expect(derive(snapshot)).toEqual([]);
  });

  test("keeps unresolved status and prerequisite facts, but omits done quests", () => {
    const signals = derive(
      base({
        candidateItemIds: ["candidate"],
        libraryItems: [item("candidate")],
        questLinks: [
          { itemId: "candidate", questId: "open" },
          { itemId: "candidate", questId: "done" },
        ],
        quests: [
          { id: "open", status: "review", projectId: null, updatedAt: asOf },
          { id: "done", status: "done", projectId: null, updatedAt: asOf },
          {
            id: "blocking",
            status: "ready",
            projectId: null,
            updatedAt: asOf,
          },
        ],
        prerequisites: [
          {
            questId: "open",
            prerequisiteQuestId: "blocking",
            removedAt: null,
          },
        ],
      }),
    );
    expect(signals.map((signal) => signal.kind)).toEqual([
      "unresolved_quest",
      "unsatisfied_prerequisite",
    ]);
  });

  test("requires the prerequisite target and its canonical current facts", () => {
    const common = {
      candidateItemIds: ["candidate"],
      libraryItems: [item("candidate")],
      questLinks: [{ itemId: "candidate", questId: "open" }],
      quests: [
        {
          id: "open",
          status: "review" as const,
          projectId: null,
          updatedAt: asOf,
        },
      ],
      prerequisites: [
        { questId: "open", prerequisiteQuestId: "missing", removedAt: null },
      ],
    };
    expect(derive(base(common)).map((signal) => signal.kind)).toEqual([
      "unresolved_quest",
    ]);

    const canonicalDone = base({
      ...common,
      quests: [
        ...common.quests,
        {
          id: "missing",
          status: "done" as const,
          projectId: null,
          updatedAt: asOf,
        },
      ],
    });
    expect(derive(canonicalDone).map((signal) => signal.kind)).toEqual([
      "unresolved_quest",
    ]);

    const canonicalStale = base({
      ...common,
      quests: [
        ...common.quests,
        {
          id: "missing",
          status: "ready" as const,
          projectId: null,
          updatedAt: "2025-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(derive(canonicalStale).map((signal) => signal.kind)).toEqual([
      "unresolved_quest",
    ]);
  });

  test("uses stable tie ordering, bounds to three, and does not mutate input", () => {
    const snapshot = base({
      candidateItemIds: ["candidate"],
      libraryItems: [item("candidate")],
      projects: [{ id: "project", state: "active", updatedAt: asOf }],
      projectLinks: [{ itemId: "candidate", projectId: "project" }],
      events: [
        {
          id: "event-c",
          projectId: "project",
          eventType: "quest_updated",
          createdAt: asOf,
        },
        {
          id: "event-a",
          projectId: "project",
          eventType: "quest_updated",
          createdAt: asOf,
        },
        {
          id: "event-b",
          projectId: "project",
          eventType: "quest_updated",
          createdAt: asOf,
        },
        {
          id: "event-z",
          projectId: "project",
          eventType: "quest_updated",
          createdAt: asOf,
        },
      ],
    });
    const before = structuredClone(snapshot);
    const signals = derive(snapshot);
    expect(signals).toHaveLength(3);
    expect(
      signals.map(
        (signal) => signal.evidence.find((ref) => ref.kind === "event")?.id,
      ),
    ).toEqual(["event-a", "event-b", "event-c"]);
    expect(snapshot).toEqual(before);
  });

  test("returns empty for missing time or missing evidence", () => {
    expect(
      deriveRelevanceSignals(
        base({
          candidateItemIds: ["candidate"],
          libraryItems: [item("candidate", ["x"])],
        }),
        { asOf: "not-a-date", recentWindowMs },
      ),
    ).toEqual([]);
    expect(
      derive(
        base({
          candidateItemIds: ["candidate"],
          libraryItems: [item("candidate", ["x"]), item("related", ["x"])],
          discoverDecisions: [
            { itemId: "related", decision: "kept", skippedUntil: null },
          ],
        }),
      ),
    ).toEqual([]);
  });
});

test("M19-02 source-version changes make a prior decision eligible again", () => {
  expect(
    shouldHideRelevanceSuggestion({
      decision: "dismissed",
      cooldownUntil: "2099-01-01T00:00:00.000Z",
      storedFingerprint: "source-v1",
      currentFingerprint: "source-v2",
      asOf: "2026-01-01T00:00:00.000Z",
    }),
  ).toBe(false);
  expect(
    shouldHideRelevanceSuggestion({
      decision: "dismissed",
      cooldownUntil: "2099-01-01T00:00:00.000Z",
      storedFingerprint: "source-v1",
      currentFingerprint: "source-v1",
      asOf: "2026-01-01T00:00:00.000Z",
    }),
  ).toBe(true);
});

test("M19-02 hides alternate reasons for the same source, but not another source", () => {
  const base = {
    decision: "dismissed",
    cooldownUntil: "2099-01-01T00:00:00.000Z",
    storedFingerprint: "event-a",
    currentFingerprint: "event-b",
    storedItemId: "source-a",
    currentItemId: "source-a",
    storedItemVersion: 3,
    currentItemVersion: 3,
    asOf: "2026-01-01T00:00:00.000Z",
  } as const;
  expect(shouldHideRelevanceSuggestion(base)).toBe(true);
  expect(
    shouldHideRelevanceSuggestion({ ...base, currentItemId: "source-b" }),
  ).toBe(false);
  expect(
    shouldHideRelevanceSuggestion({ ...base, currentItemVersion: 4 }),
  ).toBe(false);
});

test("M19-02 stale canonical evidence does not quiet a changed alternate reason", () => {
  expect(
    shouldHideRelevanceSuggestion({
      decision: "dismissed",
      cooldownUntil: "2099-01-01T00:00:00.000Z",
      storedFingerprint: "project-v1",
      currentFingerprint: "project-v2",
      storedItemId: "source-a",
      currentItemId: "source-a",
      storedItemVersion: 3,
      currentItemVersion: 3,
      canonicalSignalCurrent: false,
      asOf: "2026-01-01T00:00:00.000Z",
    }),
  ).toBe(false);
});
