import { expect, test } from "@playwright/test";
import {
  calculateOccurrences,
  civilDateInTimezone,
  effectiveDueDate,
  latestDueOccurrence,
  nextCivilDateBoundary,
  normalizeCivilSchedule,
  type CivilScheduleInput,
} from "../lib/recurrence-civil";

const daily = (overrides: Partial<CivilScheduleInput> = {}) => ({
  timezone: "America/New_York",
  startDate: "2024-01-01",
  endDate: null,
  frequency: "daily" as const,
  interval: 1,
  dueOffsetDays: 0,
  ...overrides,
});

function expectCode(action: () => unknown, code: string) {
  try {
    action();
    throw new Error(`Expected ${code}.`);
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

test.describe("M13 civil recurrence codec", () => {
  test("finds the next local date boundary across DST changes", () => {
    const from = new Date("2026-03-08T04:30:00.000Z");
    const boundary = nextCivilDateBoundary("America/New_York", from);
    expect(new Date(boundary).toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(civilDateInTimezone(new Date(boundary - 1), "America/New_York")).toBe("2026-03-07");
    expect(civilDateInTimezone(new Date(boundary), "America/New_York")).toBe("2026-03-08");
  });

  test("normalizes canonical IANA zones and rejects malformed schedules", () => {
    expect(
      normalizeCivilSchedule({
        ...daily(),
        timezone: "US/Eastern",
      }),
    ).toMatchObject({ timezone: "America/New_York" });
    expectCode(
      () => normalizeCivilSchedule({ ...daily(), timezone: "Not/AZone" }),
      "invalid_timezone",
    );
    expectCode(
      () => normalizeCivilSchedule({ ...daily(), startDate: "2024-02-30" }),
      "invalid_date",
    );
    expectCode(
      () => normalizeCivilSchedule({ ...daily(), startDate: "2024-1-01" }),
      "invalid_date",
    );
    expectCode(
      () => normalizeCivilSchedule({ ...daily(), weekdays: ["MO"] }),
      "invalid_schedule",
    );
    expectCode(
      () =>
        normalizeCivilSchedule({
          ...daily(),
          frequency: "weekly",
          weekdays: ["MO", "MO"],
        }),
      "invalid_schedule",
    );
    expectCode(
      () =>
        normalizeCivilSchedule({
          ...daily(),
          frequency: "monthly",
          monthDay: undefined,
        }),
      "invalid_schedule",
    );
  });

  test("calculates daily dates, inclusive horizons, and effective due dates", () => {
    const preview = calculateOccurrences({
      recurrenceId: "rec-daily",
      schedule: daily({ startDate: "2024-01-01", dueOffsetDays: 2 }),
      evaluationDate: "2024-01-01",
      count: 10,
      horizonDays: 2,
    });
    expect(
      preview.occurrences.map(({ originalScheduledOn }) => originalScheduledOn),
    ).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
    expect(
      preview.occurrences.map(({ effectiveDueOn }) => effectiveDueOn),
    ).toEqual(["2024-01-03", "2024-01-04", "2024-01-05"]);
    expect(
      new Set(preview.occurrences.map(({ occurrenceKey }) => occurrenceKey))
        .size,
    ).toBe(preview.occurrences.length);
    expect(preview.upcoming.every(({ missed }) => !missed)).toBeTruthy();
    expect(effectiveDueDate(daily({ dueOffsetDays: 365 }), "2024-02-29")).toBe(
      "2025-02-28",
    );
  });

  test("calculates weekly cadence from the ISO week containing start", () => {
    const preview = calculateOccurrences({
      recurrenceId: "rec-weekly",
      schedule: {
        ...daily({ startDate: "2024-01-03" }),
        frequency: "weekly",
        interval: 2,
        weekdays: ["WE", "MO"],
      },
      evaluationDate: "2024-01-01",
      count: 10,
      horizonDays: 20,
    });
    expect(
      preview.occurrences.map(({ originalScheduledOn }) => originalScheduledOn),
    ).toEqual(["2024-01-03", "2024-01-15", "2024-01-17"]);
  });

  test("handles short months, leap years, and civil DST boundaries", () => {
    const preview = calculateOccurrences({
      recurrenceId: "rec-monthly",
      schedule: {
        ...daily({ startDate: "2024-01-31" }),
        frequency: "monthly",
        monthDay: 31,
      },
      evaluationDate: "2024-01-31",
      count: 10,
      horizonDays: 60,
    });
    expect(
      preview.occurrences.map(({ originalScheduledOn }) => originalScheduledOn),
    ).toEqual(["2024-01-31", "2024-02-29", "2024-03-31"]);
    expect(
      civilDateInTimezone(
        new Date("2024-03-10T04:59:59.000Z"),
        "America/New_York",
      ),
    ).toBe("2024-03-09");
    expect(
      civilDateInTimezone(
        new Date("2024-03-10T05:00:00.000Z"),
        "America/New_York",
      ),
    ).toBe("2024-03-10");
    expect(
      civilDateInTimezone(
        new Date("2024-11-03T05:59:59.000Z"),
        "America/New_York",
      ),
    ).toBe("2024-11-03");
    expect(
      civilDateInTimezone(
        new Date("2024-11-04T04:59:59.000Z"),
        "America/New_York",
      ),
    ).toBe("2024-11-03");
  });

  test("enforces conservative interval, offset, count, and horizon bounds", () => {
    expect(normalizeCivilSchedule({ ...daily(), interval: 365 }).interval).toBe(
      365,
    );
    expect(
      normalizeCivilSchedule({ ...daily(), dueOffsetDays: 365 }).dueOffsetDays,
    ).toBe(365);
    for (const interval of [0, 366])
      expectCode(
        () => normalizeCivilSchedule({ ...daily(), interval }),
        "interval_out_of_range",
      );
    for (const dueOffsetDays of [-1, 366])
      expectCode(
        () => normalizeCivilSchedule({ ...daily(), dueOffsetDays }),
        "due_offset_out_of_range",
      );

    const base = {
      recurrenceId: "rec-bounds",
      schedule: daily(),
      evaluationDate: "2024-01-01",
    };
    expect(
      calculateOccurrences({ ...base, count: 1 }).occurrences,
    ).toHaveLength(1);
    expect(
      calculateOccurrences({ ...base, count: 60 }).occurrences,
    ).toHaveLength(60);
    expect(calculateOccurrences({ ...base, horizonDays: 0 }).horizonEnd).toBe(
      "2024-01-01",
    );
    expect(calculateOccurrences({ ...base, horizonDays: 366 }).horizonEnd).toBe(
      "2025-01-01",
    );
    for (const count of [0, 61])
      expectCode(
        () => calculateOccurrences({ ...base, count }),
        "preview_limit_out_of_range",
      );
    for (const horizonDays of [-1, 367])
      expectCode(
        () => calculateOccurrences({ ...base, horizonDays }),
        "preview_limit_out_of_range",
      );
  });

  test("keeps upcoming rows reachable when missed rows fill the cap", () => {
    const oldSchedule = daily({ startDate: "2024-01-01" });
    const preview = calculateOccurrences({
      recurrenceId: "rec-old",
      schedule: oldSchedule,
      evaluationDate: "2024-02-01",
      count: 2,
      horizonDays: 2,
    });
    expect(
      preview.occurrences.map(({ originalScheduledOn }) => originalScheduledOn),
    ).toEqual(["2024-01-01", "2024-02-01"]);
    expect(preview.missed).toHaveLength(1);
    expect(preview.upcoming).toHaveLength(1);
    expect(
      calculateOccurrences({
        recurrenceId: "rec-old-one",
        schedule: oldSchedule,
        evaluationDate: "2024-02-01",
        count: 1,
        horizonDays: 2,
      }).occurrences.map(({ originalScheduledOn }) => originalScheduledOn),
    ).toEqual(["2024-02-01"]);
  });

  test("clips elapsed schedules and supports future-start schedules", () => {
    const elapsed = calculateOccurrences({
      recurrenceId: "rec-elapsed",
      schedule: daily({ startDate: "2024-01-01", endDate: "2024-01-03" }),
      evaluationDate: "2024-02-01",
      count: 10,
      horizonDays: 2,
    });
    expect(
      elapsed.occurrences.map(({ originalScheduledOn }) => originalScheduledOn),
    ).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
    expect(elapsed.upcoming).toHaveLength(0);

    const future = calculateOccurrences({
      recurrenceId: "rec-future",
      schedule: daily({ startDate: "2024-03-01" }),
      evaluationDate: "2024-02-01",
      count: 10,
      horizonDays: 29,
    });
    expect(
      future.occurrences.map(({ originalScheduledOn }) => originalScheduledOn),
    ).toEqual(["2024-03-01"]);
    expect(future.missed).toHaveLength(0);
  });

  test("intersects preview windows with supported dates and rejects due overflow", () => {
    const atMinimum = calculateOccurrences({
      recurrenceId: "rec-minimum",
      schedule: daily({ startDate: "0001-01-01" }),
      evaluationDate: "0001-01-01",
      count: 1,
      horizonDays: 0,
    });
    expect(atMinimum).toMatchObject({
      horizonStart: "0001-01-01",
      horizonEnd: "0001-01-01",
    });
    expect(atMinimum.occurrences[0]).toMatchObject({
      occurrenceKey: "rec-minimum:0001-01-01",
      originalScheduledOn: "0001-01-01",
      effectiveDueOn: "0001-01-01",
    });

    const atMaximum = calculateOccurrences({
      recurrenceId: "rec-maximum",
      schedule: daily({ startDate: "9999-12-31" }),
      evaluationDate: "9999-12-31",
      count: 1,
      horizonDays: 1,
    });
    expect(atMaximum).toMatchObject({
      horizonStart: "9999-12-31",
      horizonEnd: "9999-12-31",
    });
    expect(atMaximum.occurrences[0]).toMatchObject({
      occurrenceKey: "rec-maximum:9999-12-31",
      originalScheduledOn: "9999-12-31",
      effectiveDueOn: "9999-12-31",
    });

    expectCode(
      () =>
        calculateOccurrences({
          recurrenceId: "rec-due-overflow",
          schedule: daily({
            startDate: "9999-12-31",
            dueOffsetDays: 1,
          }),
          evaluationDate: "9999-12-31",
          count: 1,
          horizonDays: 0,
        }),
      "invalid_date",
    );
    expectCode(
      () => effectiveDueDate(daily({ dueOffsetDays: 1 }), "9999-12-31"),
      "invalid_date",
    );
  });
});


test("recurring task due reconciliation keeps one overdue date and waits after completion", () => {
  const today = "2026-12-08";
  const overdue = latestDueOccurrence({
    recurrenceId: "daily-task",
    schedule: daily({ startDate: "2010-01-01", dueOffsetDays: 2 }),
    evaluationDate: today,
  });
  expect(overdue).toMatchObject({
    originalScheduledOn: "2026-12-06",
    effectiveDueOn: today,
    missed: true,
  });

  expect(
    latestDueOccurrence({
      recurrenceId: "daily-task",
      schedule: daily({ startDate: "2010-01-01" }),
      evaluationDate: today,
      afterDate: today,
    }),
  ).toBeNull();

  expect(
    latestDueOccurrence({
      recurrenceId: "weekly-task",
      schedule: {
        ...daily({ startDate: "2024-01-01" }),
        frequency: "weekly",
        interval: 1,
        weekdays: ["FR"],
      },
      evaluationDate: today,
      afterDate: "2026-12-04",
    }),
  ).toBeNull();

  expect(
    latestDueOccurrence({
      recurrenceId: "finished-task",
      schedule: {
        ...daily({ startDate: "2024-01-01", endDate: "2024-03-31" }),
        frequency: "monthly",
        monthDay: "last",
      },
      evaluationDate: today,
    }),
  ).toMatchObject({
    originalScheduledOn: "2024-03-31",
    effectiveDueOn: "2024-03-31",
  });
});
