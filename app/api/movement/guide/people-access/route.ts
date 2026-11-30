import {
  getMovementGuidePeopleAccess,
  MovementGuideAccessConflictError,
  MovementGuideAccessInputError,
  MovementGuideUnavailableError,
  setMovementGuidePeopleAccess,
} from "../../../../../lib/db/movement-guide-access";
import {
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";

function errorResponse(error: unknown) {
  if (
    error instanceof MovementGuideAccessInputError ||
    error instanceof MovementGuideUnavailableError
  )
    return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof MovementGuideAccessConflictError)
    return Response.json(
      { error: error.message, version: error.currentVersion },
      { status: error.status },
    );
  return workspaceUnavailable();
}

export async function GET() {
  try {
    return Response.json(await getMovementGuidePeopleAccess(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (!payload || typeof payload !== "object")
    return Response.json(
      { error: "Provide an enabled state and Guide access version." },
      { status: 400 },
    );
  const value = payload as Record<string, unknown>;
  if (Object.keys(value).some((key) => !["enabled", "version"].includes(key)))
    return Response.json(
      { error: "Guide access has unsupported fields." },
      { status: 400 },
    );
  try {
    return Response.json(
      await setMovementGuidePeopleAccess({
        enabled: value.enabled,
        expectedVersion: value.version,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
