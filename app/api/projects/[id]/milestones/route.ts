import { readJsonBody } from "../../../../../lib/db/http";
import { createMilestone } from "../../../../../lib/db/workspace";
import {
  isItemId,
  workspaceMutationError,
  rejectCrossOriginWrite,
} from "../../../../../lib/db/http";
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
    typeof payload.title !== "string" ||
    !payload.title.trim() ||
    (payload.position !== undefined &&
      (!Number.isInteger(payload.position) || payload.position < 0))
  )
    return Response.json(
      { error: "Provide a request ID and milestone title." },
      { status: 400 },
    );
  try {
    const milestone = await createMilestone(id, {
      requestId: payload.requestId,
      title: payload.title.trim(),
      position: payload.position,
    });
    return Response.json({ milestone }, { status: 201 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
