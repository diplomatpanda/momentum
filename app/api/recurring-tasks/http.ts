import { getDb } from "../../../lib/db/client";
import { mutationError, rejectCrossOriginWrite, workspaceUnavailable } from "../../../lib/db/http";
import { restoreGenerationMismatch, restoreRequiredResponse } from "../../../lib/db/restore-boundary";
import { WorkspaceError } from "../../../lib/workspace";

export function taskError(error: unknown) {
  if (error instanceof WorkspaceError) return mutationError(error, "workspace");
  if (error && typeof error === "object" && (error as { name?: unknown }).name === "CivilScheduleError")
    return Response.json({ error: (error as { message: string }).message }, { status: 400 });
  return workspaceUnavailable();
}
export async function guardWrite(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const { sql } = getDb();
    if (await restoreGenerationMismatch(sql, request)) return restoreRequiredResponse();
  } catch { return workspaceUnavailable(); }
  return undefined;
}
