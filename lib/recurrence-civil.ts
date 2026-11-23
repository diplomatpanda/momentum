export const RECURRENCE_LIMITS = {
  maxInterval: 365,
  maxDueOffsetDays: 365,
  defaultPreviewCount: 20,
  maxPreviewCount: 60,
  defaultPreviewHorizonDays: 90,
  maxPreviewHorizonDays: 366,
  missedLookbackDays: 366,
} as const;

const CIVIL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_VALUES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
const WEEKDAY_INDEX = new Map<string, number>(
  WEEKDAY_VALUES.map((weekday, index) => [weekday, index]),
);
const DAY_MS = 86_400_000;

export type CivilWeekday = (typeof WEEKDAY_VALUES)[number];
export type CivilFrequency = "daily" | "weekly" | "monthly";
export type CivilMonthDay = number | "last";

export type CivilScheduleInput = {
  timezone: string;
  startDate: string;
  endDate?: string | null;
  frequency: CivilFrequency;
  interval: number;
  weekdays?: CivilWeekday[];
  monthDay?: CivilMonthDay;
  dueOffsetDays: number;
};

export type CivilSchedule = {
  timezone: string;
  startDate: string;
  endDate: string | null;
  frequency: CivilFrequency;
  interval: number;
  weekdays?: CivilWeekday[];
  monthDay?: CivilMonthDay;
  dueOffsetDays: number;
};

export type RecurrenceOccurrence = {
  occurrenceKey: string;
  originalScheduledOn: string;
  effectiveScheduledOn: string;
  effectiveDueOn: string;
  missed: boolean;
};

export type CivilPreview = {
  evaluationDate: string;
  horizonStart: string;
  horizonEnd: string;
  occurrences: RecurrenceOccurrence[];
  missed: RecurrenceOccurrence[];
  upcoming: RecurrenceOccurrence[];
};

export class CivilScheduleError extends Error {
  readonly code:
    | "invalid_date"
    | "invalid_timezone"
    | "invalid_schedule"
    | "interval_out_of_range"
    | "due_offset_out_of_range"
    | "preview_limit_out_of_range";

  constructor(code: CivilScheduleError["code"], message: string) {
    super(message);
    this.name = "CivilScheduleError";
    this.code = code;
  }
}

function fail(code: CivilScheduleError["code"], message: string): never {
  throw new CivilScheduleError(code, message);
}

function dateParts(value: string) {
  if (typeof value !== "string")
    fail("invalid_date", "Use a YYYY-MM-DD civil date.");
  const match = CIVIL_DATE.exec(value);
  if (!match) fail("invalid_date", "Use a YYYY-MM-DD civil date.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month)
  )
    fail("invalid_date", "Use a valid Gregorian civil date.");
  return { year, month, day };
}

function dateObject(value: string) {
  const { year, month, day } = dateParts(value);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

function formatDate(date: Date) {
  const year = date.getUTCFullYear();
  if (year < 1 || year > 9999)
    fail("invalid_date", "Civil date is outside the supported range.");
  return `${String(year).padStart(4, "0")}-${String(
    date.getUTCMonth() + 1,
  ).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function daysInMonth(year: number, month: number) {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month, 0);
  return date.getUTCDate();
}

function addDays(value: string, amount: number) {
  const date = dateObject(value);
  date.setUTCDate(date.getUTCDate() + amount);
  return formatDate(date);
}

function daysBetween(from: string, to: string) {
  return Math.round(
    (dateObject(to).getTime() - dateObject(from).getTime()) / DAY_MS,
  );
}

function compareDates(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function maxDate(left: string, right: string) {
  return compareDates(left, right) >= 0 ? left : right;
}

function minDate(left: string, right: string) {
  return compareDates(left, right) <= 0 ? left : right;
}

function canonicalTimezone(value: unknown) {
  if (typeof value !== "string" || !value.trim())
    fail("invalid_timezone", "Use a recognized IANA timezone.");
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    fail("invalid_timezone", "Use a recognized IANA timezone.");
  }
}

function optionalSelector(value: unknown) {
  return value === undefined ? undefined : value;
}

function normalizedWeekdays(value: unknown) {
  if (!Array.isArray(value) || value.length === 0)
    fail("invalid_schedule", "Weekly schedules need at least one weekday.");
  const values = value.map((weekday) => {
    if (typeof weekday !== "string" || !WEEKDAY_INDEX.has(weekday))
      fail("invalid_schedule", "Use valid ISO weekday selectors.");
    return weekday as CivilWeekday;
  });
  if (new Set(values).size !== values.length)
    fail("invalid_schedule", "Do not repeat a weekday selector.");
  return [...values].sort(
    (left, right) => WEEKDAY_INDEX.get(left)! - WEEKDAY_INDEX.get(right)!,
  );
}

export function normalizeCivilSchedule(
  input: CivilScheduleInput,
): CivilSchedule {
  if (!input || typeof input !== "object")
    fail("invalid_schedule", "Provide a recurrence schedule.");
  if (!Number.isSafeInteger(input.interval))
    fail(
      "interval_out_of_range",
      "Interval must be an integer from 1 through 365.",
    );
  if (input.interval < 1 || input.interval > RECURRENCE_LIMITS.maxInterval)
    fail(
      "interval_out_of_range",
      "Interval must be an integer from 1 through 365.",
    );
  if (!Number.isSafeInteger(input.dueOffsetDays))
    fail(
      "due_offset_out_of_range",
      "Due offset must be an integer from 0 through 365.",
    );
  if (
    input.dueOffsetDays < 0 ||
    input.dueOffsetDays > RECURRENCE_LIMITS.maxDueOffsetDays
  )
    fail(
      "due_offset_out_of_range",
      "Due offset must be an integer from 0 through 365.",
    );
  const timezone = canonicalTimezone(input.timezone);
  const startDate = dateParts(input.startDate) && input.startDate;
  const endDate =
    input.endDate == null ? null : dateParts(input.endDate) && input.endDate;
  if (endDate && compareDates(endDate, startDate) < 0)
    fail("invalid_schedule", "End date cannot be before start date.");

  if (input.frequency === "daily") {
    if (
      optionalSelector(input.weekdays) !== undefined ||
      optionalSelector(input.monthDay) !== undefined
    )
      fail("invalid_schedule", "Daily schedules do not accept selectors.");
    return {
      timezone,
      startDate,
      endDate,
      frequency: "daily",
      interval: input.interval,
      dueOffsetDays: input.dueOffsetDays,
    };
  }
  if (input.frequency === "weekly") {
    if (optionalSelector(input.monthDay) !== undefined)
      fail("invalid_schedule", "Weekly schedules do not accept monthDay.");
    return {
      timezone,
      startDate,
      endDate,
      frequency: "weekly",
      interval: input.interval,
      weekdays: normalizedWeekdays(input.weekdays),
      dueOffsetDays: input.dueOffsetDays,
    };
  }
  if (input.frequency === "monthly") {
    const monthDay = input.monthDay;
    if (optionalSelector(input.weekdays) !== undefined)
      fail("invalid_schedule", "Monthly schedules do not accept weekdays.");
    const normalizedMonthDay =
      monthDay === "last"
        ? monthDay
        : typeof monthDay === "number" &&
            Number.isInteger(monthDay) &&
            monthDay >= 1 &&
            monthDay <= 31
          ? monthDay
          : fail(
              "invalid_schedule",
              "Monthly schedules need monthDay 1 through 31 or last.",
            );
    return {
      timezone,
      startDate,
      endDate,
      frequency: "monthly",
      interval: input.interval,
      monthDay: normalizedMonthDay,
      dueOffsetDays: input.dueOffsetDays,
    };
  }
  fail("invalid_schedule", "Use daily, weekly, or monthly frequency.");
}

export function civilDateInTimezone(instant: Date, timezone: string) {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime()))
    fail("invalid_timezone", "Provide a valid instant.");
  const canonical = canonicalTimezone(timezone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: canonical,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");
  if (!year || !month || !day)
    fail("invalid_timezone", "Could not resolve a civil date.");
  return `${year.padStart(4, "0")}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function monday(value: string) {
  const day = dateObject(value).getUTCDay();
  return addDays(value, -((day + 6) % 7));
}

function monthlyDate(year: number, month: number, monthDay: CivilMonthDay) {
  const day =
    monthDay === "last"
      ? daysInMonth(year, month)
      : Math.min(monthDay, daysInMonth(year, month));
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthOffset(value: string, amount: number) {
  const { year, month } = dateParts(value);
  const index = year * 12 + month - 1 + amount;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  if (nextYear < 1 || nextYear > 9999)
    fail("invalid_date", "Civil date is outside the supported range.");
  return { year: nextYear, month: nextMonth };
}

function candidateDates(schedule: CivilSchedule, from: string, to: string) {
  const dates: string[] = [];
  if (compareDates(from, to) > 0) return dates;
  if (schedule.frequency === "daily") {
    const offset = daysBetween(schedule.startDate, from);
    const first = addDays(
      from,
      (schedule.interval - (offset % schedule.interval)) % schedule.interval,
    );
    for (
      let date = first;
      compareDates(date, to) <= 0;
      date = addDays(date, schedule.interval)
    )
      dates.push(date);
    return dates;
  }
  if (schedule.frequency === "weekly") {
    const weekStart = monday(schedule.startDate);
    for (
      let date = from;
      compareDates(date, to) <= 0;
      date = addDays(date, 1)
    ) {
      const week = Math.floor(daysBetween(weekStart, monday(date)) / 7);
      const weekday =
        WEEKDAY_VALUES[
          dateObject(date).getUTCDay() === 0
            ? 6
            : dateObject(date).getUTCDay() - 1
        ];
      if (
        week >= 0 &&
        week % schedule.interval === 0 &&
        schedule.weekdays!.includes(weekday) &&
        compareDates(date, schedule.startDate) >= 0
      )
        dates.push(date);
    }
    return dates;
  }
  const firstMonth = monthOffset(schedule.startDate, 0);
  const { year: fromYear, month: fromMonth } = dateParts(from);
  const startIndex = firstMonth.year * 12 + firstMonth.month - 1;
  const endIndex = fromYear * 12 + fromMonth - 1;
  let monthIndex = Math.max(startIndex, endIndex);
  const remainder = (monthIndex - startIndex) % schedule.interval;
  if (remainder !== 0) monthIndex += schedule.interval - remainder;
  const { year: toYear, month: toMonth } = dateParts(to);
  const endMonthIndex = toYear * 12 + toMonth - 1;
  for (; monthIndex <= endMonthIndex; monthIndex += schedule.interval) {
    const year = Math.floor(monthIndex / 12);
    const month = (monthIndex % 12) + 1;
    const date = monthlyDate(year, month, schedule.monthDay!);
    if (
      compareDates(date, schedule.startDate) >= 0 &&
      compareDates(date, from) >= 0 &&
      compareDates(date, to) <= 0
    )
      dates.push(date);
  }
  return dates;
}

function previewNumber(
  value: number | undefined,
  fallback: number,
  maximum: number,
) {
  const result = value ?? fallback;
  if (
    !Number.isSafeInteger(result) ||
    result < 0 ||
    result > maximum ||
    (maximum === RECURRENCE_LIMITS.maxPreviewCount && result < 1)
  )
    fail(
      "preview_limit_out_of_range",
      "Preview count or horizon is outside the allowed bound.",
    );
  return result;
}

export function calculateOccurrences(input: {
  recurrenceId: string;
  schedule: CivilScheduleInput | CivilSchedule;
  evaluationDate: string;
  count?: number;
  horizonDays?: number;
}): CivilPreview {
  const schedule = normalizeCivilSchedule(input.schedule);
  const evaluationDate =
    dateParts(input.evaluationDate) && input.evaluationDate;
  const count = previewNumber(
    input.count,
    RECURRENCE_LIMITS.defaultPreviewCount,
    RECURRENCE_LIMITS.maxPreviewCount,
  );
  const horizonDays = previewNumber(
    input.horizonDays,
    RECURRENCE_LIMITS.defaultPreviewHorizonDays,
    RECURRENCE_LIMITS.maxPreviewHorizonDays,
  );
  const horizonStart = maxDate(
    schedule.startDate,
    addDays(evaluationDate, -RECURRENCE_LIMITS.missedLookbackDays),
  );
  const horizonEnd = minDate(
    schedule.endDate ?? addDays(evaluationDate, horizonDays),
    addDays(evaluationDate, horizonDays),
  );
  const candidates = candidateDates(schedule, horizonStart, horizonEnd)
    .slice(0, count)
    .map((originalScheduledOn) => ({
      occurrenceKey: `${input.recurrenceId}:${originalScheduledOn}`,
      originalScheduledOn,
      effectiveScheduledOn: originalScheduledOn,
      effectiveDueOn: addDays(originalScheduledOn, schedule.dueOffsetDays),
      missed: compareDates(originalScheduledOn, evaluationDate) < 0,
    }));
  return {
    evaluationDate,
    horizonStart,
    horizonEnd,
    occurrences: candidates,
    missed: candidates.filter((occurrence) => occurrence.missed),
    upcoming: candidates.filter((occurrence) => !occurrence.missed),
  };
}

export function effectiveDueDate(
  schedule: CivilScheduleInput | CivilSchedule,
  effectiveScheduledOn: string,
) {
  const normalized = normalizeCivilSchedule(schedule);
  dateParts(effectiveScheduledOn);
  return addDays(effectiveScheduledOn, normalized.dueOffsetDays);
}
