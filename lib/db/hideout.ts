import { getDb } from "./client";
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
        q.blocked_reason ~ '[^[:space:]]' OR
        q.status = 'ready'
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
  const linked = projectId
    ? await tx`
        SELECT c.id, c.title
        FROM content_items c
        WHERE c.status = 'active'
          AND (
            EXISTS (
              SELECT 1 FROM project_library_items pl
              WHERE pl.project_id = ${projectId} AND pl.item_id = c.id
            ) OR EXISTS (
              SELECT 1
              FROM quest_library_items ql
              JOIN quests linked_q ON linked_q.id = ql.quest_id
              WHERE linked_q.project_id = ${projectId} AND ql.item_id = c.id
            ) OR EXISTS (
              SELECT 1 FROM quests source_q
              WHERE source_q.project_id = ${projectId} AND source_q.source_item_id = c.id
            )
          )
        ORDER BY c.captured_at DESC, c.id DESC
        LIMIT 1
      `
    : [];
  if (linked[0]) {
    return {
      id: String(linked[0].id),
      title: String(linked[0].title),
      reason: "linked",
    };
  }

  const recent = await tx`
    SELECT c.id, c.title
    FROM content_items c
    WHERE c.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM project_library_items pl WHERE pl.item_id = c.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM quest_library_items ql WHERE ql.item_id = c.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM quests source_q WHERE source_q.source_item_id = c.id
      )
    ORDER BY c.captured_at DESC, c.id DESC
    LIMIT 1
  `;
  return recent[0]
    ? {
        id: String(recent[0].id),
        title: String(recent[0].title),
        reason: "recent",
      }
    : null;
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
