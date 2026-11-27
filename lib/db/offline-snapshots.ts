import { getDb } from "./client";
import { isItemId } from "./http";
import {
  OFFLINE_SNAPSHOT_MAX_BYTES,
  OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS,
  OFFLINE_SNAPSHOT_SCHEMA_VERSION,
  type OfflineMilestone,
  type OfflineProjectOverview,
  type OfflineQuestDetail,
  type OfflineQuestSummary,
  type OfflineSnapshotKind,
  type OfflineSnapshotPayload,
  isOfflineSnapshotPayload,
} from "../offline-snapshot-contract";
import type { ProjectState, QuestStatus } from "../workspace";

type Row = Record<string, unknown>;

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function project(row: Row): OfflineProjectOverview {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    state: String(row.state) as ProjectState,
    checkpoint: row.checkpoint_at
      ? {
          lastDecision: String(row.last_decision ?? ""),
          nextAction: String(row.next_action ?? ""),
          savedAt: date(row.checkpoint_at),
        }
      : null,
    resumeQuestId: row.resume_quest_id ? String(row.resume_quest_id) : null,
    updatedAt: date(row.updated_at),
    version: Number(row.version),
  };
}

function milestone(row: Row): OfflineMilestone {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title),
    position: Number(row.position),
    completedAt: row.completed_at ? date(row.completed_at) : null,
    version: Number(row.version),
  };
}

function questSummary(row: Row): OfflineQuestSummary {
  return {
    id: String(row.id),
    projectId: row.project_id ? String(row.project_id) : null,
    title: String(row.title),
    status: String(row.status) as QuestStatus,
    estimateMinutes:
      row.estimate_minutes == null ? null : Number(row.estimate_minutes),
    blockedReason: String(row.blocked_reason ?? "").trim() || null,
    updatedAt: date(row.updated_at),
    version: Number(row.version),
  };
}

function questDetail(row: Row): OfflineQuestDetail {
  return {
    ...questSummary(row),
    notes: String(row.notes ?? ""),
    sourceItemId: row.source_item_id ? String(row.source_item_id) : null,
  };
}

export class OfflineSnapshotError extends Error {
  readonly name = "OfflineSnapshotError";
}

function assertBounded(payload: OfflineSnapshotPayload) {
  if (payload.milestones.length > OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS)
    throw new OfflineSnapshotError(
      `This offline snapshot has more than ${OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS} milestones. Narrow the project before pinning it.`,
    );
  if (payload.questSummaries.length > OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS)
    throw new OfflineSnapshotError(
      `This offline snapshot has more than ${OFFLINE_SNAPSHOT_MAX_COLLECTION_ITEMS} quest summaries. Narrow the project before pinning it.`,
    );
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  if (bytes > OFFLINE_SNAPSHOT_MAX_BYTES)
    throw new OfflineSnapshotError(
      `This offline snapshot is larger than ${OFFLINE_SNAPSHOT_MAX_BYTES / 1024} KiB and cannot be pinned.`,
    );
  if (!isOfflineSnapshotPayload(payload))
    throw new Error("Workspace returned an invalid offline snapshot.");
}

export async function getOfflineSnapshot(
  kind: OfflineSnapshotKind,
  id: string,
): Promise<OfflineSnapshotPayload | null> {
  if (!isItemId(id)) return null;
  const { sql } = getDb();
  const validatedAt = new Date().toISOString();
  if (kind === "project") {
    return sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [projects, milestones, quests] = await Promise.all([
          tx`SELECT id, name, description, state, checkpoint_at, last_decision, next_action, resume_quest_id, updated_at, version FROM projects WHERE id=${id}`,
          tx`SELECT id, project_id, title, position, completed_at, version FROM project_milestones WHERE project_id=${id} ORDER BY position, id LIMIT 101`,
          tx`SELECT id, project_id, title, status, estimate_minutes, blocked_reason, updated_at, version FROM quests WHERE project_id=${id} ORDER BY updated_at DESC, id LIMIT 101`,
        ]);
        if (!projects[0]) return null;
        const payload: OfflineSnapshotPayload = {
          schemaVersion: OFFLINE_SNAPSHOT_SCHEMA_VERSION,
          kind,
          id,
          validatedAt,
          project: project(projects[0]),
          milestones: milestones.map(milestone),
          questSummaries: quests.map(questSummary),
          selectedQuest: null,
        };
        assertBounded(payload);
        return payload;
      },
    );
  }

  const quests =
    await sql`SELECT id, project_id, title, notes, status, estimate_minutes, blocked_reason, source_item_id, updated_at, version FROM quests WHERE id=${id}`;
  if (!quests[0]) return null;
  const quest = questDetail(quests[0]);
  const payload: OfflineSnapshotPayload = {
    schemaVersion: OFFLINE_SNAPSHOT_SCHEMA_VERSION,
    kind,
    id,
    validatedAt,
    project: null,
    milestones: [],
    questSummaries: [],
    selectedQuest: quest,
  };
  assertBounded(payload);
  return payload;
}
