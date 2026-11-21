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

export type Project = {
  id: string;
  name: string;
  description: string;
  state: ProjectState;
  archivedFromState: Exclude<ProjectState, "archived"> | null;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type Quest = {
  id: string;
  projectId: string | null;
  sourceItemId: string | null;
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
};
export type QuestView = { quest: Quest; projects: Project[] };

export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}
