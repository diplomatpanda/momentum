import {
  getProjectActivity,
  getProjectCheckpointHistory,
  getProjectOverview,
  updateProject,
} from "../../../../lib/db/workspace";
import {
  isItemId,
  mutationEntityResponse,
  mutationError,
  mutationNotFound,
  readJsonBody,
  workspaceUnavailable,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import { PROJECT_STATES } from "../../../../lib/workspace";
import { isPriority, isTargetWindow } from "../../../../lib/portfolio";
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Project not found." }, { status: 404 });
  try {
    const params = new URL(request.url).searchParams;
    if (params.has("activityAt") || params.has("activityId")) {
      const at = params.get("activityAt");
      const cursorId = params.get("activityId");
      if (
        !at ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) ||
        !Number.isFinite(Date.parse(at)) ||
        !isItemId(cursorId)
      )
        return Response.json(
          { error: "Provide a valid activity cursor." },
          { status: 400 },
        );
      return Response.json(await getProjectActivity(id, { at, id: cursorId }), {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (params.has("checkpointAt") || params.has("checkpointId")) {
      const at = params.get("checkpointAt");
      const cursorId = params.get("checkpointId");
      if (
        !at ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) ||
        !Number.isFinite(Date.parse(at)) ||
        !isItemId(cursorId)
      )
        return Response.json(
          { error: "Provide a valid checkpoint cursor." },
          { status: 400 },
        );
      return Response.json(
        await getProjectCheckpointHistory(id, { at, id: cursorId }),
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (params.has("checkpointHistory")) {
      return Response.json(await getProjectCheckpointHistory(id), {
        headers: { "Cache-Control": "no-store" },
      });
    }
    const view = await getProjectOverview(id);
    return view
      ? Response.json(view, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Project not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
function validCheckpoint(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const { lastDecision, nextAction } = value as Record<string, unknown>;
  return (
    typeof lastDecision === "string" &&
    lastDecision.length <= 10000 &&
    typeof nextAction === "string" &&
    nextAction.length <= 10000 &&
    Boolean(lastDecision.trim() || nextAction.trim())
  );
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !isItemId(id) ||
    !payload ||
    !Number.isInteger(payload.version) ||
    payload.version < 1 ||
    (payload.name !== undefined &&
      (typeof payload.name !== "string" || !payload.name.trim())) ||
    (payload.description !== undefined &&
      typeof payload.description !== "string") ||
    (payload.state !== undefined && !PROJECT_STATES.includes(payload.state)) ||
    (payload.action !== undefined &&
      payload.action !== "restore" &&
      payload.action !== "resume") ||
    (payload.priority !== undefined && !isPriority(payload.priority)) ||
    (payload.targetWindow !== undefined &&
      !isTargetWindow(payload.targetWindow)) ||
    (payload.resumeQuestId !== undefined &&
      payload.resumeQuestId !== null &&
      !isItemId(payload.resumeQuestId)) ||
    (payload.parentProjectId !== undefined &&
      payload.parentProjectId !== null &&
      !isItemId(payload.parentProjectId)) ||
    (payload.areaId !== undefined &&
      payload.areaId !== null &&
      !isItemId(payload.areaId)) ||
    (payload.checkpoint !== undefined &&
      (!validCheckpoint(payload.checkpoint) ||
        payload.action !== undefined ||
        (payload.state !== undefined && payload.state !== "paused") ||
        payload.name !== undefined ||
        payload.description !== undefined))
  )
    return Response.json(
      { error: "Provide a valid project update and version." },
      { status: 400 },
    );
  try {
    const result = await updateProject(
      id,
      payload as Parameters<typeof updateProject>[1],
    );
    if (!result) return mutationNotFound("Project not found.");
    return mutationEntityResponse({
      key: "project",
      value: result.project,
      conflict: result.conflict,
      conflictMessage: "This project changed. Review the current version.",
    });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
