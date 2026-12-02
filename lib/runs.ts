import type { CapabilityId } from "./agent-policy";
import type {
  CompanionInstructions,
  GeneralistDescriptor,
  HarnessOption,
} from "./harness";
import type { RunComparison, RunProvenance } from "./run-provenance";
import type { GuidePeopleContext } from "./db/people-agent-context";
import type { WorkflowPromptKey } from "./prompt-template";
import type {
  AssignmentContextSelection,
  AssignmentContextSnapshot,
  CrewAssetSnapshot,
} from "./crew-assignment";

export const RUN_COMMANDS = [
  "approve",
  "deny",
  "cancel",
  "accept",
  "revise",
  "retry",
  "discard",
] as const;

export type RunCommand = (typeof RUN_COMMANDS)[number];
export type RunScenario = "draft" | "approval";
export type RunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "blocked";
export type RunReviewState =
  "pending" | "accepted" | "changes_requested" | "discarded";
export type ScopeItem = {
  id: string;
  version: number;
  title: string;
  body: string;
};
export type PriorArtifact = {
  runId: string;
  checksum: string;
  body: string;
  end: number | null;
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
  assignmentContext?: AssignmentContextSnapshot;
  contextNotices?: string[];
  generalist?: GeneralistDescriptor;
  crewAssets?: CrewAssetSnapshot[];
  items: ScopeItem[];
  capabilityIds: CapabilityId[];
  revisionNote?: string;
  companion?: CompanionInstructions;
  guideSources?: GuideSource[];
  /** Explicitly selected, redacted People context for Movement Guide only. */
  peopleContext?: GuidePeopleContext;
  acceptedPreflight?: AcceptedPreflight;
  priorArtifact?: PriorArtifact;
  assignmentPrompt?: { body: string; version: number };
  workflowPrompt?: {
    key: WorkflowPromptKey;
    body: string;
    version: number;
    source: "owner" | "companion";
    companionId?: string | null;
  };
};

export type GuideSource = {
  kind: "project_checkpoint" | "library";
  id: string;
  version: number;
  checksum: string;
  title: string;
  body: string;
};

export type AcceptedPreflight = {
  fingerprint: string;
  action: "assign" | "retry" | "revise";
  questVersion: number;
  agentId: string;
  agentVersion: number;
  harnessId: string;
  model: string | null;
  harnessVersion: string | null;
  harnessFeatures: HarnessOption["features"];
  equippedCapabilityIds: CapabilityId[];
  limits: {
    maxItems: number;
    maxBytes: number;
    estimatedBytes: number;
  };
  scenario: RunScenario;
  includeQuestNotes: boolean;
  previousRunId: string | null;
};

export type RunSummary = {
  id: string;
  questId: string;
  assistantRequestId?: string | null;
  agentId: string;
  agentName: string;
  questTitle: string;
  previousRunId: string | null;
  harnessId: string;
  harnessName: string;
  simulated: boolean;
  model: string | null;
  harnessVersion: string | null;
  nativeSessionId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancellationRequestedAt: string | null;
  scenario: RunScenario;
  status: RunStatus;
  reviewState: RunReviewState | null;
  goal: string;
  error: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type RunDetail = {
  run: RunSummary & { scope: RunScope };
  events: {
    sequence: number;
    type: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }[];
  artifact: { body: string; checksum: string; createdAt: string } | null;
  provenance: RunProvenance | null;
  comparison: RunComparison | null;
  approval: {
    id: string;
    action: string;
    target: string;
    status: "pending" | "approved" | "denied" | "cancelled";
    createdAt: string;
    decidedAt: string | null;
  } | null;
  workerAvailable: boolean;
  recovery: {
    lastConfirmedEvent: { type: string; createdAt: string } | null;
    stopReason: string;
    nextAction: "wait_for_cleanup" | "wait_for_worker" | "retry" | "open_quest";
  } | null;
};

export type AssignmentOptions = {
  quest: { id: string; title: string; version: number; notes: string };
  context?: AssignmentContextSelection;
  generalist?: GeneralistDescriptor;
  agents: {
    id: string;
    name: string;
    version: number;
    defaultHarnessId: string;
    capabilityIds: CapabilityId[];
    crewRuntimeKeys?: string[];
  }[];
  items: ScopeItem[];
  harnesses: HarnessOption[];
  priorDraftAvailable?: boolean;
  workerAvailable: boolean;
  /** Server-derived reason when this quest cannot accept an assignment. */
  disabledReason?: string;
  unavailableReason?: string;
};

export type QuestRuns = { runs: RunSummary[]; options: AssignmentOptions };

export type Assignment = {
  requestId: string;
  questVersion: number;
  agentId: string;
  agentVersion: number;
  harnessId: string;
  goal: string;
  includeQuestNotes: boolean;
  context?: AssignmentContextSelection;
  items: Pick<ScopeItem, "id" | "version">[];
  capabilityIds: CapabilityId[];
  scenario: RunScenario;
  /** Set after the owner confirms the server-generated preflight. */
  preflightFingerprint?: string;
  priorArtifactMode?: "full" | "excerpt" | "omit";
  workflowPromptKey?: WorkflowPromptKey;
  legacyGeneralistContext?: true;
  contextNotices?: string[];
};

export type PreflightAction = {
  action: "assign" | "retry" | "revise";
  runId?: string;
  version?: number;
  note?: string;
};

export type PreflightPermission = {
  id: CapabilityId;
  label: string;
  requested: boolean;
  granted: boolean;
  supported: boolean;
  effective: boolean;
  approvalRequired: boolean;
  reason: string;
};

/**
 * Server-evaluated assignment details. This is intentionally a read model:
 * it contains no queue or execution state and cannot authorize a run by
 * itself. Admission must repeat the same checks in its own transaction.
 */
export type RunPreflight = {
  fingerprint: string;
  action: PreflightAction;
  quest: { id: string; title: string; version: number; notes: string };
  companion: CompanionInstructions & {
    id: string;
    version: number;
    equippedCapabilities: CapabilityId[];
  };
  sources: ScopeItem[];
  permissions: {
    selected: CapabilityId[];
    granted: CapabilityId[];
    effective: CapabilityId[];
    capabilities: PreflightPermission[];
  };
  harness: HarnessOption;
  adapter: {
    features: HarnessOption["features"];
    model: string | null;
    version: string | null;
  };
  limits: {
    maxItems: number;
    maxBytes: number;
    estimatedBytes: number;
  };
  approvals: {
    required: boolean;
    capabilities: CapabilityId[];
    scenario: boolean;
  };
  contextNotices?: string[];
  scope: RunScope;
};

/** UI-facing name for the same server-owned read model. */
export type AssignmentPreflight = RunPreflight;

const STATUS_LABELS: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  awaiting_approval: "Awaiting approval",
  completed: "Completed awaiting review",
  failed: "Failed",
  cancelled: "Cancelled",
  blocked: "Blocked",
};

export function runStatusLabel(
  status: RunStatus,
  review: RunReviewState | null = null,
) {
  if (review === "accepted") return "Accepted";
  if (review === "changes_requested") return "Changes requested";
  if (review === "discarded") return "Discarded";
  return STATUS_LABELS[status];
}

export function isUnresolvedRun(run: RunSummary) {
  return (
    run.status === "queued" ||
    run.status === "running" ||
    run.status === "awaiting_approval" ||
    (run.status === "completed" && run.reviewState === "pending")
  );
}
