import type { QuestStatus } from "./workspace";
import type { LibraryReference } from "./workspace-library";

export type WeeklyProjectReference = {
  id: string;
  name: string;
  state: string;
};

export type WeeklyQuest = {
  kind: "task";
  id: string;
  title: string;
  status: QuestStatus;
  project: WeeklyProjectReference | null;
  source: LibraryReference | null;
  followThrough: "remaining" | "newly_blocked" | "completed";
  blocker: string | null;
  /** Archived tasks remain visible in historical weeks, but are not actionable. */
  archivedAt?: string | null;
};

export type WeeklyQuestGroup = {
  kind: "quest";
  id: string;
  title: string;
  status: QuestStatus;
  project: WeeklyProjectReference | null;
  source: null;
  followThrough: "remaining" | "newly_blocked" | "completed";
  blocker: string | null;
  progress: { completed: number; total: number };
};

export type WeeklyReview = {
  kind: "review";
  id: string;
  title: string;
  status: "pending" | "completed" | "deferred" | "skipped";
  project: null;
  source: LibraryReference | null;
  followThrough: "remaining" | "newly_blocked" | "completed";
  blocker: string | null;
  outcome: string | null;
  dueOn: string | null;
  history: { outcome: string; reason: string | null; occurredAt: string }[];
  reviewEnrollmentId: string | null;
  weekPosition: number;
};

export type WeeklyWorkItem = WeeklyQuest | WeeklyQuestGroup | WeeklyReview;
export type WeeklyItemRef = Pick<WeeklyWorkItem, "kind" | "id">;
export const currentWeeklyUrl = "/api/weekly-shortlist?week=current";
export const weeklyChangeEvent = "momentum:weekly-selection";

export type WeeklySuggestion = WeeklyQuest & {
  reason: string;
};

export type WeeklyWorkSuggestion = WeeklyWorkItem & { reason: string };

export type WeeklyWeek = {
  ownerKey: "local";
  weekStart: string;
  version: number;
  items: WeeklyWorkItem[];
  /** Legacy alias retained for clients that only understand tasks. */
  quests: WeeklyQuest[];
  /** Review memberships for clients that understand the new kind. */
  reviews?: WeeklyReview[];
};

export async function refreshCurrentWeeklySelection() {
  const response = await fetch(currentWeeklyUrl, { cache: "no-store" });
  if (!response.ok) throw new Error("This week could not be loaded.");
  const { week } = (await response.json()) as { week?: WeeklyWeek };
  if (!week) throw new Error("This week could not be loaded.");
  window.dispatchEvent(new CustomEvent(weeklyChangeEvent, { detail: week }));
}

const CIVIL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Validate a Gregorian civil date without applying the server timezone. */
export function parseCivilDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = CIVIL_DATE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  )
    return null;
  return value;
}

/** Return the Sunday for a valid civil date, using UTC only as date arithmetic. */
export function sundayForCivilDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  candidate.setUTCDate(candidate.getUTCDate() - candidate.getUTCDay());
  return [
    candidate.getUTCFullYear(),
    String(candidate.getUTCMonth() + 1).padStart(2, "0"),
    String(candidate.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

export function previousSundayForWeekStart(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day - 7));
  return [
    candidate.getUTCFullYear(),
    String(candidate.getUTCMonth() + 1).padStart(2, "0"),
    String(candidate.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

/** Rebase a week key emitted by pre-Sunday offline clients. */
export function rebaseLegacyWeeklyKey(value: string): string {
  const parsed = parseCivilDate(value);
  if (!parsed) return value;
  const [year, month, day] = parsed.split("-").map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCDay() !== 1) return value;
  candidate.setUTCDate(candidate.getUTCDate() - 1);
  return [
    candidate.getUTCFullYear(),
    String(candidate.getUTCMonth() + 1).padStart(2, "0"),
    String(candidate.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

export function validateTimeZone(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new RangeError("Provide a valid IANA time zone.");
  const timeZone = value.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
  } catch {
    throw new RangeError("Provide a valid IANA time zone.");
  }
  return timeZone;
}

export function localCivilDate(timeZone?: string, now = new Date()) {
  if (!timeZone) {
    return [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
  }
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: validateTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function currentWorkspaceWeek(now = new Date()): string {
  return sundayForCivilDate(localCivilDate("America/New_York", now));
}

export function resolveWeeklyRequest(request: Request) {
  const params = new URL(request.url).searchParams;
  const current = params.get("week") === "current";
  const date = parseCivilDate(params.get("date"));
  return {
    current,
    weekStart: current
      ? currentWorkspaceWeek()
      : date
        ? sundayForCivilDate(date)
        : null,
  };
}
