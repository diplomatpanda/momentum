import { WorkspaceError } from "../workspace";
import type { getDb } from "./client";

export const WAITING_RUN_LIMIT = 8;

/** Call after checking for a replay and within the transaction that inserts the run. */
export async function requireRunQueueSlot(tx: ReturnType<typeof getDb>["sql"]) {
  await tx`SELECT pg_advisory_xact_lock(hashtext('momentum:run-admission'))`;
  const [waiting] = await tx`SELECT count(*)::int AS count FROM (
    SELECT 1 FROM agent_runs WHERE status='queued' AND owner_key='local'
      AND run_kind IN ('quest','library_enrichment','assistant_guide',
        'assistant_guide_live','assistant_briefing','assistant_coordinator')
    LIMIT ${WAITING_RUN_LIMIT}
  ) AS waiting`;
  if (Number(waiting.count) >= WAITING_RUN_LIMIT)
    throw new WorkspaceError(
      "The run queue is full. Wait for a run to start, then try again.",
      429,
    );
}
