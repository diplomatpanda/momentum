import type { Quest, QuestStatus } from "../workspace";

type Row = Record<string, unknown>;

function priority(value: unknown): 0 | 1 | 2 | 3 | 4 {
  const parsed = Number(value ?? 0);
  return ([0, 1, 2, 3, 4] as const).includes(parsed as 0 | 1 | 2 | 3 | 4)
    ? (parsed as 0 | 1 | 2 | 3 | 4)
    : 0;
}

function dateOnly(value: unknown) {
  if (value == null) return null;
  return String(value).slice(0, 10);
}

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapQuestRow(row: Row): Quest {
  return {
    id: String(row.id),
    projectId: row.project_id ? String(row.project_id) : null,
    questGroupId: row.quest_group_id ? String(row.quest_group_id) : null,
    archivedAt: row.archived_at == null ? null : date(row.archived_at),
    sourceItemId: row.source_item_id ? String(row.source_item_id) : null,
    ...(row.active_run_id ? { activeRunId: String(row.active_run_id) } : {}),
    title: String(row.title),
    notes: String(row.notes ?? ""),
    estimateMinutes:
      row.estimate_minutes == null ? null : Number(row.estimate_minutes),
    status: String(row.status) as QuestStatus,
    blockedReason: String(row.blocked_reason ?? "").trim() || null,
    priority: priority(row.priority),
    targetStartDate: dateOnly(row.target_start_date),
    targetEndDate: dateOnly(row.target_end_date),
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
