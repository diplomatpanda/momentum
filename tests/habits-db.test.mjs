import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);

async function importHabits(databaseUrl) {
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: {
      "server-only": "next/dist/compiled/server-only/empty.js",
    },
  });
  let dalModule;
  try {
    dalModule = await jiti.import("../lib/db/habits.ts");
  } catch (error) {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    throw error;
  }
  return {
    dalModule,
    restore() {
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
    },
  };
}

function todayInNewYork() {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(
    parts
      .filter(({ type }) => type !== "literal")
      .map(({ type, value }) => [type, value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

function addDays(value, days) {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function weekdayCode(value) {
  return ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
    new Date(`${value}T00:00:00Z`).getUTCDay()
  ];
}

test(
  "habits stay independent, replay creation safely, and retain editable dated check-ins through archive",
  { skip: !canUseDatabase, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("habit_domain", async ({ sql, url }) => {
      const loaded = await importHabits(url);
      try {
        const { createHabit, updateHabit, listHabits, setHabitCheckIn } =
          loaded.dalModule;
        const requestId = randomUUID();
        const created = await createHabit({
          requestId,
          title: "Read for ten minutes",
        });
        assert.equal(created.created, true);
        assert.deepEqual(created.habit.weekdays, [
          "SU",
          "MO",
          "TU",
          "WE",
          "TH",
          "FR",
          "SA",
        ]);

        const replay = await createHabit({
          requestId,
          title: "Read for ten minutes",
        });
        assert.equal(replay.created, false);
        assert.equal(replay.habit.id, created.habit.id);
        await assert.rejects(
          createHabit({ requestId, title: "A different habit" }),
          (error) => error?.status === 409,
        );
        await assert.rejects(
          createHabit({
            requestId: randomUUID(),
            title: "No days",
            weekdays: [],
          }),
          (error) => error?.status === 400,
        );

        const today = todayInNewYork();
        const checkInId = randomUUID();
        const firstCheckIn = await setHabitCheckIn({
          id: checkInId,
          habitId: created.habit.id,
          checkInDate: today,
          completed: true,
          version: 0,
        });
        assert.equal(firstCheckIn.conflict, false);
        assert.equal(firstCheckIn.checkIn.completed, true);
        assert.equal(firstCheckIn.checkIn.date, today);
        assert.equal(firstCheckIn.checkIn.version, 1);

        const repeatedState = await setHabitCheckIn({
          id: checkInId,
          habitId: created.habit.id,
          checkInDate: today,
          completed: true,
          version: 0,
        });
        assert.equal(repeatedState.conflict, false);
        assert.equal(repeatedState.checkIn.version, 1);

        const undone = await setHabitCheckIn({
          id: checkInId,
          habitId: created.habit.id,
          checkInDate: today,
          completed: false,
          version: 1,
        });
        assert.equal(undone.checkIn.completed, false);
        assert.equal(undone.checkIn.version, 2);

        const current = await listHabits();
        assert.equal(current.habits.length, 1);
        assert.deepEqual(current.habits[0].checkIns, [
          { id: checkInId, date: today, completed: false, version: 2 },
        ]);
        const [domainCounts] = await sql`
        SELECT
          (SELECT count(*) FROM content_items WHERE kind='Habit') AS content_habits,
          (SELECT count(*) FROM quests) AS tasks,
          (SELECT count(*) FROM habits) AS habits
      `;
        assert.equal(Number(domainCounts.content_habits), 0);
        assert.equal(Number(domainCounts.tasks), 0);
        assert.equal(Number(domainCounts.habits), 1);

        const archived = await updateHabit(created.habit.id, {
          version: created.habit.version,
          action: "archive",
        });
        assert.equal(archived.conflict, false);
        assert.equal(archived.habit.state, "archived");
        await assert.rejects(
          setHabitCheckIn({
            id: checkInId,
            habitId: created.habit.id,
            checkInDate: today,
            completed: true,
            version: 2,
          }),
          (error) => error?.status === 409,
        );
        const restored = await updateHabit(created.habit.id, {
          version: archived.habit.version,
          action: "restore",
        });
        assert.equal(restored.habit.state, "active");
        const withArchived = await listHabits({ includeArchived: true });
        assert.equal(withArchived.habits[0].checkIns[0].date, today);

        await assert.rejects(
          setHabitCheckIn({
            id: randomUUID(),
            habitId: created.habit.id,
            checkInDate: addDays(today, 1),
            completed: true,
            version: 0,
          }),
          (error) => error?.status === 409,
        );
      } finally {
        loaded.restore();
      }
    });
  },
);

test(
  "check-ins reject unscheduled weekdays and dates outside the current week",
  { skip: !canUseDatabase, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("habit_schedule", async ({ url }) => {
      const loaded = await importHabits(url);
      try {
        const { createHabit, setHabitCheckIn } = loaded.dalModule;
        const today = todayInNewYork();
        const todayCode = weekdayCode(today);
        const otherDay = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].find(
          (day) => day !== todayCode,
        );
        const habit = await createHabit({
          requestId: randomUUID(),
          title: "Walk",
          weekdays: [otherDay],
        });
        const daily = await createHabit({
          requestId: randomUUID(),
          title: "Previously daily",
        });
        const historicalCheckIn = await setHabitCheckIn({
          id: randomUUID(),
          habitId: daily.habit.id,
          checkInDate: today,
          completed: true,
          version: 0,
        });
        const rescheduled = await updateHabit(daily.habit.id, {
          version: daily.habit.version,
          weekdays: [otherDay],
        });
        assert.equal(rescheduled.conflict, false);
        assert.deepEqual(rescheduled.habit.weekdays, [otherDay]);
        const historicalUndo = await setHabitCheckIn({
          id: historicalCheckIn.checkIn.id,
          habitId: daily.habit.id,
          checkInDate: today,
          completed: false,
          version: historicalCheckIn.checkIn.version,
        });
        assert.equal(historicalUndo.checkIn.completed, false);
        await assert.rejects(
          setHabitCheckIn({
            id: randomUUID(),
            habitId: habit.habit.id,
            checkInDate: today,
            completed: true,
            version: 0,
          }),
          (error) => error?.status === 409,
        );
        await assert.rejects(
          setHabitCheckIn({
            id: randomUUID(),
            habitId: habit.habit.id,
            checkInDate: addDays(today, -7),
            completed: true,
            version: 0,
          }),
          (error) => error?.status === 409,
        );
      } finally {
        loaded.restore();
      }
    });
  },
);
