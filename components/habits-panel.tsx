"use client";

import {
  Archive,
  Check,
  ChevronDown,
  Pencil,
  Plus,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";
import {
  getOfflineWorkspaceClient,
  type OfflineOutboxEntry,
  type OfflineWorkspaceRecord,
} from "../lib/offline-workspace-client";
import { currentWorkspaceWeek, localCivilDate } from "../lib/weekly-shortlist";
import { workspaceWrite } from "./workspace-form";

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DISCLOSURE_KEY = "momentum.hideout.habits.open";
const DISCLOSURE_EVENT = "momentum:habits-disclosure-change";

function subscribeDisclosure(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(DISCLOSURE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(DISCLOSURE_EVENT, listener);
  };
}

function disclosureSnapshot() {
  try {
    return localStorage.getItem(DISCLOSURE_KEY) !== "false";
  } catch {
    return true;
  }
}

function disclosureServerSnapshot() {
  return true;
}

type Weekday = (typeof WEEKDAYS)[number];
type CheckIn = {
  id: string;
  date: string;
  completed: boolean;
  version: number;
  pending?: boolean;
  conflict?: boolean;
};
type Habit = {
  id: string;
  title: string;
  weekdays: Weekday[];
  state: "active" | "archived";
  archivedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  checkIns: CheckIn[];
};
type HabitWeek = {
  weekStart: string;
  weekEnd: string;
  today: string;
  habits: Habit[];
};
type HabitDraft = {
  id?: string;
  version?: number;
  title: string;
  weekdays: Weekday[];
};
type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function addDays(value: string, days: number) {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function weekDates(weekStart: string) {
  return Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
}

function dateLabel(value: string, options: Intl.DateTimeFormatOptions = {}) {
  const date = new Date(`${value}T00:00:00Z`);
  return new Intl.DateTimeFormat("en", {
    timeZone: "UTC",
    ...options,
  }).format(date);
}

function formatWeek(start: string, end: string) {
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).formatRange(startDate, endDate);
}

function weekdays(value: unknown): Weekday[] {
  if (!Array.isArray(value)) return [...WEEKDAYS];
  const chosen = new Set(
    value.filter(
      (day): day is Weekday =>
        typeof day === "string" &&
        (WEEKDAYS as readonly string[]).includes(day),
    ),
  );
  return WEEKDAYS.filter((day) => chosen.has(day));
}

function mapApiHabitWeek(value: unknown): HabitWeek | null {
  if (!isRecord(value) || !Array.isArray(value.habits)) return null;
  const weekStart = typeof value.weekStart === "string" ? value.weekStart : "";
  const weekEnd = typeof value.weekEnd === "string" ? value.weekEnd : "";
  const today = typeof value.today === "string" ? value.today : "";
  if (!weekStart || !weekEnd || !today) return null;
  return {
    weekStart,
    weekEnd,
    today,
    habits: value.habits.flatMap((raw): Habit[] => {
      if (!isRecord(raw) || typeof raw.id !== "string") return [];
      const checkIns = Array.isArray(raw.checkIns)
        ? raw.checkIns.flatMap((entry): CheckIn[] => {
            if (!isRecord(entry) || typeof entry.id !== "string") return [];
            return [
              {
                id: entry.id,
                date: typeof entry.date === "string" ? entry.date : "",
                completed: entry.completed === true,
                version: typeof entry.version === "number" ? entry.version : 1,
              },
            ];
          })
        : [];
      return [
        {
          id: raw.id,
          title: typeof raw.title === "string" ? raw.title : "Untitled habit",
          weekdays: weekdays(raw.weekdays),
          state: raw.state === "archived" ? "archived" : "active",
          archivedAt:
            typeof raw.archivedAt === "string" ? raw.archivedAt : null,
          version: typeof raw.version === "number" ? raw.version : 1,
          createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
          updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
          checkIns,
        },
      ];
    }),
  };
}

function mapOfflineRecords(
  records: OfflineWorkspaceRecord[],
  outbox: OfflineOutboxEntry[],
): HabitWeek {
  const weekStart = currentWorkspaceWeek();
  const weekEnd = addDays(weekStart, 6);
  const today = localCivilDate("America/New_York");
  const recordData = (record: OfflineWorkspaceRecord) =>
    isRecord(record.payload) ? record.payload : {};
  const rows = records.filter((record) => record.kind === "habit");
  const checkIns = records
    .filter((record) => record.kind === "habit_check_in")
    .map((record) => ({ record, data: recordData(record) }));
  const habits: Habit[] = rows.map((record) => {
    const data = recordData(record);
    const currentCheckIns = checkIns
      .filter(
        ({ data: entry }) =>
          entry.habitId === record.id &&
          typeof entry.checkInDate === "string" &&
          entry.checkInDate >= weekStart &&
          entry.checkInDate <= weekEnd,
      )
      .map(({ record: checkRecord, data: entry }): CheckIn => ({
        id: checkRecord.id,
        date: String(entry.checkInDate),
        completed: entry.completed === true,
        version: checkRecord.version,
        pending: checkRecord.optimistic === true,
      }));
    return {
      id: record.id,
      title: typeof data.title === "string" ? data.title : "Untitled habit",
      weekdays: weekdays(data.weekdays),
      state:
        data.state === "archived" || data.archivedAt ? "archived" : "active",
      archivedAt: typeof data.archivedAt === "string" ? data.archivedAt : null,
      version: record.version,
      createdAt: typeof data.createdAt === "string" ? data.createdAt : "",
      updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : "",
      checkIns: currentCheckIns,
    };
  });

  for (const operation of outbox) {
    if (operation.kind !== "habit_check_in") continue;
    const base = isRecord(operation.base) ? operation.base : {};
    const changes = isRecord(operation.changes) ? operation.changes : {};
    const habitId =
      typeof changes.habitId === "string"
        ? changes.habitId
        : typeof base.habitId === "string"
          ? base.habitId
          : "";
    const date =
      typeof changes.checkInDate === "string"
        ? changes.checkInDate
        : typeof base.checkInDate === "string"
          ? base.checkInDate
          : "";
    const habit = habits.find((item) => item.id === habitId);
    if (!habit || date < weekStart || date > weekEnd) continue;
    const existing = habit.checkIns.find((item) => item.id === operation.id);
    const completed =
      typeof changes.completed === "boolean"
        ? changes.completed
        : (existing?.completed ?? false);
    const projected: CheckIn = {
      id: operation.id,
      date,
      completed,
      version: Math.max(operation.baseVersion, existing?.version ?? 0),
      pending:
        operation.status !== "conflict" && operation.status !== "blocked",
      conflict:
        operation.status === "conflict" || operation.status === "blocked",
    };
    if (existing) {
      Object.assign(existing, projected);
    } else {
      habit.checkIns.push(projected);
    }
  }

  return {
    weekStart,
    weekEnd,
    today,
    habits: habits.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.id.localeCompare(right.id),
    ),
  };
}

function mergePendingOperations(week: HabitWeek, outbox: OfflineOutboxEntry[]) {
  const habits = week.habits.map((habit) => ({
    ...habit,
    checkIns: habit.checkIns.map((checkIn) => ({ ...checkIn })),
  }));
  for (const operation of outbox) {
    if (operation.kind !== "habit_check_in") continue;
    const base = isRecord(operation.base) ? operation.base : {};
    const changes = isRecord(operation.changes) ? operation.changes : {};
    const habitId =
      typeof changes.habitId === "string"
        ? changes.habitId
        : typeof base.habitId === "string"
          ? base.habitId
          : "";
    const date =
      typeof changes.checkInDate === "string"
        ? changes.checkInDate
        : typeof base.checkInDate === "string"
          ? base.checkInDate
          : "";
    const habit = habits.find((item) => item.id === habitId);
    if (!habit || date < week.weekStart || date > week.weekEnd) continue;
    const existing = habit.checkIns.find((item) => item.id === operation.id);
    const projected: CheckIn = {
      id: operation.id,
      date,
      completed:
        typeof changes.completed === "boolean"
          ? changes.completed
          : (existing?.completed ?? false),
      version: Math.max(operation.baseVersion, existing?.version ?? 0),
      pending:
        operation.status !== "conflict" && operation.status !== "blocked",
      conflict:
        operation.status === "conflict" || operation.status === "blocked",
    };
    if (existing) Object.assign(existing, projected);
    else habit.checkIns.push(projected);
  }
  return { ...week, habits };
}

export function HabitsPanel() {
  const [week, setWeek] = useState<HabitWeek | null>(null);
  const expanded = useSyncExternalStore(
    subscribeDisclosure,
    disclosureSnapshot,
    disclosureServerSnapshot,
  );
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<HabitDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyCheckIns, setBusyCheckIns] = useState<Set<string>>(new Set());
  const client = getOfflineWorkspaceClient();
  const days = weekDates(week?.weekStart ?? currentWorkspaceWeek());
  const today = week?.today ?? localCivilDate("America/New_York");
  const active = week?.habits.filter((habit) => habit.state === "active") ?? [];
  const archived =
    week?.habits.filter((habit) => habit.state === "archived") ?? [];

  const readCache = useCallback(async () => {
    const [records, outbox] = await Promise.all([
      client.listRecords(undefined, true),
      client.listOutbox(),
    ]);
    return mapOfflineRecords(records, outbox);
  }, [client]);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/habits?archived=true", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Habits could not be loaded.");
      const body = await response.json();
      const fresh = mapApiHabitWeek(body);
      if (!fresh) throw new Error("Momentum returned invalid habit data.");
      const outbox = await client.listOutbox().catch(() => []);
      setWeek(mergePendingOperations(fresh, outbox));
      setOffline(false);
      setError("");
    } catch {
      try {
        const cached = await readCache();
        setWeek(cached);
        setOffline(true);
        setError(
          cached.habits.length
            ? ""
            : "Connect once to load or create habits on this device.",
        );
      } catch {
        setError("Habits are unavailable. Reconnect and try again.");
      }
    } finally {
      setLoading(false);
    }
  }, [client, readCache]);

  useEffect(() => {
    const unsubscribe = client.subscribe((event) => {
      if (event.type === "sync") void refresh();
      if (event.type === "state") setOffline(!event.state.online);
    });
    const onWake = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    document.addEventListener("visibilitychange", onWake);
    void client.start().then(refresh).catch(refresh);
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      document.removeEventListener("visibilitychange", onWake);
      unsubscribe();
    };
  }, [client, refresh]);

  function setDisclosureOpen(value: boolean) {
    try {
      localStorage.setItem(DISCLOSURE_KEY, String(value));
    } catch {
      // The tracker still works when this browser cannot persist preferences.
    }
    window.dispatchEvent(new Event(DISCLOSURE_EVENT));
  }

  function startCreate() {
    setNotice("");
    setError("");
    setDraft({ title: "", weekdays: [...WEEKDAYS] });
  }

  function startEdit(habit: Habit) {
    setNotice("");
    setError("");
    setDraft({
      id: habit.id,
      version: habit.version,
      title: habit.title,
      weekdays: [...habit.weekdays],
    });
  }

  async function saveHabit(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if (offline) throw new Error("Connect to Momentum to manage habits.");
      if (draft.id) {
        await workspaceWrite(`/api/habits/${draft.id}`, "PATCH", {
          version: draft.version,
          title: draft.title,
          weekdays: draft.weekdays,
        });
        setNotice(`Updated “${draft.title.trim()}”.`);
      } else {
        await workspaceWrite("/api/habits", "POST", {
          requestId: createBrowserRequestId(),
          title: draft.title,
          weekdays: draft.weekdays,
        });
        setNotice(`Added “${draft.title.trim()}”.`);
      }
      setDraft(null);
      await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save this habit.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function changeArchive(habit: Habit, action: "archive" | "restore") {
    if (saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if (offline) throw new Error("Connect to Momentum to manage habits.");
      await workspaceWrite(`/api/habits/${habit.id}`, "PATCH", {
        version: habit.version,
        action,
      });
      setNotice(
        action === "archive"
          ? `Archived “${habit.title}”.`
          : `Restored “${habit.title}”.`,
      );
      if (draft?.id === habit.id) setDraft(null);
      await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not update this habit.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function toggleCheckIn(habit: Habit, date: string) {
    const key = `${habit.id}:${date}`;
    if (busyCheckIns.has(key)) return;
    const current = habit.checkIns.find((item) => item.date === date);
    if (current?.pending || current?.conflict) return;
    const completed = !(current?.completed ?? false);
    const id = current?.id ?? crypto.randomUUID();
    const action = current ? "update" : "create";
    setBusyCheckIns((previous) => new Set(previous).add(key));
    setError("");
    setNotice("");
    try {
      await client.enqueueMutation({
        kind: "habit_check_in",
        id,
        action,
        baseVersion: current?.version ?? 0,
        base: current
          ? {
              habitId: habit.id,
              checkInDate: date,
              completed: current.completed,
            }
          : {},
        changes: {
          habitId: habit.id,
          checkInDate: date,
          completed,
        },
      });
      setWeek((previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          habits: previous.habits.map((item) =>
            item.id !== habit.id
              ? item
              : {
                  ...item,
                  checkIns: [
                    ...item.checkIns.filter((entry) => entry.date !== date),
                    {
                      id,
                      date,
                      completed,
                      version: current?.version ?? 1,
                      pending: true,
                    },
                  ],
                },
          ),
        };
      });
      setNotice(
        offline
          ? "Saved on this device. It will sync when Momentum reconnects."
          : completed
            ? "Habit check-in saved."
            : "Habit check-in undone.",
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not save this check-in.",
      );
      await refresh();
    } finally {
      setBusyCheckIns((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    }
  }

  const weekText = week
    ? formatWeek(week.weekStart, week.weekEnd)
    : "This week";

  return (
    <details
      className="hideout-habits"
      open={expanded}
      onToggle={(event) => setDisclosureOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronDown size={18} aria-hidden="true" />
        <h2>Habits</h2>
      </summary>
      <div className="hideout-habits-content">
        <div className="hideout-habits-toolbar">
          <p>{weekText}</p>
          <button
            type="button"
            className="secondary-button"
            onClick={startCreate}
            disabled={offline}
          >
            <Plus size={16} aria-hidden="true" />
            Add habit
          </button>
        </div>
        {offline && (
          <p className="hideout-habits-sync" role="status">
            Offline. Check-ins are saved on this device and will sync after
            reconnecting.
          </p>
        )}
        {error && (
          <p className="hideout-habits-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="hideout-habits-notice" role="status">
            {notice}
          </p>
        )}
        {loading && !week && <p role="status">Loading habits…</p>}
        {week && active.length === 0 && !draft && (
          <p className="hideout-habits-empty">
            No active habits yet. Add one to start tracking.
          </p>
        )}
        {active.length > 0 && (
          <div className="hideout-habits-list">
            <div className="hideout-habits-days" aria-hidden="true">
              <span className="hideout-habit-name-label">Habit</span>
              <div className="hideout-habits-days-grid">
                {days.map((date, index) => (
                  <span key={date}>
                    <span>{DAY_NAMES[index]}</span>
                    <small>{dateLabel(date, { day: "numeric" })}</small>
                  </span>
                ))}
              </div>
            </div>
            {active.map((habit) => (
              <article className="hideout-habit" key={habit.id}>
                <div className="hideout-habit-title">
                  <strong>{habit.title}</strong>
                  <div className="hideout-habit-actions">
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => startEdit(habit)}
                      disabled={offline || saving}
                      aria-label={`Edit ${habit.title}`}
                    >
                      <Pencil size={15} aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => void changeArchive(habit, "archive")}
                      disabled={offline || saving}
                      aria-label={`Archive ${habit.title}`}
                    >
                      <Archive size={15} aria-hidden="true" />
                      Archive
                    </button>
                  </div>
                </div>
                <div
                  className="hideout-habit-days"
                  role="group"
                  aria-label={`${habit.title} check-ins for ${weekText}`}
                >
                  {days.map((date, index) => {
                    const dayCode = WEEKDAYS[index];
                    const checkIn = habit.checkIns.find(
                      (entry) => entry.date === date,
                    );
                    const isToday = date === today;
                    const scheduled = habit.weekdays.includes(dayCode);
                    const future = date > today;
                    const isBusy = busyCheckIns.has(`${habit.id}:${date}`);
                    const disabled =
                      (!scheduled && !checkIn?.completed) ||
                      future ||
                      isBusy ||
                      Boolean(checkIn?.pending || checkIn?.conflict);
                    const label = `${habit.title}: ${checkIn?.completed ? "completed" : "not completed"} for ${dateLabel(date, { weekday: "long", month: "long", day: "numeric" })}${!scheduled ? ", not scheduled" : future ? ", future date" : ""}`;
                    return (
                      <button
                        key={date}
                        type="button"
                        className={`hideout-habit-day${checkIn?.completed ? " is-complete" : ""}${isToday ? " is-today" : ""}${checkIn?.pending ? " is-pending" : ""}${checkIn?.conflict ? " has-conflict" : ""}`}
                        aria-label={label}
                        aria-pressed={checkIn?.completed === true}
                        title={label}
                        disabled={disabled}
                        onClick={() => void toggleCheckIn(habit, date)}
                      >
                        <span className="hideout-habit-day-mark">
                          {checkIn?.completed ? (
                            <Check size={15} aria-hidden="true" />
                          ) : null}
                        </span>
                        <span
                          className="hideout-habit-day-date"
                          aria-hidden="true"
                        >
                          {DAY_NAMES[index].slice(0, 1)}{" "}
                          {dateLabel(date, { day: "numeric" })}
                        </span>
                        {checkIn?.pending && (
                          <span className="sr-only">Waiting to sync</span>
                        )}
                        {checkIn?.conflict && (
                          <span className="sr-only">Needs sync review</span>
                        )}
                      </button>
                    );
                  })}
                </div>
                {habit.checkIns.some(
                  (item) => item.pending || item.conflict,
                ) && (
                  <p className="hideout-habit-sync" role="status">
                    {habit.checkIns.some((item) => item.conflict) ? (
                      <>
                        A check-in needs review in{" "}
                        <Link href="/settings#sync">Settings → Sync</Link>.
                      </>
                    ) : (
                      "Check-in waiting to sync."
                    )}
                  </p>
                )}
              </article>
            ))}
          </div>
        )}
        {draft && (
          <form
            className="hideout-habit-form"
            onSubmit={(event) => void saveHabit(event)}
          >
            <h3>{draft.id ? "Edit habit" : "New habit"}</h3>
            <label>
              Habit name
              <input
                autoComplete="off"
                maxLength={160}
                required
                value={draft.title}
                onChange={(event) =>
                  setDraft((current) =>
                    current
                      ? { ...current, title: event.target.value }
                      : current,
                  )
                }
              />
            </label>
            <fieldset>
              <legend>Scheduled days</legend>
              <div className="hideout-habit-schedule">
                {WEEKDAYS.map((day, index) => (
                  <label key={day}>
                    <input
                      type="checkbox"
                      checked={draft.weekdays.includes(day)}
                      onChange={(event) =>
                        setDraft((current) => {
                          if (!current) return current;
                          const selected = new Set(current.weekdays);
                          if (event.target.checked) selected.add(day);
                          else selected.delete(day);
                          return {
                            ...current,
                            weekdays: WEEKDAYS.filter((value) =>
                              selected.has(value),
                            ),
                          };
                        })
                      }
                    />
                    {DAY_NAMES[index]}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="hideout-habit-form-actions">
              <button
                type="submit"
                className="primary-button"
                disabled={
                  saving ||
                  offline ||
                  !draft.title.trim() ||
                  draft.weekdays.length === 0
                }
              >
                {saving
                  ? "Saving…"
                  : draft.id
                    ? "Save changes"
                    : "Create habit"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setDraft(null)}
                disabled={saving}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {archived.length > 0 && (
          <details className="hideout-habits-archived">
            <summary>Archived habits ({archived.length})</summary>
            <ul>
              {archived.map((habit) => (
                <li key={habit.id}>
                  <span>{habit.title}</span>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => void changeArchive(habit, "restore")}
                    disabled={offline || saving}
                  >
                    <RotateCcw size={15} aria-hidden="true" />
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </details>
  );
}
