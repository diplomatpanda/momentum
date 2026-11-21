import { createProject, getWorkspace } from "../../../lib/db/workspace";
import {
  isItemId,
  workspaceMutationError,
  workspaceUnavailable,
  rejectCrossOriginWrite,
} from "../../../lib/db/http";

export const dynamic = "force-dynamic";
export async function GET() {
  try {
    return Response.json(await getWorkspace(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return workspaceUnavailable();
  }
}
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await request.json().catch(() => null);
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.name !== "string" ||
    !payload.name.trim() ||
    payload.name.length > 200 ||
    (payload.description !== undefined &&
      typeof payload.description !== "string")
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
    });
    return Response.json({ project }, { status: 201 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
