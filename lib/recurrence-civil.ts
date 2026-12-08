import {
  addCivilDays,
  civilDateObject,
  civilDaysInMonth,
  civilDaysBetween,
  mondayForCivilDate,
  parseCivilDateParts,
  type CivilDateParts,
} from "./civil-date";

export const RECURRENCE_LIMITS = {
  maxInterval: 365,
  maxDueOffsetDays: 365,
  defaultPreviewCount: 20,
  maxPreviewCount: 60,
  defaultPreviewHorizonDays: 90,
  maxPreviewHorizonDays: 366,
  missedLookbackDays: 366,
} as const;

const WEEKDAY_VALUES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
const WEEKDAY_INDEX = new Map<string, number>(
  WEEKDAY_VALUES.map((weekday, index) => [weekday, index]),
);
const MIN_SUPPORTED_CIVIL_DATE = "0001-01-01";
const MAX_SUPPORTED_CIVIL_DATE = "9999-12-31";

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

function dateParts(value: unknown): CivilDateParts {
  const parts = parseCivilDateParts(value);
  if (!parts) fail("invalid_date", "Use a valid Gregorian civil date.");
  return parts;
}

function dateObject(value: string) {
  return civilDateObject(value);
}

function addDays(value: string, amount: number) {
  try {
    return addCivilDays(value, amount);
  } catch {
    fail("invalid_date", "Civil date is outside the supported range.");
  }
}

/**
 * Preview windows are intersections with the supported civil-date domain.
 * Due-date arithmetic intentionally uses addDays so overflow is rejected.
 */
function boundedAddDays(value: string, amount: number) {
  try {
    return addCivilDays(value, amount);
  } catch {
    return amount < 0 ? MIN_SUPPORTED_CIVIL_DATE : MAX_SUPPORTED_CIVIL_DATE;
  }
}

function tryAddDays(value: string, amount: number) {
  try {
    return addCivilDays(value, amount);
  } catch {
    return null;
  }
}

function daysBetween(from: string, to: string) {
  return civilDaysBetween(from, to);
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

export function nextCivilDateBoundary(timezone: string, from = new Date()) {
  const today = civilDateInTimezone(from, timezone);
  let low = from.getTime();
  let high = low + 36 * 60 * 60 * 1000;
  while (civilDateInTimezone(new Date(high), timezone) === today)
    high += 12 * 60 * 60 * 1000;
  while (high - low > 1_000) {
    const midpoint = Math.floor((low + high) / 2);
    if (civilDateInTimezone(new Date(midpoint), timezone) === today)
      low = midpoint;
    else high = midpoint;
  }
  return high;
}

function monday(value: string) {
  return mondayForCivilDate(value);
}

function monthlyDate(year: number, month: number, monthDay: CivilMonthDay) {
  const day =
    monthDay === "last"
      ? civilDaysInMonth(year, month)
      : Math.min(monthDay, civilDaysInMonth(year, month));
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
    const first = tryAddDays(
      from,
      (schedule.interval - (offset % schedule.interval)) % schedule.interval,
    );
    if (!first) return dates;
    for (let date = first; compareDates(date, to) <= 0;) {
      dates.push(date);
      if (compareDates(date, to) === 0) break;
      const next = tryAddDays(date, schedule.interval);
      if (!next) break;
      date = next;
    }
    return dates;
  }
  if (schedule.frequency === "weekly") {
    const weekStart = monday(schedule.startDate);
    for (let date = from; compareDates(date, to) <= 0;) {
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
      if (compareDates(date, to) === 0) break;
      const next = tryAddDays(date, 1);
      if (!next) break;
      date = next;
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

/** Keep the total cap while preventing an old schedule from hiding its next date. */
function selectPreviewDates(
  candidates: string[],
  evaluationDate: string,
  count: number,
) {
  if (candidates.length <= count) return candidates;
  const upcoming = candidates.filter(
    (date) => compareDates(date, evaluationDate) >= 0,
  );
  const selected = candidates.slice(0, count);
  if (upcoming.length === 0 || selected.some((date) => date >= evaluationDate))
    return selected;
  if (count === 1) return [upcoming[0]];
  return [...selected.slice(0, count - 1), upcoming[0]].sort(compareDates);
}

export function calculateOccurrences(input: {
  recurrenceId: string;
  schedule: CivilScheduleInput | CivilSchedule;
  evaluationDate: string;
  count?: number;
  horizonDays?: number;
  excludeDates?: ReadonlySet<string>;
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
    boundedAddDays(evaluationDate, -RECURRENCE_LIMITS.missedLookbackDays),
  );
  const boundedHorizonEnd = boundedAddDays(evaluationDate, horizonDays);
  const horizonEnd = minDate(
    schedule.endDate ?? boundedHorizonEnd,
    boundedHorizonEnd,
  );
  const candidates = selectPreviewDates(
    candidateDates(schedule, horizonStart, horizonEnd).filter(
      (date) => !input.excludeDates?.has(date),
    ),
    evaluationDate,
    count,
  ).map((originalScheduledOn) => ({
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

/**
 * Find the most recent schedule occurrence whose due date has arrived.
 * This intentionally does not use the bounded preview window: a task that
 * stayed overdue for a long time still resolves to one current due item.
 */
export function latestDueOccurrence(input: {
  recurrenceId: string;
  schedule: CivilScheduleInput | CivilSchedule;
  evaluationDate: string;
  afterDate?: string | null;
}): RecurrenceOccurrence | null {
  const schedule = normalizeCivilSchedule(input.schedule);
  dateParts(input.evaluationDate);
  if (input.afterDate) dateParts(input.afterDate);
  let latestScheduledOn = addDays(
    input.evaluationDate,
    -schedule.dueOffsetDays,
  );
  if (schedule.endDate)
    latestScheduledOn = minDate(latestScheduledOn, schedule.endDate);
  if (latestScheduledOn < schedule.startDate) return null;

  const cadenceWindow =
    schedule.frequency === "daily"
      ? schedule.interval + 1
      : schedule.frequency === "weekly"
        ? schedule.interval * 7 + 7
        : schedule.interval * 31 + 31;
  let earliestCandidateOn = addDays(
    latestScheduledOn,
    -(cadenceWindow + schedule.dueOffsetDays),
  );
  if (input.afterDate)
    earliestCandidateOn = maxDate(
      earliestCandidateOn,
      addDays(input.afterDate, 1),
    );
  earliestCandidateOn = maxDate(earliestCandidateOn, schedule.startDate);
  if (earliestCandidateOn > latestScheduledOn) return null;

  const dates = candidateDates(schedule, earliestCandidateOn, latestScheduledOn);
  const originalScheduledOn = dates.at(-1);
  if (!originalScheduledOn) return null;
  const effectiveDueOn = addDays(originalScheduledOn, schedule.dueOffsetDays);
  return {
    occurrenceKey: `${input.recurrenceId}:${originalScheduledOn}`,
    originalScheduledOn,
    effectiveScheduledOn: originalScheduledOn,
    effectiveDueOn,
    missed: originalScheduledOn < input.evaluationDate,
  };
}
