import { getDb } from "./client";
import { selectNextQuest } from "./next-quest";
import type { HideoutQuest } from "../hideout";

type Row = Record<string, unknown>;
type HideoutTransaction = ReturnType<typeof getDb>["sql"];

function nullableString(value: unknown) {
  return value === null || value === undefined ? null : String(value);
}

export function mapHideoutQuest(row: Row): HideoutQuest {
  return {
    id: String(row.id),
    title: String(row.title),
    status: String(row.status) as HideoutQuest["status"],
    blockedReason: nullableString(row.blocked_reason)?.trim() || null,
    estimateMinutes:
      row.estimate_minutes === null || row.estimate_minutes === undefined
        ? null
        : Number(row.estimate_minutes),
    projectId: nullableString(row.project_id),
    projectName: nullableString(row.project_name),
    ...(row.run_id
      ? {
          attentionRun: {
            id: String(row.run_id),
            kind:
              row.run_status === "awaiting_approval"
                ? "approval"
                : row.run_status === "blocked"
                  ? "blocked"
                  : "review",
            ...(row.run_error ? { reason: String(row.run_error) } : {}),
          } as const,
        }
      : {}),
  };
}

/** Select the same actionable quest used by the Hideout shell. */
export async function loadNext(tx: HideoutTransaction) {
  const row = await selectNextQuest(tx, null);
  return row ? mapHideoutQuest(row) : null;
}
