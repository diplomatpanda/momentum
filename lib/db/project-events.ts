import { getDb } from "./client";

type Tx = ReturnType<typeof getDb>["sql"];

export async function recordProjectEvent(
  tx: Tx,
  projectId: string,
  type: string,
  payload: Record<string, unknown>,
) {
  await tx`INSERT INTO project_events (id, project_id, event_type, payload, created_at) VALUES (${crypto.randomUUID()}, ${projectId}, ${type}, ${JSON.stringify(payload)}::text::jsonb, ${new Date().toISOString()})`;
}
