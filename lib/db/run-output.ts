import type { RunDetail } from "../runs";
import type { getDb } from "./client";

type Sql = ReturnType<typeof getDb>["sql"];

const date = (value: unknown) =>
  value instanceof Date ? value.toISOString() : String(value);

// Callers must resolve and authorize the run in this transaction first.
export async function readRunOutput(
  tx: Sql,
  runId: string,
): Promise<Pick<RunDetail, "events" | "artifact">> {
  const [events, [artifact]] = await Promise.all([
    tx`SELECT sequence,type,payload,created_at FROM run_events WHERE run_id=${runId} ORDER BY sequence`,
    tx`SELECT body,checksum,created_at FROM run_artifacts WHERE run_id=${runId}`,
  ]);
  return {
    events: events.map((event) => ({
      sequence: Number(event.sequence),
      type: String(event.type),
      payload: event.payload as Record<string, unknown>,
      createdAt: date(event.created_at),
    })),
    artifact: artifact
      ? {
          body: String(artifact.body),
          checksum: String(artifact.checksum),
          createdAt: date(artifact.created_at),
        }
      : null,
  };
}
