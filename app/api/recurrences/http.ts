import { WorkspaceError } from "@/lib/workspace";
import { workspaceUnavailable } from "@/lib/db/http";

export function recurrenceError(error: unknown) {
  if (error instanceof WorkspaceError)
    return Response.json({ error: error.message }, { status: error.status });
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
  return Number.isSafeInteger(value) && Number(value) > 0;
}
