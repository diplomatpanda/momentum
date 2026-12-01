import { readJsonBody } from "../../../lib/db/http";
import {
  createProject,
  getWorkspace,
  listCaptureProjects,
} from "../../../lib/db/workspace";
import {
  isItemId,
  workspaceMutationError,
  workspaceUnavailable,
  rejectCrossOriginWrite,
} from "../../../lib/db/http";
import { isPriority, isTargetWindow } from "../../../lib/portfolio";
import { getDb } from "../../../lib/db/client";
import {
  restoreGenerationMismatch,
  restoreRequiredResponse,
} from "../../../lib/db/restore-boundary";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const view = new URL(request.url).searchParams.get("view");
    const body =
      view === "choices"
        ? { projects: await listCaptureProjects() }
        : await getWorkspace();
    return Response.json(body, {
      headers: { "Cache-Control": "no-store" },
    });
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
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.name !== "string" ||
    !payload.name.trim() ||
    payload.name.length > 200 ||
    (payload.description !== undefined &&
      typeof payload.description !== "string") ||
    (payload.priority !== undefined && !isPriority(payload.priority)) ||
    (payload.targetWindow !== undefined &&
      !isTargetWindow(payload.targetWindow)) ||
    (payload.parentProjectId !== undefined &&
      payload.parentProjectId !== null &&
      !isItemId(payload.parentProjectId)) ||
    (payload.areaId !== undefined &&
      payload.areaId !== null &&
      !isItemId(payload.areaId))
  )
    return Response.json(
      { error: "Provide a request ID, project name and optional description." },
      { status: 400 },
    );
  try {
    const project = await createProject({
      requestId: payload.requestId,
      name: payload.name.trim(),
      description: payload.description ?? "",
      priority: payload.priority,
      targetWindow: payload.targetWindow,
      parentProjectId: payload.parentProjectId ?? null,
      areaId: payload.areaId ?? null,
    });
    return Response.json({ project }, { status: 201 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
