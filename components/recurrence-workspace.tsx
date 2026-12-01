"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Project } from "../lib/workspace";
import type { ProjectTemplate, QuestTemplate } from "../lib/db/templates";
import {
  projectHref,
  taskHref,
  workspaceLabels,
} from "../lib/workspace-destinations";

type Mode = "project" | "quest";
type Frequency = "daily" | "weekly" | "monthly";
type Weekday = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";
type Schedule = {
  timezone: string;
  startDate: string;
  endDate: string | null;
  frequency: Frequency;
  interval: number;
  weekdays?: Weekday[];
  monthDay?: number | "last";
  dueOffsetDays: number;
};

type Recurrence = {
  id: string;
  mode: Mode;
  templateId: string;
  templateKind?: Mode;
  templateVersion: number;
  targetProjectId: string | null;
  targetProjectVersion: number | null;
  schedule: Schedule;
  state: "active" | "paused" | "archived";
  version: number;
};
type DateRow = {
  occurrenceKey: string;
  originalScheduledOn: string;
  effectiveScheduledOn: string;
  effectiveDueOn: string;
  timing: "missed" | "today" | "upcoming";
  occurrenceId?: string | null;
  occurrenceVersion?: number | null;
  state?: "pending" | "materialized" | "skipped";
};
type Occurrence = DateRow & {
  id: string;
  state: "pending" | "materialized" | "skipped";
  version: number;
  instanceProjectId: string | null;
  instanceQuestId: string | null;
};
type EventRow = {
  id: string;
  eventType: string;
  occurrenceId: string | null;
  originalScheduledOn: string | null;
  effectiveScheduledOn: string | null;
  createdAt: string;
  details?: Record<string, unknown>;
};
type History = {
  recurrence: Recurrence;
  dates: DateRow[];
  occurrences: Occurrence[];
  events: EventRow[];
  continuation?: { nextCursor: string | null };
};
type Preview = {
  fingerprint: string;
  occurrences?: Array<{
    occurrenceKey: string;
    originalScheduledOn: string;
    effectiveScheduledOn: string;
    effectiveDueOn: string;
    missed?: boolean;
  }>;
  recurrenceVersion?: number;
  occurrenceVersion?: number | null;
  occurrenceId?: string | null;
  effectiveScheduledOn?: string;
  effectiveDueOn?: string;
  proposedEffectiveScheduledOn?: string | null;
  proposedEffectiveDueOn?: string | null;
  instanceVersion?: number | null;
  originalScheduledOn?: string;
};
type FormState = {
  mode: Mode;
  templateId: string;
  targetProjectId: string;
  timezone: string;
  startDate: string;
  endDate: string;
  frequency: Frequency;
  interval: number;
  weekdays: Weekday[];
  monthDay: string;
  dueOffsetDays: number;
  effectiveFrom: string;
};
type ActionState = {
  key: string;
  requestId: string;
  action: "materialize" | "skip" | "reschedule";
  originalScheduledOn: string;
  currentDueOn: string;
  effectiveScheduledOn: string;
  reason: string;
  preview: Preview | null;
};

const weekdays: Array<{ value: Weekday; label: string }> = [
  { value: "MO", label: "Mon" },
  { value: "TU", label: "Tue" },
  { value: "WE", label: "Wed" },
  { value: "TH", label: "Thu" },
  { value: "FR", label: "Fri" },
  { value: "SA", label: "Sat" },
  { value: "SU", label: "Sun" },
];

function deviceDate() {
  const parts = new Intl.DateTimeFormat("en-CA").formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

function deviceTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function newId() {
  return crypto.randomUUID();
}

function readableDate(value: string | null | undefined) {
  if (!value) return "—";
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.valueOf())
    ? value
    : new Intl.DateTimeFormat("en", {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(parsed);
}

function readableEvent(value: string) {
  const labels: Record<string, string> = {
    recurrence_created: "Series created",
    recurrence_occurrence_materialized: "Date materialized",
    recurrence_occurrence_skipped: "Date skipped",
    recurrence_occurrence_rescheduled: "Date rescheduled",
    recurrence_series_updated: "Series updated",
  };
  return labels[value] ?? "Schedule event";
}

function readableTiming(value: DateRow["timing"]) {
  return value === "missed"
    ? "Missed"
    : value === "today"
      ? "Today"
      : "Upcoming";
}

function readableSchedule(schedule: Schedule) {
  const cadence =
    schedule.frequency === "daily"
      ? "Daily"
      : schedule.frequency === "weekly"
        ? "Weekly on " + (schedule.weekdays ?? []).join(", ")
        : "Monthly on " +
          (schedule.monthDay === "last"
            ? "the last day"
            : "day " + schedule.monthDay);
  const interval =
    schedule.interval > 1 ? " every " + schedule.interval + " cycles" : "";
  const due =
    schedule.dueOffsetDays === 0
      ? "due the same day"
      : schedule.dueOffsetDays > 0
        ? "due " + schedule.dueOffsetDays + " days later"
        : "due " + Math.abs(schedule.dueOffsetDays) + " days earlier";
  return cadence + interval + ", " + due;
}

function readableOccurrenceState(row: Occurrence) {
  if (row.state === "skipped") return "Skipped";
  if (row.originalScheduledOn !== row.effectiveScheduledOn) return "Moved";
  if (row.state === "materialized") return "Created";
  return "Pending";
}

function nextCivilDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function initialForm(mode: Mode, templateId = ""): FormState {
  const date = deviceDate();
  return {
    mode,
    templateId,
    targetProjectId: "",
    timezone: deviceTimezone(),
    startDate: date,
    endDate: "",
    frequency: "weekly",
    interval: 1,
    weekdays: ["MO"],
    monthDay: "last",
    dueOffsetDays: 0,
    effectiveFrom: date,
  };
}

function scheduleFromForm(form: FormState): Schedule {
  const schedule: Schedule = {
    timezone: form.timezone.trim(),
    startDate: form.startDate,
    endDate: form.endDate || null,
    frequency: form.frequency,
    interval: Number(form.interval),
    dueOffsetDays: Number(form.dueOffsetDays),
  };
  if (form.frequency === "weekly") schedule.weekdays = form.weekdays;
  if (form.frequency === "monthly")
    schedule.monthDay =
      form.monthDay === "last" ? "last" : Number(form.monthDay);
  return schedule;
}

async function jsonRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    const error = new Error(
      typeof body.error === "string"
        ? body.error
        : `Request failed (${response.status}).`,
    ) as Error & { status?: number; body?: Record<string, unknown> };
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

function templateLabel(
  mode: Mode,
  id: string,
  projectTemplates: ProjectTemplate[],
  questTemplates: QuestTemplate[],
) {
  if (mode === "project")
    return (
      projectTemplates.find((template) => template.id === id)?.name ??
      "Choose a project template"
    );
  return (
    questTemplates.find((template) => template.id === id)?.title ??
    "Choose a quest template"
  );
}

export function RecurrenceWorkspace({
  projects,
  projectTemplates,
  questTemplates,
}: {
  projects: Project[];
  projectTemplates: ProjectTemplate[];
  questTemplates: QuestTemplate[];
}) {
  const [recurrences, setRecurrences] = useState<Recurrence[]>([]);
  const [selected, setSelected] = useState<History | null>(null);
  const [form, setForm] = useState<FormState>(() => initialForm("quest"));
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Recurrence | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [seriesRequestId, setSeriesRequestId] = useState<string | null>(null);
  const [action, setAction] = useState<ActionState | null>(null);
  const [status, setStatus] = useState("Loading recurrence schedules…");
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [overdue, setOverdue] = useState<
    Array<{ recurrence: Recurrence; dates: DateRow[] }>
  >([]);
  const [overdueBusy, setOverdueBusy] = useState(false);
  const templates = form.mode === "project" ? projectTemplates : questTemplates;

  async function loadRecurrences() {
    try {
      const body = await jsonRequest("/api/recurrences");
      setRecurrences((body.recurrences as Recurrence[]) ?? []);
      setUnavailable(false);
      setStatus("Schedules loaded.");
    } catch (reason) {
      const message =
        reason instanceof Error ? reason.message : "Schedules are unavailable.";
      setError(message);
      setUnavailable((reason as { status?: number })?.status === 503);
      setStatus("Schedules are not available in this environment.");
    }
  }

  async function loadOverdue() {
    setOverdueBusy(true);
    setError("");
    try {
      const results = await Promise.all(
        recurrences.map(async (recurrence) => {
          const body = (await jsonRequest(
            "/api/recurrences/" + recurrence.id,
          )) as History;
          return {
            recurrence,
            dates: body.dates.filter((date) => date.timing === "missed"),
          };
        }),
      );
      setOverdue(results.filter((result) => result.dates.length > 0));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not load overdue occurrences.",
      );
    } finally {
      setOverdueBusy(false);
    }
  }

  useEffect(() => {
    void Promise.resolve().then(async () => {
      await loadRecurrences();
      const id = new URLSearchParams(window.location.search).get("id");
      if (id) await loadHistory(id);
    });
  }, []);

  async function loadHistory(id: string, cursor?: string | null) {
    setBusy(true);
    setError("");
    try {
      const body = await jsonRequest(
        `/api/recurrences/${id}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      setSelected((current) => {
        if (!cursor || !current || current.recurrence.id !== id)
          return body as unknown as History;
        const next = body as unknown as History;
        return {
          ...current,
          occurrences: [...current.occurrences, ...next.occurrences],
          events: [...current.events, ...next.events],
          continuation: next.continuation,
        };
      });
      window.history.replaceState(
        window.history.state,
        "",
        `/quests/recurrence?id=${encodeURIComponent(id)}`,
      );
      setStatus("Schedule history loaded.");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not load schedule history.",
      );
    } finally {
      setBusy(false);
    }
  }

  function beginCreate(mode: Mode) {
    window.history.replaceState(window.history.state, "", "/quests/recurrence");
    setFormOpen(true);
    setEditing(null);
    setPreview(null);
    setSeriesRequestId(null);
    setAction(null);
    setForm(
      initialForm(
        mode,
        mode === "project"
          ? (projectTemplates[0]?.id ?? "")
          : (questTemplates[0]?.id ?? ""),
      ),
    );
    setSelected(null);
    setError("");
  }

  function beginEdit(recurrence: Recurrence) {
    setFormOpen(true);
    setEditing(recurrence);
    setPreview(null);
    setSeriesRequestId(null);
    const greatestOriginal = selected?.occurrences.reduce(
      (greatest, occurrence) =>
        occurrence.originalScheduledOn > greatest
          ? occurrence.originalScheduledOn
          : greatest,
      "",
    );
    setAction(null);
    setForm({
      mode: recurrence.mode,
      templateId: recurrence.templateId,
      targetProjectId: recurrence.targetProjectId ?? "",
      timezone: recurrence.schedule.timezone,
      startDate: recurrence.schedule.startDate,
      endDate: recurrence.schedule.endDate ?? "",
      frequency: recurrence.schedule.frequency,
      interval: recurrence.schedule.interval,
      weekdays: recurrence.schedule.weekdays ?? ["MO"],
      monthDay: String(recurrence.schedule.monthDay ?? "last"),
      dueOffsetDays: recurrence.schedule.dueOffsetDays,
      effectiveFrom: greatestOriginal
        ? nextCivilDate(greatestOriginal)
        : deviceDate(),
    });
    setError("");
  }

  async function reviewSeries(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const schedule = scheduleFromForm(form);
      const templateVersion = templates.find(
        (template) => template.id === form.templateId,
      )?.version;
      if (!form.templateId || !templateVersion)
        throw new Error("Choose an available template before previewing.");
      const body = editing
        ? await jsonRequest(`/api/recurrences/${editing.id}/preview-update`, {
            method: "POST",
            body: JSON.stringify({
              recurrenceVersion: editing.version,
              templateId: form.templateId,
              templateVersion,
              targetProjectId:
                form.mode === "quest" ? form.targetProjectId || null : null,
              targetProjectVersion:
                form.mode === "quest" && form.targetProjectId
                  ? (projects.find(
                      (project) => project.id === form.targetProjectId,
                    )?.version ?? null)
                  : null,
              schedule,
              effectiveFrom: form.effectiveFrom,
            }),
          })
        : await jsonRequest("/api/recurrences/preview", {
            method: "POST",
            body: JSON.stringify({
              mode: form.mode,
              templateId: form.templateId,
              templateVersion,
              targetProjectId:
                form.mode === "quest" ? form.targetProjectId || null : null,
              targetProjectVersion:
                form.mode === "quest" && form.targetProjectId
                  ? (projects.find(
                      (project) => project.id === form.targetProjectId,
                    )?.version ?? null)
                  : null,
              schedule,
              evaluationDate: deviceDate(),
              count: 20,
              horizonDays: 90,
            }),
          });
      setPreview(body as unknown as Preview);
      setSeriesRequestId(newId());
      setStatus(
        editing
          ? "Series update reviewed. Confirm to save it."
          : "Preview ready. Confirm to create the schedule.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not preview this schedule.",
      );
      setStatus("Review failed.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmSeries() {
    if (!preview) return;
    const requestId = seriesRequestId ?? newId();
    setBusy(true);
    setError("");
    const schedule = scheduleFromForm(form);
    const targetProjectId =
      form.mode === "quest" ? form.targetProjectId || null : null;
    const targetProjectVersion = targetProjectId
      ? (projects.find((project) => project.id === targetProjectId)?.version ??
        null)
      : null;
    const templateVersion = templates.find(
      (template) => template.id === form.templateId,
    )?.version;
    try {
      const body = editing
        ? await jsonRequest(`/api/recurrences/${editing.id}/update`, {
            method: "POST",
            body: JSON.stringify({
              requestId,
              previewFingerprint: preview.fingerprint,
              recurrenceVersion: editing.version,
              templateId: form.templateId,
              templateVersion,
              targetProjectId,
              targetProjectVersion,
              schedule,
              effectiveFrom: form.effectiveFrom,
            }),
          })
        : await jsonRequest("/api/recurrences", {
            method: "POST",
            body: JSON.stringify({
              requestId,
              previewFingerprint: preview.fingerprint,
              mode: form.mode,
              templateId: form.templateId,
              templateVersion,
              targetProjectId,
              targetProjectVersion,
              schedule,
            }),
          });
      const recurrence = body.recurrence as Recurrence | undefined;
      setPreview(null);
      setSeriesRequestId(null);
      setEditing(null);
      if (recurrence) {
        setRecurrences((current) => [
          recurrence,
          ...current.filter((item) => item.id !== recurrence.id),
        ]);
        await loadHistory(recurrence.id);
      } else {
        await loadRecurrences();
      }
      setStatus(
        body.replayed
          ? "The exact reviewed request was replayed safely."
          : "Recurrence saved.",
      );
    } catch (reason) {
      const statusCode = (reason as { status?: number })?.status;
      setError(
        statusCode === 409
          ? "This review is stale or conflicted. Preview again before confirming."
          : reason instanceof Error
            ? reason.message
            : "Could not save this schedule.",
      );
      if (statusCode === 409) {
        setPreview(null);
        setSeriesRequestId(null);
      }
      setStatus("Save needs review.");
    } finally {
      setBusy(false);
    }
  }

  async function previewAction(row: DateRow, kind: ActionState["action"]) {
    setBusy(true);
    setError("");
    try {
      if (!selected) return;
      const body =
        kind === "materialize"
          ? await jsonRequest(
              `/api/recurrences/${selected.recurrence.id}/occurrences/${encodeURIComponent(row.occurrenceKey)}/preview`,
            )
          : await jsonRequest(
              `/api/recurrences/${selected.recurrence.id}/occurrences/${encodeURIComponent(row.occurrenceKey)}/preview`,
              {
                method: "POST",
                body: JSON.stringify({
                  action: kind,
                  effectiveScheduledOn: row.effectiveScheduledOn,
                  reason: "Reviewed in Momentum",
                }),
              },
            );
      setAction({
        key: row.occurrenceKey,
        requestId: newId(),
        action: kind,
        originalScheduledOn: row.originalScheduledOn,
        currentDueOn: row.effectiveDueOn,
        effectiveScheduledOn: row.effectiveScheduledOn,
        reason: "Reviewed in Momentum",
        preview: body as unknown as Preview,
      });
      setStatus("Occurrence action preview ready. Confirm to apply it.");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not preview this occurrence.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmAction() {
    if (!selected || !action?.preview) return;
    setBusy(true);
    setError("");
    const body = {
      requestId: action.requestId,
      recurrenceVersion:
        action.preview.recurrenceVersion ?? selected.recurrence.version,
      occurrenceKey: action.key,
      occurrenceVersion: action.preview.occurrenceVersion ?? null,
      previewFingerprint: action.preview.fingerprint,
    } as Record<string, unknown>;
    let endpoint = `/api/recurrences/${selected.recurrence.id}/occurrences`;
    if (action.action === "skip") {
      endpoint += `/${encodeURIComponent(action.key)}/skip`;
      body.reason = action.reason.trim();
    } else if (action.action === "reschedule") {
      endpoint += `/${encodeURIComponent(action.key)}/reschedule`;
      body.effectiveScheduledOn = action.effectiveScheduledOn;
      body.instanceVersion = action.preview.instanceVersion ?? null;
    } else {
      body.occurrenceKey = action.key;
    }
    try {
      await jsonRequest(endpoint, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setAction(null);
      await loadHistory(selected.recurrence.id);
      setStatus(
        action.action === "materialize"
          ? "One reviewed date was materialized."
          : `Date ${action.action}d.`,
      );
    } catch (reason) {
      const statusCode = (reason as { status?: number })?.status;
      setError(
        statusCode === 409
          ? "This occurrence changed. Get a new preview before retrying."
          : reason instanceof Error
            ? reason.message
            : "Could not apply this occurrence action.",
      );
      if (statusCode === 409) {
        setAction((current) =>
          current ? { ...current, preview: null, requestId: "" } : current,
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function loadMoreHistory() {
    if (!selected?.continuation?.nextCursor) return;
    await loadHistory(selected.recurrence.id, selected.continuation.nextCursor);
  }

  const actionableDates = selected?.dates ?? [];
  const savedOccurrences = selected?.occurrences ?? [];

  return (
    <main className="workspace-shell recurrence-shell">
      <header className="workspace-heading recurrence-heading">
        <div>
          <p className="eyebrow">Task planning</p>
          <h1 tabIndex={-1}>Recurrence</h1>
          <p className="workspace-subtitle">
            Preview dates from a template, then choose which ones to create.
          </p>
        </div>
        <div className="workspace-actions">
          <Link className="secondary-button" href="/tasks">
            Back to {workspaceLabels.tasks}
          </Link>
          <button
            className="primary-button"
            type="button"
            onClick={() => beginCreate("quest")}
          >
            New recurrence
          </button>
        </div>
      </header>

      <p className="sr-only" aria-live="polite">
        {status}
      </p>
      {error && (
        <p className="workspace-notice" role="alert">
          {error}
        </p>
      )}
      {unavailable && (
        <section
          className="workspace-panel recurrence-unavailable"
          aria-labelledby="recurrence-unavailable-title"
        >
          <h2 id="recurrence-unavailable-title">Recurrence unavailable</h2>
          <p>Saved schedules couldn’t load. Try again in a moment.</p>
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              setError("");
              void loadRecurrences();
            }}
          >
            Retry
          </button>
        </section>
      )}

      <div className="recurrence-layout">
        <section
          className="workspace-panel recurrence-list-panel"
          aria-labelledby="recurrence-list-title"
        >
          <div className="recurrence-section-heading">
            <div>
              <p className="eyebrow">Saved schedules</p>
              <h2 id="recurrence-list-title">Your routines</h2>
            </div>
            <span className="workspace-state">{recurrences.length}</span>
          </div>
          {recurrences.length === 0 ? (
            <div className="muted">
              <p>No schedules yet. Start with a reviewed template.</p>
              <Link className="secondary-button" href="/tasks">
                Browse templates
              </Link>
            </div>
          ) : (
            <ul className="recurrence-list">
              {recurrences.map((recurrence) => (
                <li key={recurrence.id}>
                  <button
                    className={`recurrence-list-item ${selected?.recurrence.id === recurrence.id ? "selected" : ""}`}
                    type="button"
                    onClick={() => void loadHistory(recurrence.id)}
                  >
                    <strong>
                      {templateLabel(
                        recurrence.mode,
                        recurrence.templateId,
                        projectTemplates,
                        questTemplates,
                      )}
                    </strong>
                    <span>
                      {recurrence.mode === "project"
                        ? "Project sequence"
                        : recurrence.targetProjectId
                          ? "Task in project"
                          : "Standalone task"}
                    </span>
                    <span>{readableSchedule(recurrence.schedule)}</span>
                    <span className="workspace-state">{recurrence.state}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="recurrence-create-links">
            <button
              className="secondary-button"
              type="button"
              onClick={() => beginCreate("project")}
              disabled={!projectTemplates.length}
            >
              Project routine
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => beginCreate("quest")}
              disabled={!questTemplates.length}
            >
              Task routine
            </button>
          </div>
          <div className="workspace-panel recurrence-overdue-panel">
            <div className="recurrence-section-heading">
              <h3>Overdue across routines</h3>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void loadOverdue()}
                disabled={overdueBusy || recurrences.length === 0}
              >
                {overdueBusy ? "Checking…" : "View overdue occurrences"}
              </button>
            </div>
            {overdue.length > 0 && (
              <ul>
                {overdue.map((result) => (
                  <li key={result.recurrence.id}>
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => void loadHistory(result.recurrence.id)}
                    >
                      {templateLabel(
                        result.recurrence.mode,
                        result.recurrence.templateId,
                        projectTemplates,
                        questTemplates,
                      )}
                    </button>
                    <span>
                      {result.dates.length} missed · latest{" "}
                      {readableDate(result.dates[0]?.effectiveDueOn)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {overdue.length === 0 && !overdueBusy && (
              <p className="muted">No overdue occurrences loaded.</p>
            )}
          </div>
        </section>

        {(formOpen || editing) && (
          <section
            className="workspace-panel recurrence-form-panel"
            aria-labelledby="recurrence-form-title"
          >
            <div className="recurrence-section-heading">
              <div>
                <p className="eyebrow">
                  {editing ? "Reviewed series edit" : "Setup"}
                </p>
                <h2 id="recurrence-form-title">
                  {editing ? "Edit recurrence" : "Plan a routine"}
                </h2>
              </div>
              {editing && (
                <button
                  className="text-button"
                  type="button"
                  onClick={() => {
                    setEditing(null);
                    setPreview(null);
                    setFormOpen(false);
                  }}
                >
                  Cancel edit
                </button>
              )}
            </div>
            <form
              className="recurrence-form"
              onSubmit={(event) => void reviewSeries(event)}
            >
              <label>
                Routine type
                <select
                  value={form.mode}
                  onChange={(event) => {
                    const mode = event.target.value as Mode;
                    setForm((current) => ({
                      ...current,
                      mode,
                      templateId:
                        mode === "project"
                          ? (projectTemplates[0]?.id ?? "")
                          : (questTemplates[0]?.id ?? ""),
                      targetProjectId: "",
                    }));
                    setPreview(null);
                  }}
                >
                  <option value="quest">Quest template</option>
                  <option value="project">Project template</option>
                </select>
              </label>
              <label>
                Template
                <select
                  required
                  value={form.templateId}
                  onChange={(event) => {
                    setForm((current) => ({
                      ...current,
                      templateId: event.target.value,
                    }));
                    setPreview(null);
                  }}
                >
                  {templates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {form.mode === "project"
                        ? (template as ProjectTemplate).name
                        : (template as QuestTemplate).title}{" "}
                      · v{template.version}
                    </option>
                  ))}
                </select>
              </label>
              {form.mode === "quest" && (
                <label>
                  Target project (optional)
                  <select
                    value={form.targetProjectId}
                    onChange={(event) => {
                      setForm((current) => ({
                        ...current,
                        targetProjectId: event.target.value,
                      }));
                      setPreview(null);
                    }}
                  >
                    <option value="">Standalone task</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name} · v{project.version}
                      </option>
                    ))}
                  </select>
                  <span className="workspace-form-note">
                    The project version is pinned in the reviewed request.
                  </span>
                </label>
              )}
              <label>
                Device timezone
                <input
                  aria-label="IANA timezone"
                  value={form.timezone}
                  onChange={(event) => {
                    setForm((current) => ({
                      ...current,
                      timezone: event.target.value,
                    }));
                    setPreview(null);
                  }}
                  placeholder="America/New_York"
                  required
                />
              </label>
              <div className="recurrence-form-grid">
                <label>
                  Starts
                  <input
                    type="date"
                    value={form.startDate}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        startDate: event.target.value,
                        effectiveFrom:
                          current.effectiveFrom || event.target.value,
                      }))
                    }
                    required
                  />
                </label>
                <label>
                  Ends (optional)
                  <input
                    type="date"
                    value={form.endDate}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        endDate: event.target.value,
                      }))
                    }
                  />
                </label>
              </div>
              <div className="recurrence-form-grid">
                <label>
                  Frequency
                  <select
                    value={form.frequency}
                    onChange={(event) => {
                      setForm((current) => ({
                        ...current,
                        frequency: event.target.value as Frequency,
                      }));
                      setPreview(null);
                    }}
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
                    value={form.interval}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        interval: Number(event.target.value),
                      }))
                    }
                  />
                </label>
              </div>
              {form.frequency === "weekly" && (
                <fieldset className="recurrence-weekdays">
                  <legend>Weekdays</legend>
                  <div>
                    {weekdays.map((weekday) => (
                      <label key={weekday.value}>
                        <input
                          type="checkbox"
                          checked={form.weekdays.includes(weekday.value)}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              weekdays: event.target.checked
                                ? [...current.weekdays, weekday.value]
                                : current.weekdays.filter(
                                    (value) => value !== weekday.value,
                                  ),
                            }))
                          }
                        />
                        {weekday.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              {form.frequency === "monthly" && (
                <label>
                  Day of month
                  <select
                    value={form.monthDay}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        monthDay: event.target.value,
                      }))
                    }
                  >
                    <option value="last">Last day</option>
                    {Array.from({ length: 31 }, (_, index) => (
                      <option key={index + 1} value={index + 1}>
                        {index + 1}
                      </option>
                    ))}
                  </select>
                  <span className="workspace-form-note">
                    Dates such as 31 resolve to the last valid day of shorter
                    months.
                  </span>
                </label>
              )}
              <label>
                Due offset (days)
                <input
                  type="number"
                  min="0"
                  max="365"
                  value={form.dueOffsetDays}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      dueOffsetDays: Number(event.target.value),
                    }))
                  }
                />
              </label>
              {editing && (
                <label>
                  Effective from
                  <input
                    type="date"
                    value={form.effectiveFrom}
                    onChange={(event) =>
                      setForm((current) => ({
                        ...current,
                        effectiveFrom: event.target.value,
                      }))
                    }
                    required
                  />
                  <span className="workspace-form-note">
                    Earlier materialized and skipped dates remain unchanged.
                  </span>
                </label>
              )}
              <div className="workspace-actions">
                <button
                  className="primary-button"
                  type="submit"
                  disabled={busy || !form.templateId}
                >
                  {busy ? "Reviewing…" : "Preview dates"}
                </button>
                {preview && (
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void confirmSeries()}
                  >
                    Confirm {editing ? "series edit" : "recurrence"}
                  </button>
                )}
              </div>
            </form>
            {preview && (
              <div className="recurrence-preview" aria-live="polite">
                <h3>Reviewed date preview</h3>
                <p>
                  {editing
                    ? "This update changes only dates from the effective date forward."
                    : "Nothing is saved until you confirm this exact preview."}
                </p>
                <ol>
                  {(preview.occurrences ?? []).slice(0, 8).map((row) => (
                    <li key={row.occurrenceKey}>
                      <span>{row.originalScheduledOn}</span>
                      <span>due {row.effectiveDueOn}</span>
                      {row.missed && (
                        <span className="recurrence-timing missed">missed</span>
                      )}
                    </li>
                  ))}
                </ol>
                <code>
                  Preview fingerprint: {preview.fingerprint.slice(0, 12)}…
                </code>
              </div>
            )}
          </section>
        )}

        <section
          className="workspace-panel recurrence-history-panel"
          aria-labelledby="recurrence-history-title"
        >
          <div className="recurrence-section-heading">
            <div>
              <p className="eyebrow">Dates & history</p>
              <h2 id="recurrence-history-title">
                {selected
                  ? templateLabel(
                      selected.recurrence.mode,
                      selected.recurrence.templateId,
                      projectTemplates,
                      questTemplates,
                    )
                  : "Select a routine"}
              </h2>
            </div>
            {selected && (
              <button
                className="secondary-button"
                type="button"
                onClick={() => beginEdit(selected.recurrence)}
              >
                Edit series
              </button>
            )}
          </div>
          {!selected ? (
            <p className="muted">
              Choose a saved routine to preview one date, materialize it, skip
              it, or reschedule it.
            </p>
          ) : (
            <>
              <p className="recurrence-meta">
                {readableSchedule(selected.recurrence.schedule)} ·{" "}
                {selected.recurrence.schedule.timezone} · starts{" "}
                {readableDate(selected.recurrence.schedule.startDate)}
              </p>
              {actionableDates[0] && (
                <p className="recurrence-meta">
                  Next date:{" "}
                  {readableDate(actionableDates[0].effectiveScheduledOn)}
                </p>
              )}
              {actionableDates.length > 0 && (
                <section
                  className="recurrence-upcoming"
                  aria-labelledby="recurrence-upcoming-title"
                >
                  <h3 id="recurrence-upcoming-title">Next three occurrences</h3>
                  <ol>
                    {actionableDates.slice(0, 3).map((row) => (
                      <li key={row.occurrenceKey}>
                        <time dateTime={row.effectiveScheduledOn}>
                          {readableDate(row.effectiveScheduledOn)}
                        </time>
                        <span>due {readableDate(row.effectiveDueOn)}</span>
                        {selected.recurrence.schedule.timezone !==
                          Intl.DateTimeFormat().resolvedOptions().timeZone && (
                          <span className="workspace-form-note">
                            Local:{" "}
                            {new Intl.DateTimeFormat(undefined, {
                              dateStyle: "medium",
                              timeZone:
                                Intl.DateTimeFormat().resolvedOptions()
                                  .timeZone,
                            }).format(
                              new Date(`${row.effectiveScheduledOn}T00:00:00Z`),
                            )}
                          </span>
                        )}
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              <div className="recurrence-dates">
                <h3>Actionable dates</h3>
                {actionableDates.length === 0 ? (
                  <p className="muted">
                    No pending dates in the review window.
                  </p>
                ) : (
                  actionableDates.map((row) => (
                    <article
                      className="recurrence-date-card"
                      key={row.occurrenceKey}
                    >
                      <div>
                        <strong>{row.effectiveScheduledOn}</strong>
                        {row.originalScheduledOn !==
                          row.effectiveScheduledOn && (
                          <span>Originally {row.originalScheduledOn}</span>
                        )}
                        <span>Due {row.effectiveDueOn}</span>
                        <span className={`recurrence-timing ${row.timing}`}>
                          {readableTiming(row.timing)}
                        </span>
                      </div>
                      <div className="workspace-actions">
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={busy}
                          onClick={() => void previewAction(row, "materialize")}
                        >
                          Review date
                        </button>
                        <button
                          className="text-button"
                          type="button"
                          disabled={busy}
                          onClick={() => void previewAction(row, "skip")}
                        >
                          Skip
                        </button>
                        <button
                          className="text-button"
                          type="button"
                          disabled={busy}
                          onClick={() => void previewAction(row, "reschedule")}
                        >
                          Reschedule
                        </button>
                      </div>
                    </article>
                  ))
                )}
              </div>
              <div className="recurrence-history">
                <h3>Saved history</h3>
                {savedOccurrences.length === 0 ? (
                  <p className="muted">
                    No materialized or skipped occurrences yet.
                  </p>
                ) : (
                  <ul>
                    {savedOccurrences.map((row) => (
                      <li key={row.id}>
                        <span>
                          {row.originalScheduledOn} → {row.effectiveScheduledOn}
                        </span>
                        <span className="workspace-state">
                          {readableOccurrenceState(row)}
                        </span>
                        {row.state !== "skipped" && (
                          <button
                            className="text-button"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void previewAction(row, "reschedule")
                            }
                          >
                            Reschedule
                          </button>
                        )}
                        {row.instanceProjectId && (
                          <Link href={projectHref(row.instanceProjectId)}>
                            Open project
                          </Link>
                        )}
                        {row.instanceQuestId && (
                          <Link href={taskHref(row.instanceQuestId)}>
                            Open task
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {selected.continuation?.nextCursor && (
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void loadMoreHistory()}
                  >
                    Load more history
                  </button>
                )}
              </div>
              <div className="recurrence-history">
                <h3>Event trail</h3>
                {selected.events.length === 0 ? (
                  <p className="muted">No events yet.</p>
                ) : (
                  <ul>
                    {selected.events.map((event) => (
                      <li key={event.id}>
                        <span>{readableEvent(event.eventType)}</span>
                        <span>{event.originalScheduledOn ?? "Series"}</span>
                        <time dateTime={event.createdAt}>
                          {new Date(event.createdAt).toLocaleDateString()}
                        </time>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {action && (
        <div
          className="recurrence-action-drawer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="occurrence-action-title"
        >
          <div className="recurrence-action-card">
            <div className="recurrence-section-heading">
              <div>
                <p className="eyebrow">One date</p>
                <h2 id="occurrence-action-title">
                  {action.action === "materialize"
                    ? "Review this date"
                    : `Review ${action.action}`}
                </h2>
              </div>
              <button
                className="text-button"
                type="button"
                onClick={() => setAction(null)}
              >
                Close
              </button>
            </div>
            <p>
              {readableDate(action.originalScheduledOn)} · due{" "}
              {readableDate(action.currentDueOn)}
            </p>
            {action.preview && (
              <p className="workspace-form-note">
                Reviewed date:{" "}
                {readableDate(
                  action.preview.proposedEffectiveScheduledOn ??
                    action.preview.effectiveScheduledOn,
                )}{" "}
                · due{" "}
                {readableDate(
                  action.preview.proposedEffectiveDueOn ??
                    action.preview.effectiveDueOn,
                )}
              </p>
            )}
            {action.action === "reschedule" && (
              <label>
                New scheduled date
                <input
                  type="date"
                  value={action.effectiveScheduledOn}
                  onChange={(event) =>
                    setAction((current) =>
                      current
                        ? {
                            ...current,
                            effectiveScheduledOn: event.target.value,
                            preview: null,
                          }
                        : current,
                    )
                  }
                />
              </label>
            )}
            {action.action === "skip" && (
              <label>
                Reason
                <textarea
                  rows={3}
                  value={action.reason}
                  onChange={(event) =>
                    setAction((current) =>
                      current
                        ? {
                            ...current,
                            reason: event.target.value,
                            preview: null,
                          }
                        : current,
                    )
                  }
                />
              </label>
            )}
            {action.action === "materialize" && (
              <p className="workspace-form-note">
                This creates exactly one canonical project or quest from the
                pinned template.
              </p>
            )}
            <div className="workspace-actions">
              <button
                className="primary-button"
                type="button"
                disabled={busy || !action.preview}
                onClick={() => void confirmAction()}
              >
                {action.action === "materialize"
                  ? "Confirm create"
                  : `Confirm ${action.action}`}
              </button>
              {action.action !== "materialize" && (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void previewAction(
                      {
                        occurrenceKey: action.key,
                        originalScheduledOn: action.originalScheduledOn,
                        effectiveScheduledOn: action.effectiveScheduledOn,
                        effectiveDueOn: action.currentDueOn,
                        timing: "upcoming",
                      },
                      action.action,
                    )
                  }
                >
                  Get new preview
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
