import type { WeeklyItemRef } from "./weekly-shortlist";
import { isFields } from "./offline-operation";

export function weeklyRefs(payload: unknown): WeeklyItemRef[] {
  if (!isFields(payload) || !Array.isArray(payload.items)) return [];
  return payload.items.flatMap((row): WeeklyItemRef[] => {
    if (!isFields(row)) return [];
    if (
      typeof row.id === "string" &&
      (row.kind === "task" || row.kind === "quest" || row.kind === "review")
    )
      return [{ kind: row.kind, id: row.id }];
    // Accept the previous cached shape when upgrading an enrolled device.
    if (typeof row.reviewItemId === "string")
      return [{ kind: "review", id: row.reviewItemId }];
    if (typeof row.questGroupId === "string")
      return [{ kind: "quest", id: row.questGroupId }];
    if (typeof row.questId === "string")
      return [{ kind: "task", id: row.questId }];
    return [];
  });
}

export function updateWeeklyRefs(
  current: WeeklyItemRef[],
  item: WeeklyItemRef,
  action: "toggle" | "earlier" | "later",
) {
  const at = current.findIndex(
    (ref) => ref.id === item.id && ref.kind === item.kind,
  );
  if (action === "toggle")
    return at < 0
      ? [...current, item]
      : current.filter((_, index) => index !== at);
  const to = at + (action === "earlier" ? -1 : 1);
  if (at < 0 || to < 0 || to >= current.length) return current;
  const reordered = [...current];
  [reordered[at], reordered[to]] = [reordered[to], reordered[at]];
  return reordered;
}
