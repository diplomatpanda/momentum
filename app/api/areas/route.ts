import { createProjectArea, listProjectAreas } from "../../../lib/db/workspace";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const includeArchived =
      new URL(request.url).searchParams.get("archived") === "true";
    return Response.json(
      { areas: await listProjectAreas(includeArchived) },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch {
    return workspaceUnavailable();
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
    typeof payload.name !== "string" ||
    !payload.name.trim() ||
    payload.name.length > 200 ||
    (payload.description !== undefined &&
      typeof payload.description !== "string")
  )
    return Response.json(
      { error: "Provide a request ID, area name and optional description." },
      { status: 400 },
    );
  try {
    const area = await createProjectArea({
      requestId: payload.requestId,
      name: payload.name.trim(),
      description: payload.description ?? "",
    });
    return Response.json({ area }, { status: 201 });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
