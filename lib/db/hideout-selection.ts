import { getDb } from "./client";
import type { HideoutQuest } from "../hideout";

type Row = Record<string, unknown>;
type HideoutTransaction = ReturnType<typeof getDb>["sql"];

function nullableString(value: unknown) {
  return value === null || value === undefined ? null : String(value);
}

export function mapHideoutQuest(row: Row): HideoutQuest {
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

/** Select the same actionable quest used by the Hideout shell. */
export async function loadNext(tx: HideoutTransaction) {
  const rows = await tx`
    SELECT q.id, q.title, q.status, q.blocked_reason, q.estimate_minutes,
           q.project_id, p.name AS project_name
    FROM quests q
    LEFT JOIN projects p ON p.id = q.project_id
    WHERE q.owner_key='local'
      AND q.status IN ('in_progress', 'ready')
      AND NOT COALESCE(q.blocked_reason ~ '[^[:space:]]', FALSE)
      AND NOT EXISTS (
        SELECT 1 FROM quest_prerequisites qp
        JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
        WHERE qp.quest_id=q.id AND qp.owner_key='local' AND qp.removed_at IS NULL
          AND prerequisite.status <> 'done'
      )
      AND (q.project_id IS NULL OR (p.owner_key='local' AND p.state IN ('idea', 'exploring', 'active')))
      AND NOT EXISTS (
        SELECT 1 FROM agent_runs r WHERE r.owner_key='local' AND r.quest_id=q.id
          AND r.status IN ('queued','running','awaiting_approval')
      )
      AND COALESCE((
        SELECT r.status FROM agent_runs r WHERE r.owner_key='local' AND r.quest_id=q.id
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 1
      ), '') <> 'blocked'
    ORDER BY CASE q.status WHEN 'in_progress' THEN 0 ELSE 1 END,
             q.updated_at DESC, q.id
    LIMIT 1
  `;
  return rows[0] ? mapHideoutQuest(rows[0]) : null;
}
