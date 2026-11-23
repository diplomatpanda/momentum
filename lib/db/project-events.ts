import { getDb } from "./client";

type Tx = ReturnType<typeof getDb>["sql"];

export async function recordProjectEvent(
  tx: Tx,
  projectId: string,
  type: string,
  payload: Record<string, unknown>,
  ownerKey = "local",
) {
  await tx`INSERT INTO project_events (id, owner_key, project_id, event_type, payload, created_at) VALUES (${crypto.randomUUID()}, ${ownerKey}, ${projectId}, ${type}, ${JSON.stringify(payload)}::text::jsonb, ${new Date().toISOString()})`;
}
