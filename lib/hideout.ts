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
