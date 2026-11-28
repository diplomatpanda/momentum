import { getDb } from "./client";

type WorkspaceTx = ReturnType<typeof getDb>["sql"];

/**
 * Serialize all writes for one owner/week, including the missing-week race.
 * Archive and weekly add/save intentionally acquire this before the week row
 * and then lock task rows, so they cannot observe each other's stale state.
 */
export async function lockWeeklyWrite(
  tx: WorkspaceTx,
  weekStart: string,
  ownerKey = "local",
) {
  await tx`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`${ownerKey}:${weekStart}`}, 0)
    )
  `;
}
