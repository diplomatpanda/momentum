import {
  CODEX_HARNESS,
  CODEX_WORKSTATION_MODEL,
  MOCK_HARNESS,
  OPENCODE_HARNESS,
  type HarnessOption,
} from "../harness";
import { getDb } from "./client";

export async function getHarnessAvailability(sql = getDb().sql) {
  const [heartbeat] = await sql`
    SELECT harnesses FROM worker_heartbeat
    WHERE id=1 AND checked_at > now() - interval '12 seconds'
  `;
  const workerAvailable = Boolean(heartbeat);
  // Only the worker publishes this snapshot. No client spans the trust boundary.
  const reported = (heartbeat?.harnesses ?? []) as HarnessOption[];
  const harnesses = [...reported];
  if (!reported.some(({ id }) => id === MOCK_HARNESS.id))
    harnesses.push({
      ...MOCK_HARNESS,
      available: workerAvailable,
      ...(!workerAvailable ? { reason: "The worker is unavailable." } : {}),
    });
  if (!reported.some(({ id }) => id === OPENCODE_HARNESS.id))
    harnesses.push({
      ...OPENCODE_HARNESS,
      available: false,
      reason: workerAvailable
        ? "The isolated OpenCode runner is not configured."
        : "The worker is unavailable.",
    });
  if (!reported.some(({ id }) => id === CODEX_HARNESS.id))
    harnesses.push({
      ...CODEX_HARNESS,
      model: CODEX_WORKSTATION_MODEL,
      available: false,
      reason: "The verified workstation runner is unavailable.",
    });
  return { workerAvailable, harnesses };
}
