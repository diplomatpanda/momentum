import type { getDb } from "./client";

export async function selectNextQuest(
  tx: ReturnType<typeof getDb>["sql"],
  projectId: string | null,
) {
  // Resume also shows work from paused and finished projects. Hideout only
  // suggests standalone quests and work in an open project.
  const projectFilter =
    projectId === null
      ? tx`q.project_id IS NULL OR p.state IN ('idea', 'exploring', 'active')`
      : tx`q.project_id = ${projectId} AND p.state <> 'archived'`;
  const rows = await tx`
    SELECT q.id, q.title, q.status, q.blocked_reason, q.estimate_minutes,
           q.project_id, p.name AS project_name
    FROM quests q
    LEFT JOIN projects p ON p.id = q.project_id
    LEFT JOIN LATERAL (
      SELECT r.status AS latest_status
      FROM agent_runs r
      WHERE r.quest_id = q.id
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    ) latest_run ON TRUE
    WHERE q.status IN ('in_progress', 'ready')
      AND NOT COALESCE(q.blocked_reason ~ '[^[:space:]]', FALSE)
      AND NOT EXISTS (
        SELECT 1
        FROM agent_runs open_run
        WHERE open_run.quest_id = q.id
          AND (
            open_run.status IN ('queued', 'running', 'awaiting_approval')
            OR (
              open_run.status = 'completed'
              AND open_run.review_state = 'pending'
            )
          )
      )
      AND COALESCE(latest_run.latest_status, '') <> 'blocked'
      AND (${projectFilter})
    ORDER BY CASE q.status WHEN 'in_progress' THEN 0 ELSE 1 END,
             q.updated_at DESC, q.id
    LIMIT 1
  `;
  return rows[0] ?? null;
}
