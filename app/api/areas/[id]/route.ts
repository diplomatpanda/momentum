import {
  getProjectArea,
  updateProjectArea,
} from "../../../../lib/db/workspace";
import {
  isItemId,
  mutationEntityResponse,
  mutationError,
  mutationNotFound,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Area not found." }, { status: 404 });
  try {
    const view = await getProjectArea(id);
    return view
      ? Response.json(view, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Area not found." }, { status: 404 });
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
    (payload.archived !== undefined && typeof payload.archived !== "boolean")
  )
    return Response.json(
      { error: "Provide a valid area update and version." },
      { status: 400 },
    );
  try {
    const result = await updateProjectArea(id, payload);
    if (!result) return mutationNotFound("Area not found.");
    return mutationEntityResponse({
      key: "area",
      value: result.area,
      conflict: result.conflict,
      conflictMessage: "This area changed. Review the current version.",
    });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
