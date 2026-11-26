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
export type QuestStatus = (typeof QUEST_STATUSES)[number];

export type ProjectCheckpoint = {
  lastDecision: string;
  nextAction: string;
  savedAt: string;
};

export type Project = {
  id: string;
  name: string;
  description: string;
  state: ProjectState;
  archivedFromState: Exclude<ProjectState, "archived"> | null;
  checkpoint: ProjectCheckpoint | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type Quest = {
  id: string;
  projectId: string | null;
  sourceItemId: string | null;
  activeRunId?: string;
  title: string;
  notes: string;
  estimateMinutes: number | null;
  status: QuestStatus;
  blockedReason: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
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

export type Workspace = { projects: Project[]; quests: Quest[] };
export type ProjectView = {
  project: Project;
  milestones: Milestone[];
  quests: Quest[];
  events: ProjectEvent[];
  /** ID selected by the same snapshot that produced this view. */
  nextQuestId: string | null;
};
export type QuestView = { quest: Quest; projects: Project[] };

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
