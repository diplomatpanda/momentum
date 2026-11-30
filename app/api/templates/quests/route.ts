import {
  createQuestTemplate,
  listQuestTemplates,
} from "../../../../lib/db/templates";
import {
  isItemId,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ templates: await listQuestTemplates() });
  } catch (error) {
    return workspaceMutationError(error);
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.title !== "string" ||
    !payload.title.trim() ||
    (payload.notes !== undefined && typeof payload.notes !== "string") ||
    (payload.projectTemplateId !== undefined &&
      payload.projectTemplateId !== null &&
      !isItemId(payload.projectTemplateId))
  )
    return Response.json(
      { error: "Provide a valid quest template." },
      { status: 400 },
    );
  try {
    const template = await createQuestTemplate({
      requestId: payload.requestId,
      title: payload.title,
      notes: payload.notes,
      estimateMinutes: payload.estimateMinutes,
      blockedReason: payload.blockedReason,
      projectTemplateId: payload.projectTemplateId,
      position: payload.position,
    });
    return Response.json({ template }, { status: 201 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
