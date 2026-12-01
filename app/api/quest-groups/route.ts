import {
  createQuestGroup,
  listQuestGroups,
} from "../../../lib/db/quest-groups";
import {
  isItemId,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceMutationError,
  workspaceUnavailable,
} from "../../../lib/db/http";
import { getDb } from "../../../lib/db/client";
import {
  restoreGenerationMismatch,
  restoreRequiredResponse,
} from "../../../lib/db/restore-boundary";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { quests: await listQuestGroups() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const { sql } = getDb();
    if (await restoreGenerationMismatch(sql, request))
      return restoreRequiredResponse();
  } catch {
    return workspaceUnavailable();
  }
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (
    !isItemId(body?.requestId) ||
    typeof body.title !== "string" ||
    !body.title.trim() ||
    body.title.length > 200 ||
    (body.notes !== undefined && typeof body.notes !== "string") ||
    (body.projectId != null && !isItemId(body.projectId))
  ) {
    return Response.json(
      { error: "Provide a request ID, quest title and valid optional fields." },
      { status: 400 },
    );
  }
  try {
    const { id, created } = await createQuestGroup({
      requestId: body.requestId,
      title: body.title.trim(),
      notes: body.notes ?? "",
      projectId: body.projectId ?? null,
    });
    return Response.json({ quest: { id } }, { status: created ? 201 : 200 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
