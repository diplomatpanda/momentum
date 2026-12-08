export type OfflineRecurringTaskState =
  "waiting_to_schedule" | "needs_doing" | "archived";

/**
 * An occurrence is actionable only while its parent recurrence is due.
 * Offline records can briefly contain a stale occurrence after completion, so
 * the parent state is the source of truth for the management view.
 */
export function currentOfflineOccurrenceForState<T>(
  state: OfflineRecurringTaskState,
  occurrence: T | undefined,
): T | undefined {
  return state === "needs_doing" ? occurrence : undefined;
}
