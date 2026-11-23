import { getDb } from "./client";

type Tx = ReturnType<typeof getDb>["sql"];

export async function recordProjectEvent(
  tx: Tx,
  projectId: string,
  type: string,
  payload: Record<string, unknown>,
  options: { id?: string; createdAt?: string } = {},
) {
  const id = options.id ?? crypto.randomUUID();
  const createdAt = options.createdAt ?? new Date().toISOString();
  await tx`INSERT INTO project_events (id, project_id, event_type, payload, created_at) VALUES (${id}, ${projectId}, ${type}, ${JSON.stringify(payload)}::text::jsonb, ${createdAt})`;
  return { id, createdAt };
}
