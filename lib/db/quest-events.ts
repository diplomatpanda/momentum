import { getDb } from "./client";

type Tx = ReturnType<typeof getDb>["sql"];

export type QuestEventType =
  | "quest_created"
  | "quest_updated"
  | "quest_history_started"
  | "quest_project_linked"
  | "quest_project_unlinked"
  | "portfolio_batch_applied";

/**
 * Append owner-scoped quest history. Callers must hold the quest row lock.
 * A legacy standalone quest has no synthetic creation event; its first real
 * mutation starts sequence one as quest_history_started.
 */
export async function recordQuestEvent(
  tx: Tx,
  questId: string,
  type: QuestEventType,
  payload: Record<string, unknown>,
  requestId: string | null = null,
) {
  const [history] = await tx`
    SELECT COALESCE(MAX(sequence), 0) AS sequence
    FROM quest_events
    WHERE owner_key='local' AND quest_id=${questId}
  `;
  const sequence = Number(history?.sequence ?? 0) + 1;
  const eventType =
    sequence === 1 && type !== "quest_created" ? "quest_history_started" : type;
  await tx`
    INSERT INTO quest_events
      (id, owner_key, quest_id, sequence, event_type, payload, request_id, created_at)
    VALUES
      (${crypto.randomUUID()}, 'local', ${questId}, ${sequence}, ${eventType},
       ${JSON.stringify(payload)}::text::jsonb, ${requestId}, ${new Date().toISOString()})
  `;
  return { sequence, eventType };
}

export async function hasQuestHistory(tx: Tx, questId: string) {
  const [row] = await tx`
    SELECT 1 FROM quest_events
    WHERE owner_key='local' AND quest_id=${questId}
    LIMIT 1
  `;
  return Boolean(row);
}
