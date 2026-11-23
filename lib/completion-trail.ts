import { Buffer } from "node:buffer";

export const COMPLETION_TRAIL_SCHEMA_VERSION = 1 as const;
export const COMPLETION_TRAIL_MAX_BYTES = 64 * 1024;
export const COMPLETION_TRAIL_MAX_QUESTS = 24;
export const COMPLETION_TRAIL_MAX_DECISIONS = 8;

export type CompletionDecision = {
  eventId: string;
  runId: string;
  requestId?: string;
  type:
    | "accepted"
    | "discarded"
    | "changes_requested"
    | "retry_requested"
    | "retry"
    | "revise";
  at: string;
  sequence: number;
};

export type CompletionArtifact = {
  runId: string;
  checksum: string;
  createdAt: string;
};

export type CompletionProvenance =
  | { status: "recorded"; sourceIds: string[] }
  | { status: "missing"; reason: string };

export type CompletionQuest = {
  id: string;
  version: number;
  status: "done";
  membership: { milestoneId: string; projectId: string };
  completionEventId?: string;
  decisions: Omit<CompletionDecision, "sequence">[];
  acceptedArtifact?: CompletionArtifact;
  provenance?: CompletionProvenance;
};

export type CompletionTrail = {
  schemaVersion: typeof COMPLETION_TRAIL_SCHEMA_VERSION;
  completionEventId: string;
  milestoneId: string;
  milestoneVersion: number;
  completedAt: string;
  project: { id: string; version: number };
  checkpoint?: {
    projectVersion: number;
    savedAt: string;
    lastDecision: string;
    nextAction: string;
  };
  quests: CompletionQuest[];
  omitted: { completedQuestCount: number; decisionCount: number };
};

export type CandidateQuest = {
  id: string;
  version: number;
  status: string;
  projectId: string | null;
  milestoneId: string | null;
};

export function selectCompletionQuests(candidates: CandidateQuest[]) {
  const completed = candidates
    .filter(
      (candidate) =>
        candidate.status === "done" &&
        candidate.projectId &&
        candidate.milestoneId,
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const retained = completed.slice(0, COMPLETION_TRAIL_MAX_QUESTS);
  return {
    retained,
    omittedCount: completed.length - retained.length,
  };
}

export function selectCompletionDecisions(decisions: CompletionDecision[]) {
  const ordered = [...decisions].sort(
    (a, b) =>
      a.at.localeCompare(b.at) ||
      a.sequence - b.sequence ||
      a.eventId.localeCompare(b.eventId),
  );
  return {
    retained: ordered.slice(0, COMPLETION_TRAIL_MAX_DECISIONS),
    omittedCount: Math.max(0, ordered.length - COMPLETION_TRAIL_MAX_DECISIONS),
  };
}

export function encodeCompletionTrail(payload: Record<string, unknown>) {
  const encoded = JSON.stringify(payload);
  const bytes = Buffer.byteLength(encoded, "utf8");
  if (bytes > COMPLETION_TRAIL_MAX_BYTES)
    throw new Error(
      `The completion trail is ${bytes} UTF-8 bytes; the ${COMPLETION_TRAIL_MAX_BYTES}-byte limit was exceeded.`,
    );
  return encoded;
}

export function isCompletionTransition(payload: Record<string, unknown>) {
  const completed = payload.completed;
  return (
    completed &&
    typeof completed === "object" &&
    !Array.isArray(completed) &&
    (completed as Record<string, unknown>).from === false &&
    (completed as Record<string, unknown>).to === true
  );
}
