"use client";

import {
  Archive,
  Check,
  ChevronDown,
  Pencil,
  Plus,
  RotateCcw,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";
import {
  civilDateInTimezone,
  nextCivilDateBoundary,
} from "../lib/recurrence-civil";
import {
  enqueueOfflineMutation,
  getOfflineWorkspaceClient,
} from "../lib/offline-workspace-client";
import { currentOfflineOccurrenceForState } from "../lib/recurring-task-offline";
import { Dialog } from "./camp-dialog";
import { WorkspaceWriteError, workspaceWrite } from "./workspace-form";

type Frequency = "daily" | "weekly" | "monthly";
type Schedule = {
  timezone: string;
  startDate: string;
  endDate: string | null;
  frequency: Frequency;
  interval: number;
  weekdays?: string[];
  monthDay?: number | "last";
  dueOffsetDays: number;
};
type RecurringTask = {
  id: string;
  title: string;
  projectId: string | null;
  questGroupId: string | null;
  schedule: Schedule;
  state: "waiting_to_schedule" | "needs_doing" | "archived";
  version: number;
  currentOccurrence: {
    id: string;
    scheduledOn: string;
    dueOn: string;
    state: "needs_doing" | "complete";
    version: number;
  } | null;
  history?: Array<{
    scheduledOn: string;
    dueOn?: string;
    state: string;
    completedAt?: string | null;
  }>;
  legacyHistory?: Array<{
    scheduledOn?: string;
    state?: string;
    taskTitle?: string | null;
    taskStatus?: string | null;
  }>;
};
type Draft = {
  id?: string;
  version?: number;
  timezone: string;
  title: string;
  projectId: string;
  questGroupId: string;
  startDate: string;
  endDate: string;
  frequency: Frequency;
  interval: number;
  weekdays: string;
  monthDay: string;
  dueOffsetDays: number;
};
type OfflineRow = { id: string; version: number; payload: unknown };

const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
function localToday() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return civilDateInTimezone(new Date(), timezone);
}
const emptyDraft = (): Draft => ({
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  title: "",
  projectId: "",
  questGroupId: "",
  startDate: localToday(),
  endDate: "",
  frequency: "weekly",
  interval: 1,
  weekdays: "MO",
  monthDay: "1",
  dueOffsetDays: 0,
});

function scheduleFromDraft(draft: Draft): Schedule {
  return {
    timezone: draft.timezone,
    startDate: draft.startDate,
    endDate: draft.endDate || null,
    frequency: draft.frequency,
    interval: Math.max(1, Number(draft.interval) || 1),
    weekdays:
      draft.frequency === "weekly"
        ? draft.weekdays
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean)
        : undefined,
    monthDay:
      draft.frequency === "monthly"
        ? draft.monthDay === "last"
          ? "last"
          : Number(draft.monthDay) || 1
        : undefined,
    dueOffsetDays: Number(draft.dueOffsetDays) || 0,
  };
}

function payloadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function readOfflineTasks(): Promise<RecurringTask[]> {
  const client = getOfflineWorkspaceClient();
  const [taskRows, occurrenceRows] = (await Promise.all([
    client.listRecords("recurring_task"),
    client.listRecords("recurring_task_occurrence"),
  ])) as [OfflineRow[], OfflineRow[]];
  const openOccurrences = new Map<string, Record<string, unknown>>();
  for (const row of occurrenceRows) {
    const data = payloadRecord(row.payload);
    if (
      data.state === "needs_doing" &&
      typeof data.recurringTaskId === "string"
    )
      openOccurrences.set(data.recurringTaskId, {
        ...data,
        id: row.id,
        version: row.version,
      });
  }
  return taskRows.map((row) => {
    const data = payloadRecord(row.payload);
    const state = String(
      data.state ?? "waiting_to_schedule",
    ) as RecurringTask["state"];
    const occurrence = currentOfflineOccurrenceForState(
      state,
      openOccurrences.get(row.id),
    );
    return {
      id: row.id,
      title: String(data.title ?? ""),
      projectId: typeof data.projectId === "string" ? data.projectId : null,
      questGroupId:
        typeof data.questGroupId === "string" ? data.questGroupId : null,
      schedule: {
        timezone: String(data.timezone ?? "UTC"),
        startDate: String(data.startDate ?? ""),
        endDate: typeof data.endDate === "string" ? data.endDate : null,
        frequency: String(data.frequency ?? "weekly") as Frequency,
        interval: Number(data.scheduleInterval ?? 1),
        weekdays: Array.isArray(data.weekdays) ? data.weekdays.map(String) : [],
        monthDay:
          data.monthDay === "last" ? "last" : Number(data.monthDay) || 1,
        dueOffsetDays: Number(data.dueOffsetDays ?? 0),
      },
      state,
      version: row.version,
      currentOccurrence: occurrence
        ? {
            id: String(occurrence.id),
            scheduledOn: String(occurrence.scheduledOn ?? ""),
            dueOn: String(occurrence.dueOn ?? ""),
            state: "needs_doing",
            version: Number(occurrence.version),
          }
        : null,
    };
  });
}

export function RecurringTasksWorkspace() {
  const [items, setItems] = useState<RecurringTask[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [quests, setQuests] = useState<{ id: string; title: string }[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [taskResponse, projectResponse, questResponse] = await Promise.all([
        fetch("/api/recurring-tasks", { cache: "no-store" }),
        fetch("/api/projects", { cache: "no-store" }),
        fetch("/api/quest-groups", { cache: "no-store" }),
      ]);
      if (!taskResponse.ok || !projectResponse.ok || !questResponse.ok)
        throw new Error("Workspace data could not be loaded.");
      const [taskBody, projectBody, questBody] = await Promise.all([
        taskResponse.json() as Promise<{ recurringTasks?: RecurringTask[] }>,
        projectResponse.json() as Promise<{
          projects?: { id: string; name: string }[];
        }>,
        questResponse.json() as Promise<{
          quests?: { id: string; title: string }[];
        }>,
      ]);
      setItems(taskBody.recurringTasks ?? []);
      setProjects((projectBody.projects ?? []).filter(Boolean));
      setQuests(questBody.quests ?? []);
      setNotice("");
    } catch {
      try {
        setItems(await readOfflineTasks());
        setProjects([]);
        setQuests([]);
        setNotice(
          "Showing saved recurring tasks. Project and quest choices need a connection.",
        );
      } catch {
        setNotice(
          "Recurring tasks could not be loaded. Check your connection and try again.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const zones = [
      ...new Set(
        items
          .filter((item) => item.state !== "archived")
          .map((item) => item.schedule.timezone),
      ),
    ];
    if (!zones.length) return;
    const boundary = Math.min(
      ...zones.map((zone) => {
        try {
          return nextCivilDateBoundary(zone);
        } catch {
          return Number.POSITIVE_INFINITY;
        }
      }),
    );
    if (!Number.isFinite(boundary)) return;
    const refreshIfDue = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() >= boundary - 1_000
      )
        void load();
    };
    const timer = window.setTimeout(
      refreshIfDue,
      Math.max(0, boundary - Date.now() + 250),
    );
    document.addEventListener("visibilitychange", refreshIfDue);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshIfDue);
    };
  }, [items, load]);

  const closeDraft = useCallback(() => setDraft(null), []);

  function openDraft(nextDraft: Draft) {
    setOpener(
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null,
    );
    setDraft(nextDraft);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft?.title.trim()) return;
    const body = {
      requestId: createBrowserRequestId(),
      title: draft.title.trim(),
      projectId: draft.projectId || undefined,
      questGroupId: draft.questGroupId || undefined,
      schedule: scheduleFromDraft(draft),
    };
    try {
      await workspaceWrite(
        draft.id ? `/api/recurring-tasks/${draft.id}` : "/api/recurring-tasks",
        draft.id ? "PATCH" : "POST",
        draft.id ? { ...body, version: draft.version } : body,
      );
    } catch {
      setNotice("Could not save recurring task.");
      return;
    }
    setDraft(null);
    await load();
    setNotice("Saved recurring task.");
  }

  async function mutate(
    item: RecurringTask,
    action: "complete" | "archive" | "restore",
  ) {
    const occurrence = item.currentOccurrence;
    const endpoint =
      action === "complete"
        ? `/api/recurring-tasks/${item.id}/complete`
        : `/api/recurring-tasks/${item.id}/${action}`;
    const requestId = createBrowserRequestId();
    const body =
      action === "complete"
        ? {
            requestId,
            version: item.version,
            occurrenceId: occurrence?.id,
            occurrenceVersion: occurrence?.version,
          }
        : { requestId, version: item.version };
    try {
      await workspaceWrite(endpoint, "POST", body);
    } catch (failure) {
      const connectionFailure =
        typeof navigator !== "undefined" && !navigator.onLine;
      const unavailable =
        failure instanceof TypeError ||
        (failure instanceof WorkspaceWriteError &&
          [503, 504].includes(failure.status));
      if (
        action === "complete" &&
        occurrence &&
        (connectionFailure || unavailable)
      ) {
        try {
          await enqueueOfflineMutation({
            requestId,
            kind: "recurring_task",
            id: item.id,
            action: "complete",
            baseVersion: item.version,
            base: item,
            changes: {
              occurrenceId: occurrence.id,
              occurrenceVersion: occurrence.version,
            },
          });
          setItems((current) =>
            current.map((candidate) =>
              candidate.id === item.id
                ? {
                    ...candidate,
                    state: "waiting_to_schedule",
                    currentOccurrence: null,
                  }
                : candidate,
            ),
          );
          setNotice(
            "Saved offline. This recurring task will sync when connected.",
          );
          return;
        } catch {
          // Keep the current item visible if the offline queue cannot save it.
        }
      }
      setNotice("Could not update recurring task.");
      return;
    }
    await load();
  }

  const active = items.filter((item) => item.state !== "archived");
  const archived = items.filter((item) => item.state === "archived");

  return (
    <section
      className="recurring-tasks-shell"
      aria-labelledby="recurring-tasks-heading"
    >
      <div className="workspace-heading">
        <div>
          <h1 id="recurring-tasks-heading">Recurring Tasks</h1>
          <p className="workspace-subtitle">
            Scheduled work that returns when its next date arrives.
          </p>
        </div>
        <button
          className="primary-button"
          type="button"
          onClick={() => openDraft(emptyDraft())}
        >
          <Plus size={17} aria-hidden="true" /> New recurring task
        </button>
      </div>
      {notice && (
        <p className="workspace-notice" role="status">
          {notice}
        </p>
      )}
      {loading ? (
        <p className="workspace-empty">Loading recurring tasks…</p>
      ) : (
        <div className="recurring-task-list">
          {active.map((item) => (
            <article className="recurring-task-card" key={item.id}>
              <div>
                <h2>{item.title}</h2>
                <p>
                  {item.currentOccurrence
                    ? `Due ${item.currentOccurrence.dueOn}`
                    : `Next ${item.schedule.startDate}`}
                </p>
              </div>
              <div className="workspace-actions">
                <span className={`workspace-state ${item.state}`}>
                  {item.state === "needs_doing"
                    ? "Needs doing"
                    : "Waiting to schedule"}
                </span>
                {item.state === "needs_doing" &&
                  item.currentOccurrence?.state === "needs_doing" && (
                    <button
                      className="primary-button"
                      type="button"
                      onClick={() => void mutate(item, "complete")}
                    >
                      <Check size={16} aria-hidden="true" /> Complete
                    </button>
                  )}
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() =>
                    openDraft({
                      ...emptyDraft(),
                      id: item.id,
                      version: item.version,
                      timezone: item.schedule.timezone,
                      title: item.title,
                      projectId: item.projectId ?? "",
                      questGroupId: item.questGroupId ?? "",
                      startDate: item.schedule.startDate,
                      endDate: item.schedule.endDate ?? "",
                      frequency: item.schedule.frequency,
                      interval: item.schedule.interval,
                      weekdays: item.schedule.weekdays?.join(",") ?? "MO",
                      monthDay: String(item.schedule.monthDay ?? 1),
                      dueOffsetDays: item.schedule.dueOffsetDays,
                    })
                  }
                >
                  <Pencil size={16} aria-hidden="true" /> Edit
                </button>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => void mutate(item, "archive")}
                >
                  <Archive size={16} aria-hidden="true" /> Archive
                </button>
              </div>
              {(item.history?.length ?? 0) + (item.legacyHistory?.length ?? 0) >
                0 && (
                <details className="recurring-history">
                  <summary>
                    History (
                    {(item.history?.length ?? 0) +
                      (item.legacyHistory?.length ?? 0)}
                    )
                  </summary>
                  <ul>
                    {item.history?.map((entry, index) => (
                      <li key={`current-${index}`}>
                        {entry.scheduledOn} · {entry.state}
                      </li>
                    ))}
                    {item.legacyHistory?.map((entry, index) => (
                      <li key={`legacy-${index}`}>
                        {entry.scheduledOn ?? "Legacy date"} ·{" "}
                        {entry.state ?? "recorded"}
                        {entry.taskTitle ? ` · ${entry.taskTitle}` : ""}
                        {entry.taskStatus ? ` (${entry.taskStatus})` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </article>
          ))}
          {!active.length && !loading && (
            <p className="workspace-empty">No recurring tasks.</p>
          )}
        </div>
      )}
      {archived.length > 0 && (
        <details className="recurring-archived">
          <summary>
            <ChevronDown size={16} aria-hidden="true" /> Archived (
            {archived.length})
          </summary>
          {archived.map((item) => (
            <div key={item.id}>
              <span>{item.title}</span>
              <button
                className="text-button"
                type="button"
                onClick={() => void mutate(item, "restore")}
              >
                <RotateCcw size={16} aria-hidden="true" /> Restore
              </button>
            </div>
          ))}
        </details>
      )}
      {draft && (
        <Dialog
          title={draft.id ? "Edit recurring task" : "New recurring task"}
          onClose={closeDraft}
          opener={opener}
          initialFocus="input"
          wide
        >
          <form className="workspace-form" onSubmit={submit}>
            <label>
              Task name
              <input
                value={draft.title}
                onChange={(event) =>
                  setDraft({ ...draft, title: event.target.value })
                }
                required
                maxLength={160}
              />
            </label>
            <label>
              Project
              <select
                value={draft.projectId}
                onChange={(event) =>
                  setDraft({ ...draft, projectId: event.target.value })
                }
              >
                <option value="">No project</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quest
              <select
                value={draft.questGroupId}
                onChange={(event) =>
                  setDraft({ ...draft, questGroupId: event.target.value })
                }
              >
                <option value="">No quest</option>
                {quests.map((quest) => (
                  <option key={quest.id} value={quest.id}>
                    {quest.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="recurring-form-grid">
              <label>
                Starts
                <input
                  type="date"
                  value={draft.startDate}
                  onChange={(event) =>
                    setDraft({ ...draft, startDate: event.target.value })
                  }
                  required
                />
              </label>
              <label>
                Ends
                <input
                  type="date"
                  value={draft.endDate}
                  onChange={(event) =>
                    setDraft({ ...draft, endDate: event.target.value })
                  }
                />
              </label>
              <label>
                Frequency
                <select
                  value={draft.frequency}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      frequency: event.target.value as Frequency,
                    })
                  }
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </label>
              <label>
                Every
                <input
                  type="number"
                  min="1"
                  max="365"
                  value={draft.interval}
                  onChange={(event) =>
                    setDraft({ ...draft, interval: Number(event.target.value) })
                  }
                />
              </label>
            </div>
            {draft.frequency === "weekly" && (
              <fieldset>
                <legend>Days</legend>
                <div className="recurring-days">
                  {WEEKDAYS.map((day) => (
                    <label key={day}>
                      <input
                        type="checkbox"
                        checked={draft.weekdays.split(",").includes(day)}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            weekdays: event.target.checked
                              ? [
                                  ...new Set([
                                    ...draft.weekdays.split(","),
                                    day,
                                  ]),
                                ]
                                  .filter(Boolean)
                                  .join(",")
                              : draft.weekdays
                                  .split(",")
                                  .filter((value) => value !== day)
                                  .join(","),
                          })
                        }
                      />
                      {day}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {draft.frequency === "monthly" && (
              <label>
                Day of month
                <input
                  type="text"
                  value={draft.monthDay}
                  onChange={(event) =>
                    setDraft({ ...draft, monthDay: event.target.value })
                  }
                />
              </label>
            )}
            <label>
              Due offset (days)
              <input
                type="number"
                min="0"
                max="365"
                value={draft.dueOffsetDays}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    dueOffsetDays: Number(event.target.value),
                  })
                }
              />
            </label>
            <div className="workspace-actions">
              <button className="primary-button" type="submit">
                Save
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => setDraft(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
