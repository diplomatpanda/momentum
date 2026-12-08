"use client";

import { Check, ChevronDown } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";
import { nextCivilDateBoundary } from "../lib/recurrence-civil";
import {
  enqueueOfflineMutation,
  getOfflineWorkspaceClient,
} from "../lib/offline-workspace-client";
import { WorkspaceWriteError, workspaceWrite } from "./workspace-form";

type Item = {
  id: string;
  title: string;
  state: string;
  version: number;
  timezone: string;
  currentOccurrence: { id: string; dueOn: string; state: string; version: number } | null;
};
type OfflineRow = { id: string; version: number; payload: unknown };
const OPEN_KEY = "momentum.hideout.recurring-tasks.open";

function rowData(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}
export function RecurringTasksPanel() {
  const [items, setItems] = useState<Item[]>([]);
  const [open, setOpen] = useState(true);
  const [error, setError] = useState("");
  const loadOffline = useCallback(async () => {
    const client = getOfflineWorkspaceClient();
    const [taskRows, occurrenceRows] = await Promise.all([
      client.listRecords("recurring_task"),
      client.listRecords("recurring_task_occurrence"),
    ]) as [OfflineRow[], OfflineRow[]];
    const occurrences = new Map<string, Record<string, unknown>>();
    for (const row of occurrenceRows) {
      const data = rowData(row.payload);
      if (data.state === "needs_doing" && typeof data.recurringTaskId === "string")
        occurrences.set(data.recurringTaskId, { ...data, id: row.id, version: row.version });
    }
    const records = taskRows.map((row) => {
      const data = rowData(row.payload);
      const occurrence = occurrences.get(row.id);
      return {
        id: row.id,
        title: String(data.title ?? ""),
        state: String(data.state ?? "waiting_to_schedule"),
        version: row.version,
        timezone: String(data.timezone ?? "UTC"),
        currentOccurrence: occurrence ? {
          id: String(occurrence.id),
          dueOn: String(occurrence.dueOn),
          state: String(occurrence.state),
          version: Number(occurrence.version),
        } : null,
      };
    });
    setItems(records);
    setError("Showing saved recurring tasks. Offline changes will sync when connected.");
  }, []);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/recurring-tasks", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const body = (await response.json()) as {
        recurringTasks?: Array<Item & { schedule?: { timezone?: string } }>;
      };
      setItems((body.recurringTasks ?? []).map((item) => ({
        ...item,
        timezone: item.schedule?.timezone ?? item.timezone ?? "UTC",
      })));
      setError("");
    } catch {
      try { await loadOffline(); }
      catch { setError("Recurring tasks could not be loaded."); }
    }
  }, [loadOffline]);
  useEffect(() => {
    try { setOpen(localStorage.getItem(OPEN_KEY) !== "false"); } catch {}
    void load();
  }, [load]);
  useEffect(() => {
    const zones = [...new Set(items
      .filter((item) => item.state !== "archived")
      .map((item) => item.timezone))];
    if (!zones.length) return;
    const boundary = Math.min(...zones.map((zone) => {
      try { return nextCivilDateBoundary(zone); }
      catch { return Number.POSITIVE_INFINITY; }
    }));
    if (!Number.isFinite(boundary)) return;
    const refreshIfDue = () => {
      if (document.visibilityState === "visible" && Date.now() >= boundary - 1_000)
        void load();
    };
    const timer = window.setTimeout(refreshIfDue, Math.max(0, boundary - Date.now() + 250));
    document.addEventListener("visibilitychange", refreshIfDue);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshIfDue);
    };
  }, [items, load]);
  const dueItems = items.filter((item) =>
    item.state === "needs_doing" && item.currentOccurrence?.state === "needs_doing",
  );
  function toggle() {
    setOpen((value) => {
      const next = !value;
      try { localStorage.setItem(OPEN_KEY, String(next)); } catch {}
      return next;
    });
  }
  async function complete(item: Item) {
    const occurrence = item.currentOccurrence;
    if (!occurrence) return;
    const requestId = createBrowserRequestId();
    const body = {
      requestId,
      version: item.version,
      occurrenceId: occurrence.id,
      occurrenceVersion: occurrence.version,
    };
    try {
      await workspaceWrite("/api/recurring-tasks/" + item.id + "/complete", "POST", body);
      setItems((current) => current.map((candidate) => candidate.id === item.id
        ? { ...candidate, state: "waiting_to_schedule", currentOccurrence: null }
        : candidate));
      setError("");
    } catch (failure) {
      const connectionFailure = typeof navigator !== "undefined" && !navigator.onLine;
      const unavailable = failure instanceof TypeError ||
        (failure instanceof WorkspaceWriteError && [503, 504].includes(failure.status));
      if (connectionFailure || unavailable) {
        try {
          await enqueueOfflineMutation({
            requestId,
            kind: "recurring_task",
            id: item.id,
            action: "complete",
            baseVersion: item.version,
            base: item,
            changes: { occurrenceId: occurrence.id, occurrenceVersion: occurrence.version },
          });
          setItems((current) => current.map((candidate) => candidate.id === item.id
            ? { ...candidate, state: "waiting_to_schedule", currentOccurrence: null }
            : candidate));
          setError("Saved offline. This recurring task will sync when connected.");
          return;
        } catch {}
      }
      setError("Could not complete recurring task.");
    }
  }
  return (
    <section className="hideout-recurring-tasks" aria-labelledby="hideout-recurring-heading">
      <h2 id="hideout-recurring-heading" className="hideout-recurring-heading">
        <button type="button" className="hideout-recurring-summary" aria-expanded={open} onClick={toggle}>
          <ChevronDown size={18} aria-hidden="true" />
          <span>Recurring Tasks</span>
          <span>{dueItems.length}</span>
        </button>
      </h2>
      {open && (
        <div className="hideout-recurring-content">
          {error && <p className="hideout-work-message" role="status">{error}</p>}
          {dueItems.length === 0 && !error
            ? <p className="hideout-work-message">Nothing recurring needs doing.</p>
            : (
              <ul className="hideout-recurring-list">
                {dueItems.map((item) => (
                  <li key={item.id}>
                    <span><strong>{item.title}</strong><small>Due {item.currentOccurrence?.dueOn}</small></span>
                    <button type="button" className="primary-button" onClick={() => void complete(item)}>
                      <Check size={16} aria-hidden="true" /> Complete
                    </button>
                  </li>
                ))}
              </ul>
            )}
          <a className="text-button" href="/recurring-tasks">Manage recurring tasks</a>
        </div>
      )}
    </section>
  );
}
