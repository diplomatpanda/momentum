import {
  getQuestGroup,
  updateQuestGroup,
} from "../../../../lib/db/quest-groups";
import {
  isItemId,
  mutationNotFound,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceMutationError,
  workspaceUnavailable,
} from "../../../../lib/db/http";

type Context = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: Context) {
  const { id } = await params;
  if (!isItemId(id)) return mutationNotFound("Quest not found.");
  try {
    const quest = await getQuestGroup(id);
    return quest
      ? Response.json({ quest }, { headers: { "Cache-Control": "no-store" } })
      : mutationNotFound("Quest not found.");
  } catch {
    return workspaceUnavailable();
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  if (!isItemId(id)) return mutationNotFound("Quest not found.");
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (
    !body ||
    !Number.isSafeInteger(body.version) ||
    body.version < 1 ||
    (body.title !== undefined &&
      (typeof body.title !== "string" ||
        !body.title.trim() ||
        body.title.length > 200)) ||
    (body.notes !== undefined && typeof body.notes !== "string") ||
    (body.projectId != null && !isItemId(body.projectId)) ||
    (body.membership !== undefined &&
      (!isItemId(body.membership?.taskId) ||
        !["add", "remove"].includes(body.membership.action)))
  ) {
    return Response.json(
      { error: "Provide a valid quest update and version." },
      { status: 400 },
    );
  }
  try {
    const quest = await updateQuestGroup(id, {
      version: body.version,
      title: body.title?.trim(),
      notes: body.notes,
      projectId: body.projectId,
      membership: body.membership,
    });
    return quest
      ? Response.json({ quest })
      : mutationNotFound("Quest not found.");
  } catch (error) {
    return workspaceMutationError(error);
  }
}
