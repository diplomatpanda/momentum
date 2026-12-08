import { getDb, newEntityId } from "./client";
import { WorkspaceError } from "../workspace";
import {
  currentWorkspaceWeek,
  localCivilDate,
  parseCivilDate,
  sundayForCivilDate,
} from "../weekly-shortlist";

export const HABIT_WEEKDAYS = [
  "SU",
  "MO",
  "TU",
  "WE",
  "TH",
  "FR",
  "SA",
] as const;
export type HabitWeekday = (typeof HABIT_WEEKDAYS)[number];

export type HabitCheckInView = {
  id: string;
  date: string;
  completed: boolean;
  version: number;
};

export type HabitView = {
  id: string;
  title: string;
  weekdays: HabitWeekday[];
  state: "active" | "archived";
  archivedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  checkIns: HabitCheckInView[];
};

export type HabitWeekView = {
  weekStart: string;
  weekEnd: string;
  today: string;
  habits: HabitView[];
};

type Row = Record<string, unknown>;

function stamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

function canonicalWeekdays(value: unknown): HabitWeekday[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > HABIT_WEEKDAYS.length ||
    value.some(
      (day) =>
        typeof day !== "string" ||
        !(HABIT_WEEKDAYS as readonly string[]).includes(day),
    ) ||
    new Set(value).size !== value.length
  )
    throw new WorkspaceError("Choose one or more valid weekdays.", 400);
  const selected = new Set(value as HabitWeekday[]);
  return HABIT_WEEKDAYS.filter((day) => selected.has(day));
}

function habitView(row: Row, checkIns: HabitCheckInView[] = []): HabitView {
  return {
    id: String(row.id),
    title: String(row.title),
    weekdays: canonicalWeekdays(row.weekdays),
    state: String(row.state) as HabitView["state"],
    archivedAt: row.archived_at == null ? null : stamp(row.archived_at),
    version: Number(row.version),
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
    checkIns,
  };
}

function checkInView(row: Row): HabitCheckInView {
  return {
    id: String(row.id),
    date: String(row.check_in_date).slice(0, 10),
    completed: Boolean(row.completed),
    version: Number(row.version),
  };
}

function titleValue(value: unknown) {
  if (typeof value !== "string")
    throw new WorkspaceError("Provide a habit name.", 400);
  const title = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!title || title.length > 160 || title.includes("\0"))
    throw new WorkspaceError("Habit names must be 1–160 characters.", 400);
  return title;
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

function weekdayForDate(value: string): HabitWeekday {
  const [year, month, day] = value.split("-").map(Number);
  return HABIT_WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

export type CreateHabitInput = {
  requestId: string;
  title: string;
  weekdays?: string[];
};

export async function createHabit(input: CreateHabitInput) {
  const { sql } = getDb();
  const title = titleValue(input.title);
  const weekdays = canonicalWeekdays(input.weekdays ?? [...HABIT_WEEKDAYS]);
  return sql.begin(async (tx) => {
    const existing = await tx`
      SELECT * FROM habits WHERE owner_key='local' AND request_id=${input.requestId}
    `;
    if (existing[0]) {
      const same =
        String(existing[0].title) === title &&
        JSON.stringify(canonicalWeekdays(existing[0].weekdays)) ===
          JSON.stringify(weekdays);
      if (!same)
        throw new WorkspaceError(
          "This request ID was already used for a different habit.",
          409,
        );
      return { habit: habitView(existing[0]), created: false };
    }
    const now = new Date().toISOString();
    const rows = await tx`
      INSERT INTO habits
        (id,owner_key,request_id,title,weekdays,state,version,created_at,updated_at)
      VALUES
        (${newEntityId("habit", input.requestId)},'local',${input.requestId},${title},${weekdays},'active',1,${now},${now})
      RETURNING *
    `;
    return { habit: habitView(rows[0]), created: true };
  });
}

export type UpdateHabitInput = {
  version: number;
  title?: string;
  weekdays?: string[];
  action?: "archive" | "restore";
};

export async function updateHabit(id: string, input: UpdateHabitInput) {
  const { sql } = getDb();
  const title = input.title === undefined ? undefined : titleValue(input.title);
  const weekdays =
    input.weekdays === undefined
      ? undefined
      : canonicalWeekdays(input.weekdays);
  return sql.begin(async (tx) => {
    const rows = await tx`
      SELECT * FROM habits WHERE id=${id} AND owner_key='local' FOR UPDATE
    `;
    if (!rows[0]) return null;
    const current = rows[0];
    if (Number(current.version) !== input.version)
      return { conflict: true as const, habit: habitView(current) };
    if (current.state === "archived" && !input.action)
      throw new WorkspaceError("Restore this habit before editing it.", 409);
    if (input.action === "archive" && current.state === "archived")
      return { conflict: false as const, habit: habitView(current) };
    if (input.action === "restore" && current.state === "active")
      return { conflict: false as const, habit: habitView(current) };

    const nextState =
      input.action === "archive"
        ? "archived"
        : input.action === "restore"
          ? "active"
          : String(current.state);
    const nextArchivedAt =
      nextState === "archived"
        ? (current.archived_at ?? new Date().toISOString())
        : null;
    const nextTitle = title ?? String(current.title);
    const nextWeekdays = weekdays ?? canonicalWeekdays(current.weekdays);
    const unchanged =
      nextTitle === String(current.title) &&
      JSON.stringify(nextWeekdays) ===
        JSON.stringify(canonicalWeekdays(current.weekdays)) &&
      nextState === String(current.state);
    if (unchanged)
      return { conflict: false as const, habit: habitView(current) };

    const now = new Date().toISOString();
    const updated = await tx`
      UPDATE habits
      SET title=${nextTitle}, weekdays=${nextWeekdays}, state=${nextState},
          archived_at=${nextArchivedAt}, updated_at=${now}, version=version+1
      WHERE id=${id} AND owner_key='local' AND version=${input.version}
      RETURNING *
    `;
    if (!updated[0])
      return { conflict: true as const, habit: habitView(current) };
    return { conflict: false as const, habit: habitView(updated[0]) };
  });
}

export async function listHabits(options: { includeArchived?: boolean } = {}) {
  const { sql } = getDb();
  const weekStart = currentWorkspaceWeek();
  const weekEnd = addDays(weekStart, 6);
  const today = localCivilDate("America/New_York");
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [habits, checkIns] = await Promise.all([
      tx`
        SELECT * FROM habits
        WHERE owner_key='local' ${options.includeArchived ? tx`` : tx`AND state='active'`}
        ORDER BY created_at,id
      `,
      tx`
        SELECT * FROM habit_check_ins
        WHERE owner_key='local' AND check_in_date BETWEEN ${weekStart}::date AND ${weekEnd}::date
        ORDER BY check_in_date,habit_id,id
      `,
    ]);
    const checkInsByHabit = new Map<string, HabitCheckInView[]>();
    for (const row of checkIns) {
      const habitId = String(row.habit_id);
      checkInsByHabit.set(habitId, [
        ...(checkInsByHabit.get(habitId) ?? []),
        checkInView(row),
      ]);
    }
    return {
      weekStart,
      weekEnd,
      today,
      habits: habits.map((row) =>
        habitView(row, checkInsByHabit.get(String(row.id)) ?? []),
      ),
    } satisfies HabitWeekView;
  });
}

export type SetHabitCheckInInput = {
  id: string;
  habitId: string;
  checkInDate: string;
  completed: boolean;
  version: number;
};

export async function setHabitCheckIn(input: SetHabitCheckInInput) {
  const date = parseCivilDate(input.checkInDate);
  if (!date) throw new WorkspaceError("Choose a valid check-in date.", 400);
  const today = localCivilDate("America/New_York");
  const weekStart = currentWorkspaceWeek();
  if (date > today || sundayForCivilDate(date) !== weekStart)
    throw new WorkspaceError(
      "Check-ins can only be changed for dates in this week through today.",
      409,
    );

  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const habits = await tx`
      SELECT * FROM habits WHERE id=${input.habitId} AND owner_key='local' FOR SHARE
    `;
    if (!habits[0]) throw new WorkspaceError("Habit not found.", 404);
    const habit = habits[0];
    if (habit.state !== "active")
      throw new WorkspaceError(
        "Restore this habit before changing check-ins.",
        409,
      );
    const weekdays = canonicalWeekdays(habit.weekdays);

    const existingRows = await tx`
      SELECT * FROM habit_check_ins
      WHERE owner_key='local' AND habit_id=${input.habitId}
        AND check_in_date=${date}::date
      FOR UPDATE
    `;
    const existing = existingRows[0];
    const scheduled = weekdays.includes(weekdayForDate(date));
    const replayingSameState =
      existing &&
      String(existing.id) === input.id &&
      Boolean(existing.completed) === input.completed;
    const undoingOldCheckIn =
      existing && Boolean(existing.completed) && !input.completed;
    if (!scheduled && !replayingSameState && !undoingOldCheckIn)
      throw new WorkspaceError(
        "This habit is not scheduled for that day.",
        409,
      );
    if (existing && Number(existing.version) !== input.version) {
      if (
        String(existing.id) === input.id &&
        Boolean(existing.completed) === input.completed
      )
        return { conflict: false as const, checkIn: checkInView(existing) };
      return { conflict: true as const, checkIn: checkInView(existing) };
    }
    if (!existing && input.version !== 0)
      return { conflict: true as const, checkIn: null };
    if (!existing && !input.completed)
      return { conflict: false as const, checkIn: null };
    if (existing && Boolean(existing.completed) === input.completed)
      return { conflict: false as const, checkIn: checkInView(existing) };

    const now = new Date().toISOString();
    if (existing) {
      const updated = await tx`
        UPDATE habit_check_ins
        SET completed=${input.completed},updated_at=${now},version=version+1
        WHERE id=${String(existing.id)} AND owner_key='local' AND version=${input.version}
        RETURNING *
      `;
      if (!updated[0])
        return { conflict: true as const, checkIn: checkInView(existing) };
      return { conflict: false as const, checkIn: checkInView(updated[0]) };
    }
    try {
      const created = await tx`
        INSERT INTO habit_check_ins
          (id,owner_key,habit_id,check_in_date,completed,version,created_at,updated_at)
        VALUES
          (${input.id},'local',${input.habitId},${date}::date,TRUE,1,${now},${now})
        RETURNING *
      `;
      return { conflict: false as const, checkIn: checkInView(created[0]) };
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "23505"
      ) {
        const [current] = await tx`
          SELECT * FROM habit_check_ins
          WHERE owner_key='local' AND habit_id=${input.habitId}
            AND check_in_date=${date}::date
        `;
        return {
          conflict: true as const,
          checkIn: current ? checkInView(current) : null,
        };
      }
      throw error;
    }
  });
}
