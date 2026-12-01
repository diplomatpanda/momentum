import {
  PROJECT_STATES,
  QUEST_STATUSES,
  type ProjectState,
  type QuestStatus,
} from "./workspace";

/** The on-device format is intentionally independent from the capture outbox. */
export const OFFLINE_SNAPSHOT_SCHEMA_VERSION = 1 as const;
export const OFFLINE_SNAPSHOT_MAX_BYTES = 256 * 1024;
export const OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS = 100;

export type OfflineSnapshotKind = "project" | "quest";

export type OfflineProjectOverview = {
  id: string;
  name: string;
  description: string;
  state: ProjectState;
  checkpoint: {
    lastDecision: string;
    nextAction: string;
    savedAt: string;
  } | null;
  /** The owner's intended return quest, when one was selected while pausing. */
  resumeQuestId?: string | null;
  updatedAt: string;
  version: number;
};

export type OfflineMilestone = {
  id: string;
  projectId: string;
  title: string;
  position: number;
  completedAt: string | null;
  version: number;
};

export type OfflineQuestSummary = {
  id: string;
  projectId: string | null;
  title: string;
  status: QuestStatus;
  estimateMinutes: number | null;
  blockedReason: string | null;
  updatedAt: string;
  version: number;
};

export type OfflineQuestDetail = OfflineQuestSummary & {
  notes: string;
  sourceItemId: string | null;
};

export type OfflineSnapshotPayload = {
  schemaVersion: typeof OFFLINE_SNAPSHOT_SCHEMA_VERSION;
  kind: OfflineSnapshotKind;
  id: string;
  validatedAt: string;
  project: OfflineProjectOverview | null;
  milestones: OfflineMilestone[];
  questSummaries: OfflineQuestSummary[];
  selectedQuest: OfflineQuestDetail | null;
};

export type StoredOfflineSnapshot = OfflineSnapshotPayload & {
  /** Local capture time; this is never supplied by the server. */
  capturedAt: number;
  /** Monotonic local write marker used to prevent stale refreshes overwriting newer data. */
  localRevision: number;
  /** Set after a failed online validation while retaining the last good body. */
  lastRefreshFailedAt?: number;
  knownSourceVersion?: number;
};

export function isOfflineSnapshotKind(
  value: unknown,
): value is OfflineSnapshotKind {
  return value === "project" || value === "quest";
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

function isVersion(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1;
}

function isProjectOverview(value: unknown): value is OfflineProjectOverview {
  if (!value || typeof value !== "object") return false;
  const project = value as Record<string, unknown>;
  const checkpoint = project.checkpoint;
  const validCheckpoint =
    checkpoint === null ||
    (typeof checkpoint === "object" &&
      checkpoint !== null &&
      typeof (checkpoint as Record<string, unknown>).lastDecision ===
        "string" &&
      typeof (checkpoint as Record<string, unknown>).nextAction === "string" &&
      isTimestamp((checkpoint as Record<string, unknown>).savedAt));
  return (
    isUuid(project.id) &&
    typeof project.name === "string" &&
    typeof project.description === "string" &&
    PROJECT_STATES.includes(project.state as ProjectState) &&
    validCheckpoint &&
    isTimestamp(project.updatedAt) &&
    isVersion(project.version)
  );
}

function isQuestSummary(value: unknown): value is OfflineQuestSummary {
  if (!value || typeof value !== "object") return false;
  const quest = value as Record<string, unknown>;
  return (
    isUuid(quest.id) &&
    (quest.projectId === null || isUuid(quest.projectId)) &&
    typeof quest.title === "string" &&
    QUEST_STATUSES.includes(quest.status as QuestStatus) &&
    (quest.estimateMinutes === null ||
      typeof quest.estimateMinutes === "number") &&
    (quest.blockedReason === null || typeof quest.blockedReason === "string") &&
    isTimestamp(quest.updatedAt) &&
    isVersion(quest.version)
  );
}

function isMilestone(value: unknown): value is OfflineMilestone {
  if (!value || typeof value !== "object") return false;
  const milestone = value as Record<string, unknown>;
  return (
    isUuid(milestone.id) &&
    isUuid(milestone.projectId) &&
    typeof milestone.title === "string" &&
    Number.isInteger(milestone.position) &&
    (milestone.completedAt === null || isTimestamp(milestone.completedAt)) &&
    isVersion(milestone.version)
  );
}

function isSelectedQuest(value: unknown): value is OfflineQuestDetail | null {
  if (value === null) return true;
  if (!isQuestSummary(value)) return false;
  const quest = value as Record<string, unknown>;
  return (
    typeof quest.notes === "string" &&
    (quest.sourceItemId === null || isUuid(quest.sourceItemId))
  );
}

export function isStoredOfflineSnapshot(
  value: unknown,
): value is StoredOfflineSnapshot {
  if (!isOfflineSnapshotPayload(value)) return false;
  const snapshot = value as StoredOfflineSnapshot;
  return (
    (snapshot.knownSourceVersion === undefined ||
      isVersion(snapshot.knownSourceVersion)) &&
    Number.isFinite(snapshot.capturedAt) &&
    Number.isFinite(snapshot.localRevision) &&
    (snapshot.lastRefreshFailedAt === undefined ||
      Number.isFinite(snapshot.lastRefreshFailedAt))
  );
}

export function isOfflineSnapshotPayload(
  value: unknown,
): value is OfflineSnapshotPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Record<string, unknown>;
  return (
    payload.schemaVersion === OFFLINE_SNAPSHOT_SCHEMA_VERSION &&
    isOfflineSnapshotKind(payload.kind) &&
    isUuid(payload.id) &&
    isTimestamp(payload.validatedAt) &&
    (payload.project === null || isProjectOverview(payload.project)) &&
    Array.isArray(payload.milestones) &&
    payload.milestones.length <= OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS &&
    payload.milestones.every(isMilestone) &&
    Array.isArray(payload.questSummaries) &&
    payload.questSummaries.length <= OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS &&
    payload.questSummaries.every(isQuestSummary) &&
    isSelectedQuest(payload.selectedQuest) &&
    (payload.kind === "project"
      ? payload.project !== null &&
        payload.project.id === payload.id &&
        payload.selectedQuest === null &&
        payload.milestones.every((item) => item.projectId === payload.id) &&
        payload.questSummaries.every((item) => item.projectId === payload.id)
      : payload.project === null &&
        payload.selectedQuest !== null &&
        payload.selectedQuest.id === payload.id &&
        payload.milestones.length === 0 &&
        payload.questSummaries.length === 0)
  );
}
