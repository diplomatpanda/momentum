import { getDb } from "./client";
import { openRunPredicate } from "./run-state";

type WorkspaceTransaction = ReturnType<typeof getDb>["sql"];

/**
 * Select one actionable quest from the transaction's snapshot.
 *
 * A scoped read may resume work from any non-archived project, while the
 * global Hideout read is limited to standalone work and open project states.
 * Keeping the ranking and eligibility rules here prevents those surfaces
 * from drifting apart.
 */
export async function selectNextQuest(
  tx: WorkspaceTransaction,
  projectId: string | null,
) {
  const projectFilter =
    projectId === null
      ? tx`q.project_id IS NULL OR (
          p.owner_key='local' AND p.state IN ('idea', 'exploring', 'active')
        )`
      : tx`q.project_id = ${projectId}
          AND p.owner_key='local' AND p.state <> 'archived'`;

  const rows = await tx`
    SELECT q.id, q.title, q.status, q.blocked_reason, q.estimate_minutes,
           q.project_id, p.name AS project_name
    FROM quests q
    LEFT JOIN projects p ON p.id = q.project_id
    LEFT JOIN LATERAL (
      SELECT r.status AS latest_status
      FROM agent_runs r
      WHERE r.owner_key='local' AND r.quest_id=q.id
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    ) latest_run ON TRUE
    WHERE q.owner_key='local'
      AND q.archived_at IS NULL
      AND q.status IN ('in_progress', 'ready')
      AND NOT COALESCE(q.blocked_reason ~ '[^[:space:]]', FALSE)
      AND NOT EXISTS (
        SELECT 1
        FROM quest_prerequisites qp
        JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
        WHERE qp.quest_id=q.id
          AND qp.owner_key='local'
          AND qp.removed_at IS NULL
          AND prerequisite.owner_key='local'
          AND prerequisite.status <> 'done'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM agent_runs r
        WHERE r.owner_key='local' AND r.quest_id=q.id
          AND ${openRunPredicate(tx, "r")}
      )
      AND COALESCE(latest_run.latest_status, '') <> 'blocked'
      AND (${projectFilter})
    ORDER BY CASE q.status WHEN 'in_progress' THEN 0 ELSE 1 END,
             q.updated_at DESC, q.id
    LIMIT 1
  `;
  return rows[0] ?? null;
}
