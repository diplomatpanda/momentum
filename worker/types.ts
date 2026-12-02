import type {
  CompanionInstructions,
  GeneralistDescriptor,
} from "../lib/harness";
import type { GuidePeopleContext } from "../lib/db/people-agent-context";
import type {
  AssignmentContextSnapshot,
  CrewAssetSnapshot,
} from "../lib/crew-assignment";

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
  kind?:
    | "quest"
    | "library_enrichment"
    | "assistant_guide"
    | "assistant_guide_live"
    | "assistant_briefing"
    | "assistant_coordinator";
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
  assignmentContext?: AssignmentContextSnapshot;
  generalist?: GeneralistDescriptor;
  crewAssets?: CrewAssetSnapshot[];
  items: RunScopeItem[];
  capabilityIds: string[];
  revisionNote?: string;
  priorArtifact?: {
    runId: string;
    checksum: string;
    body: string;
    end: number | null;
  };
  assignmentPrompt?: { body: string; version: number };
  workflowPrompt?: {
    key: string;
    body: string;
    version: number;
    source: "owner" | "companion";
    companionId?: string | null;
  };
  companion?: CompanionInstructions;
  guideSources?: {
    kind: "project_checkpoint" | "library" | "project" | "quest" | "run";
    id: string;
    version: number;
    checksum: string;
    title: string;
    body: string;
    href?: string;
  }[];
  peopleContext?: GuidePeopleContext;
  movement?: {
    agentVersion: number;
    destination: "opencode";
    target: null | {
      kind: "new_project" | "existing_project" | "standalone";
      projectId?: string;
      version?: number;
      title?: string;
    };
  };
};

export type WorkerResult = {
  processed: boolean;
  runId?: string;
  status?: RunStatus | "idle";
  nextStep?: number;
};
