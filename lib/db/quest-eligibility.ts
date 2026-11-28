import { getDb } from "./client";
import { openRunPredicate } from "./run-state";

type Tx = ReturnType<typeof getDb>["sql"];

/**
 * Server-owned explanation for why a quest cannot receive a new assignment.
 *
 * This is a read-model helper only. Assignment preflight and enqueue repeat
 * their own locked validation in `runs.ts` and remain the authorization
 * boundary.
 */
export function questAssignmentDisabledReason(sql: Tx, questAlias: "q" = "q") {
  const quest = sql.unsafe(`${questAlias}.`);
  return sql`CASE
    WHEN ${quest}owner_key <> 'local'
      THEN 'Assignment requires a Ready, unblocked quest.'
    WHEN ${quest}archived_at IS NOT NULL
      THEN 'Restore the task before assigning a simulation.'
    WHEN EXISTS (
      SELECT 1
      FROM agent_runs r
      WHERE r.owner_key='local' AND r.quest_id=${quest}id
        AND ${openRunPredicate(sql, "r")}
    ) THEN 'Resolve the current run first.'
    WHEN ${quest}project_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id=${quest}project_id AND p.owner_key='local'
        AND p.state IN ('idea','exploring','active')
    ) THEN 'Resume the project before assigning a simulation.'
    WHEN ${quest}status <> 'ready'
      OR COALESCE(${quest}blocked_reason ~ '[^[:space:]]', FALSE)
      THEN 'Assignment requires a Ready, unblocked quest.'
    WHEN EXISTS (
      SELECT 1
      FROM quest_prerequisites qp
      JOIN quests prerequisite
        ON prerequisite.id=qp.prerequisite_quest_id
       AND prerequisite.owner_key='local'
      WHERE qp.owner_key='local' AND qp.quest_id=${quest}id
        AND qp.removed_at IS NULL
        AND prerequisite.status <> 'done'
    ) THEN 'Complete the quest’s prerequisites before assigning a simulation.'
    ELSE NULL
  END`;
}
