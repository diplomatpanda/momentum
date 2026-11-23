import { getDb } from "./client";
import { selectDiscoverItem } from "./discover";
import type {
  HideoutQuest,
  HideoutSuggestion,
  HideoutTrail,
  HideoutView,
} from "../hideout";

type Row = Record<string, unknown>;
type HideoutTransaction = ReturnType<typeof getDb>["sql"];

function nullableString(value: unknown) {
  return value === null || value === undefined ? null : String(value);
}

function hideoutQuest(row: Row): HideoutQuest {
  return {
    id: String(row.id),
    title: String(row.title),
    status: String(row.status) as HideoutQuest["status"],
    blockedReason: nullableString(row.blocked_reason)?.trim() || null,
    estimateMinutes:
      row.estimate_minutes === null || row.estimate_minutes === undefined
        ? null
        : Number(row.estimate_minutes),
    projectId: nullableString(row.project_id),
    projectName: nullableString(row.project_name),
    ...(row.run_id
      ? {
          attentionRun: {
            id: String(row.run_id),
            kind:
              row.run_status === "awaiting_approval"
                ? "approval"
                : row.run_status === "blocked"
                  ? "blocked"
                  : "review",
            ...(row.run_error ? { reason: String(row.run_error) } : {}),
          } as const,
        }
      : {}),
  };
}

async function loadNext(tx: HideoutTransaction) {
  const rows = await tx`
    SELECT q.id, q.title, q.status, q.blocked_reason, q.estimate_minutes,
           q.project_id, p.name AS project_name
    FROM quests q
    LEFT JOIN projects p ON p.id = q.project_id
    WHERE q.status IN ('in_progress', 'ready')
      AND NOT COALESCE(q.blocked_reason ~ '[^[:space:]]', FALSE)
      AND NOT EXISTS (
        SELECT 1 FROM quest_prerequisites qp
        JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
        WHERE qp.quest_id=q.id AND qp.owner_key='local' AND qp.removed_at IS NULL
          AND prerequisite.status <> 'done'
      )
      AND (q.project_id IS NULL OR p.state IN ('idea', 'exploring', 'active'))
      AND NOT EXISTS (
        SELECT 1 FROM agent_runs r WHERE r.quest_id=q.id
          AND r.status IN ('queued','running','awaiting_approval')
      )
      AND COALESCE((
        SELECT r.status FROM agent_runs r WHERE r.quest_id=q.id
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 1
      ), '') <> 'blocked'
    ORDER BY CASE q.status WHEN 'in_progress' THEN 0 ELSE 1 END,
             q.updated_at DESC, q.id
    LIMIT 1
  `;
  return rows[0] ? hideoutQuest(rows[0]) : null;
}

async function loadAttention(tx: HideoutTransaction, nextId: string | null) {
  const rows = await tx`
    SELECT q.id, q.title, q.status, q.blocked_reason, q.estimate_minutes,
           q.project_id, p.name AS project_name, r.id AS run_id, r.status AS run_status,
           r.error_message AS run_error
    FROM quests q
    LEFT JOIN projects p ON p.id = q.project_id
    LEFT JOIN LATERAL (
      SELECT r.id, r.status, r.error_message, r.review_state
      FROM agent_runs r
      WHERE r.quest_id=q.id
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    ) r ON r.status IN ('blocked','awaiting_approval')
      OR (r.status='completed' AND r.review_state='pending')
    WHERE q.status IN ('review', 'in_progress', 'ready')
      AND ((r.id IS NOT NULL AND r.status <> 'blocked') OR q.project_id IS NULL OR p.state IN ('idea', 'exploring', 'active'))
      AND (${nextId}::uuid IS NULL OR q.id <> ${nextId})
      AND (
        r.id IS NOT NULL OR
        q.status = 'review' OR
        q.status <> 'ready' OR
        q.blocked_reason ~ '[^[:space:]]' OR
        NOT EXISTS (
          SELECT 1 FROM quest_prerequisites qp
          JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
          WHERE qp.quest_id=q.id AND qp.owner_key='local' AND qp.removed_at IS NULL
            AND prerequisite.status <> 'done'
        )
      )
    ORDER BY CASE
      WHEN r.status='awaiting_approval' THEN 0
      WHEN r.status='completed' THEN 1
      WHEN q.status = 'review' THEN 2
      WHEN r.status = 'blocked' THEN 3
      WHEN q.blocked_reason ~ '[^[:space:]]' THEN 4
      ELSE 5
    END, q.updated_at DESC, q.id
    LIMIT 3
  `;
  return rows.map(hideoutQuest);
}

async function loadTrail(tx: HideoutTransaction, next: HideoutQuest | null) {
  if (!next?.projectId || !next.projectName) return null;
  const rows = await tx`
    SELECT id, title, completed_at
    FROM project_milestones
    WHERE project_id = ${next.projectId}
    ORDER BY position, id
  `;
  const trail: HideoutTrail = {
    projectId: next.projectId,
    projectName: next.projectName,
    milestones: rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      completed: row.completed_at !== null && row.completed_at !== undefined,
    })),
  };
  return trail;
}

async function loadSuggestion(
  tx: HideoutTransaction,
  projectId: string | null,
): Promise<HideoutSuggestion | null> {
  const item = await selectDiscoverItem(tx, projectId);
  return item ? { id: item.id, title: item.title, reason: item.reason } : null;
}

export async function getHideoutView(): Promise<HideoutView> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const next = await loadNext(tx);
    const [attention, trail, suggestion] = await Promise.all([
      loadAttention(tx, next?.id ?? null),
      loadTrail(tx, next),
      loadSuggestion(tx, next?.projectId ?? null),
    ]);
    return { next, attention, trail, suggestion };
  });
}

export async function getCurrentDiscoverItem() {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const next = await loadNext(tx);
    return selectDiscoverItem(tx, next?.projectId ?? null);
  });
}
