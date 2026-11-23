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
  kind?: "quest" | "library_enrichment" | "assistant_guide";
  contentItemId?: string;
  projectCandidates?: { id: string; name: string; state: string }[];
  sourcePreviewIds?: string[];
  sourcePreviewChecksums?: string[];
  sourcePreview?: {
    finalUrl: string | null;
    title: string | null;
    excerpt: string | null;
    contentSha256: string;
  };
  goal: string;
  questTitle: string;
  questNotes: string | null;
  items: RunScopeItem[];
  capabilityIds: string[];
  revisionNote?: string;
  companion?: CompanionInstructions;
  guideSources?: {
    kind: "project_checkpoint" | "library";
    id: string;
    version: number;
    checksum: string;
    title: string;
    body: string;
  }[];
};

export type WorkerResult = {
  processed: boolean;
  runId?: string;
  status?: RunStatus | "idle";
  nextStep?: number;
};
