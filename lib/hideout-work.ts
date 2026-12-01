import type { TaskStatus } from "./workspace";
import type { RunStatus } from "./runs";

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
  status: RunStatus;
  reviewState: "pending" | null;
  action: "approve" | "review" | "monitor" | "recover";
  goal: string;
  approvalAction: string | null;
  approvalTarget: string | null;
  error: string | null;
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

export type HideoutWorkReview = {
  kind: "review";
  id: string;
  title: string;
  status: "pending" | "completed" | "deferred" | "skipped";
  outcome: string | null;
  dueOn: string | null;
  history: { outcome: string; reason: string | null; occurredAt: string }[];
  reviewEnrollmentId: string | null;
  weekStart: string;
  weekPosition: number;
};

export type HideoutWorkItem =
  HideoutWorkTask | HideoutWorkQuest | HideoutWorkReview;

export type HideoutWork = {
  weekStart: string;
  weekVersion: number;
  taskProgress: { completed: number; total: number };
  items: HideoutWorkItem[];
  agents: HideoutWorkAgentCard[];
};

export function updateHideoutAgents(
  work: HideoutWork,
  cards: HideoutWorkAgentCard[],
): HideoutWork {
  const byTask = new Map(cards.map((card) => [card.taskId, card]));
  function updateTask(task: HideoutWorkTask): HideoutWorkTask {
    const card = byTask.get(task.id);
    byTask.delete(task.id);
    return { ...task, agents: card ? [card] : [] };
  }
  const items = work.items.map((item) => {
    if (item.kind === "review") return item;
    if (item.kind === "task") return updateTask(item);
    const tasks = item.tasks.map(updateTask);
    return {
      ...item,
      tasks,
      agentCount: tasks.reduce((n, task) => n + task.agents.length, 0),
    };
  });
  return { ...work, items, agents: [...byTask.values()] };
}
