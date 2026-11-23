import { WorkspaceError } from "@/lib/workspace";
import { readBoundedJson, workspaceUnavailable } from "@/lib/db/http";
import { isRecurrenceRuntimeEnabled } from "@/lib/db/recurrence";
import type { CivilScheduleInput } from "@/lib/recurrence-civil";

export const MAX_RECURRENCE_BODY_BYTES = 128 * 1024;
const MAX_PAGE_LIMIT = 100;
const MAX_OCCURRENCE_KEY_LENGTH = 200;

type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function readRecurrenceBody(request: Request) {
  return readBoundedJson(request, MAX_RECURRENCE_BODY_BYTES);
}

export function oversizedRecurrenceBody() {
  return Response.json(
    { error: "Recurrence request is too large." },
    { status: 413 },
  );
}

export function isOccurrenceKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_OCCURRENCE_KEY_LENGTH
  );
}

export function isScheduleInput(value: unknown): value is CivilScheduleInput {
  if (!isRecord(value)) return false;
  const allowed = new Set([
    "timezone",
    "startDate",
    "endDate",
    "frequency",
    "interval",
    "weekdays",
    "monthDay",
    "dueOffsetDays",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return false;
  if (
    typeof value.timezone !== "string" ||
    typeof value.startDate !== "string" ||
    typeof value.frequency !== "string" ||
    !Number.isSafeInteger(value.interval) ||
    !Number.isSafeInteger(value.dueOffsetDays)
  )
    return false;
  if (
    value.endDate !== undefined &&
    value.endDate !== null &&
    typeof value.endDate !== "string"
  )
    return false;
  if (value.weekdays !== undefined && !Array.isArray(value.weekdays))
    return false;
  if (
    value.monthDay !== undefined &&
    value.monthDay !== "last" &&
    !Number.isInteger(value.monthDay)
  )
    return false;
  return true;
}

export function parsePageLimit(value: string | null) {
  if (value === null || value === "") return undefined;
  if (!/^\d+$/.test(value))
    throw new WorkspaceError("Invalid page limit.", 400);
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT)
    throw new WorkspaceError("Page limit must be from 1 through 100.", 400);
  return limit;
}

export async function recurrenceUnavailable() {
  try {
    if (await isRecurrenceRuntimeEnabled()) return undefined;
  } catch {
    // A missing held schema remains unavailable and must not leak database details.
  }
  return Response.json(
    { error: "Recurrence execution is unavailable pending recovery support." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export function recurrenceError(error: unknown) {
  if (
    error instanceof Error &&
    error.name === "WorkspaceError" &&
    "status" in error
  ) {
    const { status } = error;
    if (status === 400 || status === 404 || status === 409 || status === 429)
      return Response.json({ error: error.message }, { status });
  }
  if (
    error &&
    typeof error === "object" &&
    (error as { name?: unknown }).name === "CivilScheduleError"
  )
    return Response.json(
      { error: (error as { message: string }).message },
      { status: 400 },
    );
  return workspaceUnavailable();
}

export function isFingerprint(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function isPositiveVersion(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    Number(value) > 0 &&
    Number(value) <= 2147483647
  );
}

export function isOccurrenceVersion(value: unknown): value is number | null {
  return value === null || isPositiveVersion(value);
}
