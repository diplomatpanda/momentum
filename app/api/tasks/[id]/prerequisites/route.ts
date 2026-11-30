import {
  addQuestPrerequisite,
  getQuestPrerequisiteView,
  removeQuestPrerequisite,
} from "../../../../../lib/db/quest-prerequisites";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../../../lib/db/http";

type Context = { params: Promise<{ id: string }> };
export const dynamic = "force-dynamic";

export async function GET(_: Request, context: Context) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Task not found." }, { status: 404 });
  try {
    const view = await getQuestPrerequisiteView(id);
    return view
      ? Response.json(view, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Task not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}

export async function POST(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  const prerequisiteId =
    payload?.prerequisiteTaskId ?? payload?.prerequisiteQuestId;
  if (
    !isItemId(id) ||
    !payload ||
    !isItemId(payload.requestId) ||
    !isItemId(prerequisiteId)
  )
    return Response.json(
      { error: "Provide a request ID and prerequisite task ID." },
      { status: 400 },
    );
  try {
    const result = await addQuestPrerequisite({
      questId: id,
      prerequisiteQuestId: prerequisiteId,
      requestId: payload.requestId,
    });
    return Response.json(
      { edge: result.edge },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}

export async function DELETE(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !isItemId(id) ||
    !payload ||
    !isItemId(payload.edgeId) ||
    !isItemId(payload.requestId) ||
    !Number.isInteger(payload.version) ||
    payload.version < 1
  )
    return Response.json(
      { error: "Provide a link ID, request ID and version." },
      { status: 400 },
    );
  try {
    const result = await removeQuestPrerequisite({
      questId: id,
      edgeId: payload.edgeId,
      requestId: payload.requestId,
      version: payload.version,
    });
    return Response.json({ edge: result.edge });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
