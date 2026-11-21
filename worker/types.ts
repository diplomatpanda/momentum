import type { CompanionInstructions } from "../lib/harness";

export type RunScenario = "draft" | "approval";
export type RunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "blocked";

export type RunScopeItem = {
  id: string;
  version: number;
  title: string;
  body: string;
};

export type RunScope = {
  goal: string;
  questTitle: string;
  questNotes: string | null;
  items: RunScopeItem[];
  capabilityIds: string[];
  revisionNote?: string;
  companion?: CompanionInstructions;
};

export type WorkerResult = {
  processed: boolean;
  runId?: string;
  status?: RunStatus | "idle";
  nextStep?: number;
};
