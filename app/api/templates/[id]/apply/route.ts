import { applyTemplate } from "../../../../../lib/db/templates";
import {
  isItemId,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function POST(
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
    !isItemId(payload.requestId) ||
    (payload.mode !== "project" && payload.mode !== "quest") ||
    !Number.isInteger(payload.templateVersion) ||
    payload.templateVersion < 1 ||
    !Array.isArray(payload.questRequestIds) ||
    !payload.questRequestIds.every(isItemId) ||
    (payload.projectRequestId !== undefined &&
      !isItemId(payload.projectRequestId)) ||
    (payload.targetProjectId !== undefined &&
      payload.targetProjectId !== null &&
      !isItemId(payload.targetProjectId)) ||
    (payload.targetProjectVersion !== undefined &&
      payload.targetProjectVersion !== null &&
      (!Number.isInteger(payload.targetProjectVersion) ||
        payload.targetProjectVersion < 1))
  )
    return Response.json(
      { error: "Provide a valid template apply request." },
      { status: 400 },
    );
  try {
    return Response.json(
      await applyTemplate({
        requestId: payload.requestId,
        mode: payload.mode,
        templateId: id,
        templateVersion: payload.templateVersion,
        projectRequestId: payload.projectRequestId,
        questRequestIds: payload.questRequestIds,
        targetProjectId: payload.targetProjectId,
        targetProjectVersion: payload.targetProjectVersion,
      }),
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}
