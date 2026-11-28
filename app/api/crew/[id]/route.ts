import {
  crewMutationError,
  getAgent,
  updateAgentSettings,
} from "../../../../lib/db/crew";
import { isItemId, rejectCrossOriginWrite } from "../../../../lib/db/http";
import { isCompanionHarnessId } from "../../../../lib/harness";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isItemId(id))
    return Response.json({ error: "Agent not found." }, { status: 404 });
  try {
    const agent = await getAgent(id);
    return agent
      ? Response.json({ agent }, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Agent not found." }, { status: 404 });
  } catch {
    return Response.json(
      { error: "Crew unavailable. Try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  if (!isItemId(id))
    return Response.json({ error: "Agent not found." }, { status: 404 });
  const payload = await request.json().catch(() => null);
  if (
    !payload ||
    !Number.isInteger(payload.version) ||
    payload.version < 1 ||
    !(
      (typeof payload.enabled === "boolean" &&
        payload.defaultHarnessId === undefined) ||
      (payload.enabled === undefined &&
        isCompanionHarnessId(payload.defaultHarnessId))
    )
  )
    return Response.json(
      {
        error:
          "Provide the current version and an enabled state or supported harness type.",
      },
      { status: 400 },
    );
  try {
    const result = await updateAgentSettings(id, {
      version: payload.version,
      ...(typeof payload.enabled === "boolean"
        ? { enabled: payload.enabled }
        : { defaultHarnessId: payload.defaultHarnessId }),
    });
    if (!result)
      return Response.json({ error: "Agent not found." }, { status: 404 });
    if (result.conflict)
      return Response.json(
        {
          error: "This companion changed elsewhere. Refresh and try again.",
          agent: result.agent,
        },
        { status: 409 },
      );
    return Response.json({ agent: result.agent });
  } catch (error) {
    return crewMutationError(error);
  }
}
