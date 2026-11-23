/**
 * Pure M19-01 signal derivation. Callers must provide one repeatable
 * canonical snapshot and an explicit asOf/recent window; this module never
 * reads the clock, performs storage writes, or compares free-form text.
 */

export const ALLOWED_PROJECT_EVENT_TYPES = [
  "checkpoint_saved",
  "library_linked",
  "library_unlinked",
  "milestone_created",
  "milestone_updated",
  "project_restored",
  "project_resumed",
  "project_state_changed",
  "quest_created",
  "quest_moved_in",
  "quest_moved_out",
  "quest_prerequisite_added",
  "quest_prerequisite_removed",
  "quest_updated",
] as const;

type ProjectEventType = (typeof ALLOWED_PROJECT_EVENT_TYPES)[number];
type LibraryStatus = "active" | "archived";
type ProjectState =
  "idea" | "exploring" | "active" | "paused" | "done" | "archived";
type QuestStatus = "ready" | "in_progress" | "review" | "done";

export type RelevanceLibraryItem = {
  id: string;
  status: LibraryStatus;
  tags: string[];
  updatedAt: string;
};

export type RelevanceProject = {
  id: string;
  state: ProjectState;
  updatedAt: string;
};

export type RelevanceProjectLink = { itemId: string; projectId: string };
export type RelevanceQuestLink = { itemId: string; questId: string };

export type RelevanceCheckpoint = {
  projectId: string;
  lastDecision: string;
  nextAction: string;
  savedAt: string;
};

export type RelevanceProjectEvent = {
  id: string;
  projectId: string;
  eventType: string;
  createdAt: string;
};

export type RelevanceQuest = {
  id: string;
  status: QuestStatus;
  projectId: string | null;
  updatedAt: string;
};

export type RelevancePrerequisite = {
  questId: string;
  prerequisiteQuestId: string;
  removedAt: string | null;
};

export type RelevanceDiscoverDecision = {
  itemId: string;
  decision: "kept" | "skipped";
  skippedUntil: string | null;
};

export type RelevanceSnapshot = {
  candidateItemIds?: string[];
  currentDiscoverItemId: string | null;
  discoverDecisions: RelevanceDiscoverDecision[];
  libraryItems: RelevanceLibraryItem[];
  projects: RelevanceProject[];
  projectLinks: RelevanceProjectLink[];
  questLinks: RelevanceQuestLink[];
  checkpoints: RelevanceCheckpoint[];
  events: RelevanceProjectEvent[];
  quests: RelevanceQuest[];
  prerequisites: RelevancePrerequisite[];
};

export type RelevanceEvidence = {
  kind: "library" | "project" | "quest" | "event";
  id: string;
  field?: "checkpoint.lastDecision" | "checkpoint.nextAction";
};

export type RelevanceSignalKind =
  | "shared_tag"
  | "shared_link"
  | "checkpoint"
  | "recent_event"
  | "unresolved_quest"
  | "unsatisfied_prerequisite";

export type RelevanceSignal = {
  id: string;
  kind: RelevanceSignalKind;
  qualifier: string;
  explanation: string;
  evidence: [RelevanceEvidence, RelevanceEvidence];
};

export type RelevanceOptions = {
  asOf: string;
  recentWindowMs: number;
  limit?: number;
};

const ACTIVE_PROJECT_STATES = new Set<ProjectState>([
  "idea",
  "exploring",
  "active",
]);
const UNRESOLVED_QUEST_STATUSES = new Set<QuestStatus>([
  "ready",
  "in_progress",
  "review",
]);

function timestamp(value: string) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function inRecentWindow(value: string, asOf: number, windowMs: number) {
  const parsed = timestamp(value);
  return parsed !== null && parsed <= asOf && parsed >= asOf - windowMs;
}

function evidenceKey(value: RelevanceEvidence) {
  return `${value.kind}:${value.id}`;
}

function makeSignal(
  kind: RelevanceSignalKind,
  qualifier: string,
  explanation: string,
  evidence: RelevanceEvidence[],
): RelevanceSignal | null {
  if (evidence.length !== 2) return null;
  const unique = new Set(evidence.map(evidenceKey));
  if (unique.size !== 2) return null;
  const ordered = [...evidence].sort((left, right) =>
    evidenceKey(left).localeCompare(evidenceKey(right)),
  ) as [RelevanceEvidence, RelevanceEvidence];
  const id = ["signal", kind, qualifier, ...ordered.map(evidenceKey)].join("|");
  return { id, kind, qualifier, explanation, evidence: ordered };
}

function projectIsCurrent(
  project: RelevanceProject | undefined,
  asOf: number,
  windowMs: number,
) {
  return Boolean(
    project &&
    ACTIVE_PROJECT_STATES.has(project.state) &&
    inRecentWindow(project.updatedAt, asOf, windowMs),
  );
}

function sortSignals(left: RelevanceSignal, right: RelevanceSignal) {
  return left.id.localeCompare(right.id);
}

/** Derive factual signals from one canonical snapshot, bounded by `limit`. */
export function deriveRelevanceSignals(
  snapshot: RelevanceSnapshot,
  options: RelevanceOptions,
): RelevanceSignal[] {
  const asOf = timestamp(options.asOf);
  if (asOf === null || options.recentWindowMs < 0) return [];
  const excluded = new Set<string>([
    ...(snapshot.currentDiscoverItemId ? [snapshot.currentDiscoverItemId] : []),
    ...snapshot.discoverDecisions
      .filter(
        (decision) =>
          decision.decision === "kept" ||
          (decision.decision === "skipped" &&
            decision.skippedUntil !== null &&
            (timestamp(decision.skippedUntil) ?? -Infinity) > asOf),
      )
      .map((decision) => decision.itemId),
  ]);
  const projects = new Map(
    snapshot.projects.map((project) => [project.id, project]),
  );
  const quests = new Map(snapshot.quests.map((quest) => [quest.id, quest]));
  const eligibleItems = snapshot.libraryItems.filter(
    (item) =>
      item.status === "active" &&
      !excluded.has(item.id) &&
      inRecentWindow(item.updatedAt, asOf, options.recentWindowMs),
  );
  const candidateIds = new Set(
    snapshot.candidateItemIds ?? snapshot.libraryItems.map((item) => item.id),
  );
  const candidates = eligibleItems.filter((item) => candidateIds.has(item.id));
  const signals: RelevanceSignal[] = [];
  const directProjects = new Map<string, string[]>();
  for (const link of snapshot.projectLinks) {
    const list = directProjects.get(link.itemId) ?? [];
    list.push(link.projectId);
    directProjects.set(link.itemId, list);
  }
  const questProjects = new Map<string, string[]>();
  for (const link of snapshot.questLinks) {
    const quest = quests.get(link.questId);
    if (quest) {
      const list = questProjects.get(link.itemId) ?? [];
      if (quest.projectId) list.push(quest.projectId);
      questProjects.set(link.itemId, list);
    }
  }
  for (const candidate of candidates) {
    const candidateTags = new Set(candidate.tags.filter(Boolean));
    for (const related of eligibleItems) {
      if (related.id === candidate.id) continue;
      const sharedTag = related.tags.find((tag) => candidateTags.has(tag));
      if (sharedTag) {
        const signal = makeSignal(
          "shared_tag",
          `tag:${sharedTag}`,
          "Shares an exact tag with another active Library item.",
          [
            { kind: "library", id: candidate.id },
            { kind: "library", id: related.id },
          ],
        );
        if (signal) signals.push(signal);
      }
      const candidateProjectIds = directProjects.get(candidate.id) ?? [];
      const relatedProjectIds = new Set(directProjects.get(related.id) ?? []);
      const sharedProjectId = candidateProjectIds.find(
        (projectId) =>
          relatedProjectIds.has(projectId) &&
          projectIsCurrent(
            projects.get(projectId),
            asOf,
            options.recentWindowMs,
          ),
      );
      if (sharedProjectId) {
        const signal = makeSignal(
          "shared_link",
          `project:${sharedProjectId}`,
          "Shares an active project link with another Library item.",
          [
            { kind: "library", id: candidate.id },
            { kind: "library", id: related.id },
          ],
        );
        if (signal) signals.push(signal);
      }
    }
    const projectIds = new Set([
      ...(directProjects.get(candidate.id) ?? []),
      ...(questProjects.get(candidate.id) ?? []),
    ]);
    for (const projectId of projectIds) {
      if (
        !projectIsCurrent(projects.get(projectId), asOf, options.recentWindowMs)
      )
        continue;
      const checkpoint = snapshot.checkpoints.find(
        (item) => item.projectId === projectId,
      );
      if (checkpoint) {
        const field = checkpoint.nextAction.trim()
          ? ("checkpoint.nextAction" as const)
          : checkpoint.lastDecision.trim()
            ? ("checkpoint.lastDecision" as const)
            : null;
        if (
          field &&
          inRecentWindow(checkpoint.savedAt, asOf, options.recentWindowMs)
        ) {
          const signal = makeSignal(
            "checkpoint",
            field,
            "Matches a current project checkpoint.",
            [
              { kind: "library", id: candidate.id },
              { kind: "project", id: projectId, field },
            ],
          );
          if (signal) signals.push(signal);
        }
      }
      for (const event of snapshot.events) {
        if (
          event.projectId !== projectId ||
          !ALLOWED_PROJECT_EVENT_TYPES.includes(
            event.eventType as ProjectEventType,
          ) ||
          !inRecentWindow(event.createdAt, asOf, options.recentWindowMs)
        )
          continue;
        const signal = makeSignal(
          "recent_event",
          `event:${event.eventType}`,
          "Matches a recent allowed project event.",
          [
            { kind: "library", id: candidate.id },
            { kind: "event", id: event.id },
          ],
        );
        if (signal) signals.push(signal);
      }
    }
    for (const link of snapshot.questLinks) {
      if (link.itemId !== candidate.id) continue;
      const quest = quests.get(link.questId);
      if (
        !quest ||
        !UNRESOLVED_QUEST_STATUSES.has(quest.status) ||
        !inRecentWindow(quest.updatedAt, asOf, options.recentWindowMs) ||
        (quest.projectId &&
          !projectIsCurrent(
            projects.get(quest.projectId),
            asOf,
            options.recentWindowMs,
          ))
      )
        continue;
      const unresolved = makeSignal(
        "unresolved_quest",
        `quest:${quest.id}`,
        "Links to an unresolved quest.",
        [
          { kind: "library", id: candidate.id },
          { kind: "quest", id: quest.id },
        ],
      );
      if (unresolved) signals.push(unresolved);
      for (const prerequisite of snapshot.prerequisites) {
        const prerequisiteQuest = quests.get(prerequisite.prerequisiteQuestId);
        if (
          prerequisite.questId !== quest.id ||
          !prerequisiteQuest ||
          prerequisite.removedAt !== null ||
          !UNRESOLVED_QUEST_STATUSES.has(prerequisiteQuest.status) ||
          !inRecentWindow(
            prerequisiteQuest.updatedAt,
            asOf,
            options.recentWindowMs,
          ) ||
          prerequisiteQuest.projectId !== quest.projectId ||
          (prerequisiteQuest.projectId &&
            !projectIsCurrent(
              projects.get(prerequisiteQuest.projectId),
              asOf,
              options.recentWindowMs,
            ))
        )
          continue;
        const signal = makeSignal(
          "unsatisfied_prerequisite",
          `quest:${quest.id}:prerequisite:${prerequisite.prerequisiteQuestId}`,
          "Links to a quest with an unsatisfied prerequisite.",
          [
            { kind: "library", id: candidate.id },
            { kind: "quest", id: prerequisite.prerequisiteQuestId },
          ],
        );
        if (signal) signals.push(signal);
      }
    }
  }
  const limit = Math.max(0, Math.floor(options.limit ?? 3));
  const unique = new Map(signals.map((signal) => [signal.id, signal]));
  return [...unique.values()].sort(sortSignals).slice(0, limit);
}
