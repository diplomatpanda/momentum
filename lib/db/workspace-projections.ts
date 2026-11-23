import type { Quest, QuestStatus } from "../workspace";

type Row = Record<string, unknown>;

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapQuestRow(row: Row): Quest {
  return {
    id: String(row.id),
    projectId: row.project_id ? String(row.project_id) : null,
    sourceItemId: row.source_item_id ? String(row.source_item_id) : null,
    ...(row.active_run_id ? { activeRunId: String(row.active_run_id) } : {}),
    title: String(row.title),
    notes: String(row.notes ?? ""),
    estimateMinutes:
      row.estimate_minutes == null ? null : Number(row.estimate_minutes),
    status: String(row.status) as QuestStatus,
    blockedReason: String(row.blocked_reason ?? "").trim() || null,
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    version: Number(row.version),
    sourceTemplate:
      row.source_template_id &&
      row.source_template_kind &&
      row.source_template_version
        ? {
            id: String(row.source_template_id),
            kind: String(row.source_template_kind) as "project" | "quest",
            version: Number(row.source_template_version),
          }
        : null,
    prerequisites: [],
    prerequisiteBlocked: false,
    parentQuestId: row.parent_quest_id ? String(row.parent_quest_id) : null,
    parentQuestTitle: row.parent_quest_title
      ? String(row.parent_quest_title)
      : null,
    milestoneId: row.milestone_id ? String(row.milestone_id) : null,
    milestoneTitle: row.milestone_title ? String(row.milestone_title) : null,
  };
}
