import type { LibraryReference } from "./workspace-library";
import type { CompletionTrail } from "./completion-trail";

export const PROJECT_STATES = [
  "idea",
  "exploring",
  "active",
  "paused",
  "done",
  "archived",
] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];
export const QUEST_STATUSES = [
  "ready",
  "in_progress",
  "review",
  "done",
] as const;
export type TaskStatus = (typeof QUEST_STATUSES)[number];
export type QuestStatus = TaskStatus;

export type ProjectCheckpoint = {
  lastDecision: string;
  nextAction: string;
  savedAt: string;
};

export type ProjectArea = {
  id: string;
  name: string;
  description: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type ProjectBreadcrumb = { id: string; name: string };

export type Project = {
  id: string;
  name: string;
  description: string;
  state: ProjectState;
  archivedFromState: Exclude<ProjectState, "archived"> | null;
  checkpoint: ProjectCheckpoint | null;
  resumeQuestId: string | null;
  priority: 0 | 1 | 2 | 3 | 4;
  targetStartDate: string | null;
  targetEndDate: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  sourceTemplate: {
    id: string;
    kind: "project" | "quest";
    version: number;
  } | null;
  parentProjectId: string | null;
  parentProjectName: string | null;
  areaId: string | null;
  directAreaId: string | null;
  areaName: string | null;
  inheritedArea: boolean;
  breadcrumbs: ProjectBreadcrumb[];
};

export type Task = {
  id: string;
  projectId: string | null;
  /** Optional for compatibility with pre-archive API fixtures. */
  questGroupId?: string | null;
  /** Null for active tasks; set when a task is reversibly archived. */
  archivedAt?: string | null;
  sourceItemId: string | null;
  activeRunId?: string;
  title: string;
  notes: string;
  estimateMinutes: number | null;
  status: QuestStatus;
  blockedReason: string | null;
  priority: 0 | 1 | 2 | 3 | 4;
  targetStartDate: string | null;
  targetEndDate: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  sourceTemplate: {
    id: string;
    kind: "project" | "quest";
    version: number;
  } | null;
  prerequisites: QuestPrerequisite[];
  prerequisiteBlocked: boolean;
  parentQuestId: string | null;
  parentQuestTitle: string | null;
  milestoneId: string | null;
  milestoneTitle: string | null;
};

// Legacy storage and execution APIs still use the original name.
export type Quest = Task;

export type QuestGroup = {
  id: string;
  title: string;
  notes: string;
  projectId: string | null;
  projectName: string | null;
  archived: boolean;
  version: number;
  progress: { total: number; completed: number };
};

export type QuestPrerequisite = {
  id: string;
  questId: string;
  prerequisiteQuestId: string;
  prerequisiteTitle: string;
  prerequisiteStatus: QuestStatus;
  prerequisiteArchived?: boolean;
  version: number;
  createdAt: string;
};

export type Milestone = {
  id: string;
  projectId: string;
  title: string;
  position: number;
  completedAt: string | null;
  version: number;
};

export type ProjectEvent = {
  id: string;
  projectId: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type Workspace = {
  projects: Project[];
  quests: Quest[];
  areas?: ProjectArea[];
  /** Populated only when getWorkspace({ includeArchivedTasks: true }) is used. */
  archivedTasks?: Quest[];
};
export type ProjectView = {
  project: Project;
  milestones: Milestone[];
  quests: Quest[];
  events: ProjectEvent[];
  children: Project[];
  breadcrumbs: ProjectBreadcrumb[];
  area: ProjectArea | null;
  subtreeQuests: Quest[];
  subtreeGroups: QuestGroup[];
};
export type ProjectOverview = ProjectView & {
  milestoneProgress: { completed: number; total: number };
  nextQuest: Pick<Quest, "id" | "title" | "status"> | null;
  resumeQuest:
    (Pick<Quest, "id" | "title" | "status"> & { reason: string | null }) | null;
  eventsSinceCheckpoint: ProjectEvent[];
  activityCursor: { at: string; id: string } | null;
  linkedSources: LibraryReference[] | null;
  activeRun: {
    runId: string;
    questId: string;
    questTitle: string;
    status: "queued" | "running";
  } | null;
  pendingReview: {
    runId: string;
    questId: string;
    questTitle: string;
    status: "awaiting_approval" | "completed";
  } | null;
  completionTrails?: Record<string, CompletionTrailRead[]>;
};

export type CompletionTrailEvidenceStatus = {
  status: "available" | "unavailable";
  reason?: string;
};

export type CompletionTrailEvidence = {
  quests: Record<string, CompletionTrailEvidenceStatus>;
  runs: Record<string, CompletionTrailEvidenceStatus>;
  artifacts: Record<string, CompletionTrailEvidenceStatus>;
  provenance: Record<string, CompletionTrailEvidenceStatus>;
};

export type CompletionTrailRead = {
  eventId: string;
  projectId: string;
  milestoneId: string;
  createdAt: string;
  completedAt: string | null;
  trail: CompletionTrail | null;
  priorCompletion: boolean;
  evidence: CompletionTrailEvidence | null;
};
export type QuestView = {
  quest: Quest;
  projects: Project[];
  projectQuests: Quest[];
  projectMilestones: Milestone[];
};

/** Storage calls an individual task a quest and its parent a quest group. */
export function storedWorkspaceKindLabel(
  kind: "quest" | "quest_group" | "project" | "area",
) {
  return {
    quest: "Task",
    quest_group: "Quest",
    project: "Project",
    area: "Area",
  }[kind];
}

export function workspaceLabel(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 429 = 409,
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}
