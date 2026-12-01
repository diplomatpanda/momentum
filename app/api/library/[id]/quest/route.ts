import { convertLibraryItemToQuest } from "../../../../../lib/db/workspace-library";
import {
  isItemId,
  mutationError,
  readJsonBody,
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
    typeof payload.title !== "string" ||
    !payload.title.trim() ||
    (payload.passage !== undefined && typeof payload.passage !== "string") ||
    payload.title.length > 200 ||
    (payload.fromDiscover !== undefined &&
      typeof payload.fromDiscover !== "boolean") ||
    (payload.fromDiscover === true &&
      (!Number.isSafeInteger(payload.version) || payload.version < 1)) ||
    (payload.projectId !== undefined &&
      payload.projectId !== null &&
      !isItemId(payload.projectId))
  )
    return Response.json(
      { error: "Provide a quest title and optional project." },
      { status: 400 },
    );
  try {
    const result = await convertLibraryItemToQuest({
      itemId: id,
      title: payload.title.trim(),
      passage: payload.passage,
      projectId: payload.projectId ?? null,
      ...(payload.fromDiscover === true
        ? { expectedVersion: payload.version, markDiscoverKept: true }
        : {}),
    });
    return Response.json(
      { quest: result.quest },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
