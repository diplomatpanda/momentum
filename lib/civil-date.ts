const CIVIL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_CIVIL_YEAR = 1;
const MAX_CIVIL_YEAR = 9999;
const DAY_MS = 86_400_000;

export type CivilDateParts = {
  year: number;
  month: number;
  day: number;
};

function dateFromParts(parts: CivilDateParts) {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  return date;
}

export function civilDaysInMonth(year: number, month: number) {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month, 0);
  return date.getUTCDate();
}

/** Parse only a strict, supported Gregorian civil date. */
export function parseCivilDateParts(value: unknown): CivilDateParts | null {
  if (typeof value !== "string") return null;
  const match = CIVIL_DATE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < MIN_CIVIL_YEAR ||
    year > MAX_CIVIL_YEAR ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > civilDaysInMonth(year, month)
  )
    return null;
  const parts = { year, month, day };
  const candidate = dateFromParts(parts);
  return candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
    ? parts
    : null;
}

export function parseCivilDate(value: unknown): string | null {
  return parseCivilDateParts(value) ? (value as string) : null;
}

export function civilDateObject(value: string) {
  const parts = parseCivilDateParts(value);
  if (!parts) throw new RangeError("Invalid civil date.");
  return dateFromParts(parts);
}

export function formatCivilDate(date: Date) {
  const year = date.getUTCFullYear();
  if (year < MIN_CIVIL_YEAR || year > MAX_CIVIL_YEAR)
    throw new RangeError("Civil date is outside the supported range.");
  return `${String(year).padStart(4, "0")}-${String(
    date.getUTCMonth() + 1,
  ).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function addCivilDays(value: string, amount: number) {
  const date = civilDateObject(value);
  date.setUTCDate(date.getUTCDate() + amount);
  return formatCivilDate(date);
}

export function civilDaysBetween(from: string, to: string) {
  return Math.round(
    (civilDateObject(to).getTime() - civilDateObject(from).getTime()) / DAY_MS,
  );
}

export function mondayForCivilDate(value: string) {
  const date = civilDateObject(value);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return formatCivilDate(date);
}
