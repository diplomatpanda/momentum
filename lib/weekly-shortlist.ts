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

/** Return the Monday for a valid civil date, using UTC only as date arithmetic. */
export function mondayForCivilDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  const offset = (candidate.getUTCDay() + 6) % 7;
  candidate.setUTCDate(candidate.getUTCDate() - offset);
  return [
    candidate.getUTCFullYear(),
    String(candidate.getUTCMonth() + 1).padStart(2, "0"),
    String(candidate.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

export function previousMondayForWeekStart(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day - 7));
  return [
    candidate.getUTCFullYear(),
    String(candidate.getUTCMonth() + 1).padStart(2, "0"),
    String(candidate.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

export function localCivilDate() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
