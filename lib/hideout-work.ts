import type { TaskStatus } from "./workspace";

export type HideoutWorkProject = {
  id: string;
  name: string;
  state: string;
};

export type HideoutWorkAgentCard = {
  runId: string;
  taskId: string;
  taskTitle: string;
  agentId: string;
  agentName: string;
  status: "awaiting_approval" | "completed";
  reviewState: "pending";
  action: "approve" | "review";
  goal: string;
  approvalAction: string | null;
  approvalTarget: string | null;
  createdAt: string;
  updatedAt: string;
};

export type HideoutWorkTask = {
  kind: "task";
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  estimateMinutes: number | null;
  targetEndDate: string | null;
  blockedReason: string | null;
  version: number;
  updatedAt: string;
  project: HideoutWorkProject | null;
  prerequisiteBlocked: boolean;
  prerequisites: { id: string; title: string; status: TaskStatus }[];
  openRunId: string | null;
  hasOpenRun: boolean;
  group: { id: string; title: string } | null;
  weekPosition: number;
  agents: HideoutWorkAgentCard[];
};

export type HideoutWorkQuest = {
  kind: "quest";
  id: string;
  title: string;
  notes: string;
  version: number;
  project: HideoutWorkProject | null;
  progress: { completed: number; total: number };
  weekPosition: number;
  tasks: HideoutWorkTask[];
  agentCount: number;
};

export type HideoutWorkItem = HideoutWorkTask | HideoutWorkQuest;

export type HideoutWork = {
  weekStart: string;
  weekVersion: number;
  items: HideoutWorkItem[];
  agents: HideoutWorkAgentCard[];
};
