import { getQuestView, updateQuest } from "../../../../lib/db/workspace";
import {
  isItemId,
  workspaceMutationError,
  workspaceUnavailable,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import { QUEST_STATUSES } from "../../../../lib/workspace";
const validEstimate = (v: unknown) =>
  v === undefined ||
  v === null ||
  (Number.isInteger(v) && Number(v) > 0 && Number(v) <= 2147483647);
export const dynamic = "force-dynamic";
export async function GET(
  _: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Quest not found." }, { status: 404 });
  try {
    const view = await getQuestView(id);
    return view
      ? Response.json(view, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Quest not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  const payload = await request.json().catch(() => null);
  if (
    !isItemId(id) ||
    !payload ||
    !Number.isInteger(payload.version) ||
    payload.version < 1 ||
    (payload.title !== undefined &&
      (typeof payload.title !== "string" || !payload.title.trim())) ||
    (payload.notes !== undefined && typeof payload.notes !== "string") ||
    !validEstimate(payload.estimateMinutes) ||
    (payload.status !== undefined &&
      !QUEST_STATUSES.includes(payload.status)) ||
    (payload.projectId !== undefined &&
      payload.projectId !== null &&
      !isItemId(payload.projectId)) ||
    (payload.blockedReason !== undefined &&
      payload.blockedReason !== null &&
      typeof payload.blockedReason !== "string")
  )
    return Response.json(
      { error: "Provide a valid quest update and version." },
      { status: 400 },
    );
  try {
    const result = await updateQuest(id, payload);
    if (!result)
      return Response.json({ error: "Quest not found." }, { status: 404 });
    if (result.conflict)
      return Response.json(
        {
          error: "This quest changed. Review the current version.",
          quest: result.quest,
        },
        { status: 409 },
      );
    return Response.json({ quest: result.quest });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
