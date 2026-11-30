import { readJsonBody } from "../../../../../../lib/db/http";
import { updateMilestone } from "../../../../../../lib/db/workspace";
import {
  isItemId,
  workspaceMutationError,
  rejectCrossOriginWrite,
} from "../../../../../../lib/db/http";
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; milestoneId: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id, milestoneId } = await context.params;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !isItemId(id) ||
    !isItemId(milestoneId) ||
    !payload ||
    !Number.isInteger(payload.version) ||
    payload.version < 1 ||
    (payload.title !== undefined &&
      (typeof payload.title !== "string" || !payload.title.trim())) ||
    (payload.completed !== undefined && typeof payload.completed !== "boolean")
  )
    return Response.json(
      { error: "Provide a valid milestone update and version." },
      { status: 400 },
    );
  try {
    const result = await updateMilestone(id, milestoneId, payload);
    if (!result)
      return Response.json({ error: "Milestone not found." }, { status: 404 });
    if (result.conflict)
      return Response.json(
        {
          error: "This milestone changed. Review the current version.",
          milestone: result.milestone,
        },
        { status: 409 },
      );
    return Response.json({ milestone: result.milestone });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
