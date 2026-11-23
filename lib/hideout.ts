export type HideoutQuest = {
  id: string;
  title: string;
  status: "ready" | "in_progress" | "review" | "done";
  blockedReason: string | null;
  estimateMinutes: number | null;
  projectId: string | null;
  projectName: string | null;
  attentionRun?: {
    id: string;
    kind: "approval" | "review" | "blocked";
    reason?: string | null;
  };
};

export type HideoutTrail = {
  projectId: string;
  projectName: string;
  milestones: Array<{
    id: string;
    title: string;
    completed: boolean;
  }>;
};

export type HideoutSuggestion = {
  id: string;
  title: string;
  reason: "linked" | "recent";
};

export type HideoutConnectionEvidence = {
  kind: "library" | "project" | "quest" | "event";
  id: string;
  field?: "checkpoint.lastDecision" | "checkpoint.nextAction";
  label: string;
  href: string;
};

export type HideoutConnectionSuggestion = {
  id: string;
  title: string;
  explanation: string;
  sourceItemId: string;
  sourceItemVersion: number;
  evidenceFingerprint: string;
  evidence: [HideoutConnectionEvidence, HideoutConnectionEvidence];
};

export type HideoutProjectContinuity = {
  projectId: string;
  projectName: string;
  projectState: "active" | "paused";
  selectionReason: string;
  checkpoint: {
    lastDecision: string;
    nextAction: string;
    savedAt: string;
  } | null;
  latestActivityAt: string | null;
  nextQuest: Pick<HideoutQuest, "id" | "title" | "status"> | null;
  review: {
    questId: string;
    questTitle: string;
    runId: string | null;
    label: "Review" | "Approval" | "Blocked";
  } | null;
};

export type HideoutBriefing = {
  project: {
    id: string;
    name: string;
    state: "active" | "paused";
  } | null;
  checkpoint: {
    projectId: string;
    lastDecision: string;
    nextAction: string;
    savedAt: string;
  } | null;
  blocker: {
    id: string;
    title: string;
    projectId: string | null;
    reason: string;
  } | null;
  nextAction: {
    href: string;
    label: string;
    source: "checkpoint" | "quest";
  } | null;
  review: NonNullable<HideoutProjectContinuity["review"]> | null;
};

export type HideoutView = {
  next: HideoutQuest | null;
  attention: HideoutQuest[];
  trail: HideoutTrail | null;
  suggestion: HideoutSuggestion | null;
  connectionSuggestion: HideoutConnectionSuggestion | null;
  continuity: HideoutProjectContinuity | null;
  briefing: HideoutBriefing;
};
