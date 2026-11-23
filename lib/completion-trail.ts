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

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const decisionTypeSet = new Set<CompletionDecision["type"]>([
  "accepted",
  "discarded",
  "changes_requested",
  "retry_requested",
  "retry",
  "revise",
]);

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function uuid(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function instant(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/**
 * Validate the immutable event payload before treating it as a trail. Current
 * records are checked separately so legitimate regrouping/archive only marks
 * links unavailable; it never rewrites this historical snapshot.
 */
export function isValidCompletionTrail(
  value: unknown,
  eventId: string,
  projectId: string,
  milestoneId: string,
): value is CompletionTrail {
  if (!record(value)) return false;
  const trail = value;
  if (
    trail.schemaVersion !== COMPLETION_TRAIL_SCHEMA_VERSION ||
    trail.completionEventId !== eventId ||
    trail.milestoneId !== milestoneId ||
    !instant(trail.completedAt) ||
    !Number.isInteger(trail.milestoneVersion) ||
    Number(trail.milestoneVersion) < 1 ||
    !record(trail.project) ||
    trail.project.id !== projectId ||
    !uuid(String(trail.project.id)) ||
    !Number.isInteger(trail.project.version) ||
    Number(trail.project.version) < 1 ||
    !Array.isArray(trail.quests) ||
    trail.quests.length > COMPLETION_TRAIL_MAX_QUESTS ||
    !record(trail.omitted) ||
    !Number.isInteger(trail.omitted.completedQuestCount) ||
    Number(trail.omitted.completedQuestCount) < 0 ||
    !Number.isInteger(trail.omitted.decisionCount) ||
    Number(trail.omitted.decisionCount) < 0
  )
    return false;
  if (
    trail.checkpoint !== undefined &&
    (!record(trail.checkpoint) ||
      !instant(trail.checkpoint.savedAt) ||
      !Number.isInteger(trail.checkpoint.projectVersion) ||
      Number(trail.checkpoint.projectVersion) < 1 ||
      typeof trail.checkpoint.lastDecision !== "string" ||
      typeof trail.checkpoint.nextAction !== "string")
  )
    return false;
  const seenQuests = new Set<string>();
  for (const quest of trail.quests) {
    if (
      !record(quest) ||
      !uuid(quest.id) ||
      seenQuests.has(quest.id) ||
      !Number.isInteger(quest.version) ||
      Number(quest.version) < 1 ||
      quest.status !== "done" ||
      !record(quest.membership) ||
      quest.membership.projectId !== projectId ||
      quest.membership.milestoneId !== milestoneId ||
      !Array.isArray(quest.decisions) ||
      quest.decisions.length > COMPLETION_TRAIL_MAX_DECISIONS
    )
      return false;
    seenQuests.add(quest.id);
    if (quest.completionEventId !== undefined && !uuid(quest.completionEventId))
      return false;
    const seenDecisions = new Set<string>();
    for (const decision of quest.decisions) {
      if (
        !record(decision) ||
        !uuid(decision.eventId) ||
        seenDecisions.has(decision.eventId) ||
        !uuid(decision.runId) ||
        (decision.requestId !== undefined && !uuid(decision.requestId)) ||
        !decisionTypeSet.has(decision.type as CompletionDecision["type"]) ||
        !instant(decision.at)
      )
        return false;
      seenDecisions.add(decision.eventId);
    }
    if (quest.acceptedArtifact !== undefined) {
      if (
        !record(quest.acceptedArtifact) ||
        !uuid(quest.acceptedArtifact.runId) ||
        typeof quest.acceptedArtifact.checksum !== "string" ||
        !/^[0-9a-f]{64}$/.test(quest.acceptedArtifact.checksum) ||
        !instant(quest.acceptedArtifact.createdAt)
      )
        return false;
    }
    if (quest.provenance !== undefined) {
      if (
        !record(quest.provenance) ||
        typeof quest.provenance.status !== "string"
      )
        return false;
      if (quest.provenance.status === "missing") {
        if (
          typeof quest.provenance.reason !== "string" ||
          !quest.provenance.reason
        )
          return false;
      } else if (
        quest.provenance.status !== "recorded" ||
        !Array.isArray(quest.provenance.sourceIds) ||
        quest.provenance.sourceIds.some((id) => !uuid(id))
      )
        return false;
    }
  }
  return true;
}
