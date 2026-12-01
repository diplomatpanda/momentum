import { previewTemplate } from "../../../../../lib/db/templates";
import {
  isItemId,
  readJsonBody,
  workspaceMutationError,
} from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !isItemId(id) ||
    !payload ||
    (payload.mode !== "project" && payload.mode !== "quest") ||
    !Number.isInteger(payload.templateVersion) ||
    payload.templateVersion < 1 ||
    (payload.targetProjectId !== undefined &&
      payload.targetProjectId !== null &&
      !isItemId(payload.targetProjectId)) ||
    (payload.targetProjectVersion !== undefined &&
      payload.targetProjectVersion !== null &&
      (!Number.isInteger(payload.targetProjectVersion) ||
        payload.targetProjectVersion < 1))
  )
    return Response.json(
      { error: "Provide a valid template preview request." },
      { status: 400 },
    );
  try {
    return Response.json(
      await previewTemplate({
        mode: payload.mode,
        templateId: id,
        templateVersion: payload.templateVersion,
        targetProjectId: payload.targetProjectId,
        targetProjectVersion: payload.targetProjectVersion,
      }),
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}
