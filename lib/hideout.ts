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

export type HideoutView = {
  next: HideoutQuest | null;
  attention: HideoutQuest[];
  trail: HideoutTrail | null;
  suggestion: HideoutSuggestion | null;
};
