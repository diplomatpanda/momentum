import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import type { HarnessOption } from "../lib/harness";

const WORKER_ID = process.env.MOMENTUM_WORKER_ID?.trim() || "momentum-worker";

export async function heartbeat(
  tx: Sql,
  status: "idle" | "working" | "error",
  harnesses: readonly HarnessOption[],
) {
  await tx`
    INSERT INTO worker_heartbeat (id, checked_at, worker_id, status, harnesses)
    VALUES (1, now(), ${WORKER_ID}, ${status}, ${JSON.stringify(harnesses)}::text::jsonb)
    ON CONFLICT (id) DO UPDATE SET
      checked_at = EXCLUDED.checked_at,
      worker_id = EXCLUDED.worker_id,
      status = EXCLUDED.status,
      harnesses = EXCLUDED.harnesses
  `;
}

export async function appendEvent(
  tx: Sql,
  runId: string,
  type: string,
  payload: Record<string, unknown>,
) {
  await tx`
    INSERT INTO run_events (id, run_id, sequence, type, payload)
    SELECT ${randomUUID()}, ${runId}, COALESCE(MAX(sequence), 0) + 1,
      ${type}, ${JSON.stringify(payload)}::text::jsonb
    FROM run_events WHERE run_id = ${runId}
  `;
}
