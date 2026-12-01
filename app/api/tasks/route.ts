import { createTask } from "../../../lib/db/tasks";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceUnavailable,
  workspaceMutationError,
} from "../../../lib/db/http";
import {
  CAPTURE_REQUEST_MAX_BYTES,
  captureSizeError,
} from "../../../lib/capture-contract";
import { parseCivilDate } from "../../../lib/weekly-shortlist";
import { getWorkspace } from "../../../lib/db/workspace";
import { getDb } from "../../../lib/db/client";
import {
  restoreGenerationMismatch,
  restoreRequiredResponse,
} from "../../../lib/db/restore-boundary";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("archived") !== "1")
    return Response.json({ tasks: [] });
  try {
    const workspace = await getWorkspace({ includeArchivedTasks: true });
    return Response.json(
      { tasks: workspace.archivedTasks ?? [] },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Archived tasks unavailable." },
      { status: 503 },
    );
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const { sql } = getDb();
    if (await restoreGenerationMismatch(sql, request))
      return restoreRequiredResponse();
  } catch {
    return workspaceUnavailable();
  }
  const { payload, tooLarge } = await readBoundedJson(
    request,
    CAPTURE_REQUEST_MAX_BYTES,
  );
  if (tooLarge)
    return Response.json(
      { error: "Task request is too large." },
      { status: 413 },
    );
  const body = payload as Record<string, unknown> | null;
  if (
    !body ||
    !isItemId(body.requestId) ||
    typeof body.title !== "string" ||
    !body.title.trim() ||
    body.title.includes("\0") ||
    (body.notes !== undefined &&
      (typeof body.notes !== "string" || body.notes.includes("\0"))) ||
    (body.projectId != null && !isItemId(body.projectId)) ||
    (body.questGroupId != null && !isItemId(body.questGroupId)) ||
    (body.blockedReason != null &&
      (typeof body.blockedReason !== "string" ||
        body.blockedReason.includes("\0"))) ||
    (body.estimateMinutes != null &&
      (!Number.isInteger(body.estimateMinutes) ||
        Number(body.estimateMinutes) < 1 ||
        Number(body.estimateMinutes) > 2147483647)) ||
    (body.addToThisWeek !== undefined &&
      typeof body.addToThisWeek !== "boolean") ||
    (body.previousWeekConfirmed !== undefined &&
      typeof body.previousWeekConfirmed !== "boolean") ||
    (body.expectedWeekStart !== undefined &&
      !parseCivilDate(body.expectedWeekStart))
  ) {
    return Response.json(
      { error: "Provide a request ID, task title and valid optional fields." },
      { status: 400 },
    );
  }
  const notes = (body.notes ?? "") as string;
  const sizeError = captureSizeError(body.title, notes);
  if (sizeError) return Response.json({ error: sizeError }, { status: 413 });
  try {
    const { task, created } = await createTask({
      requestId: body.requestId,
      title: body.title.trim(),
      notes,
      projectId: (body.projectId ?? null) as string | null,
      ...(body.questGroupId
        ? { questGroupId: body.questGroupId as string }
        : {}),
      estimateMinutes: (body.estimateMinutes ?? null) as number | null,
      blockedReason: (body.blockedReason ?? null) as string | null,
      addToThisWeek: body.addToThisWeek === true,
      previousWeekConfirmed: body.previousWeekConfirmed === true,
      ...(body.expectedWeekStart
        ? { expectedWeekStart: body.expectedWeekStart as string }
        : {}),
    });
    return Response.json({ task }, { status: created ? 201 : 200 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
