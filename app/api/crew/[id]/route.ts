import { readJsonBody } from "../../../../lib/db/http";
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
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  const instructions =
    typeof payload?.instructions === "string"
      ? payload.instructions.trim()
      : "";
  if (
    !payload ||
    !Number.isInteger(payload.version) ||
    payload.version < 1 ||
    !(
      (typeof payload.enabled === "boolean" &&
        payload.defaultHarnessId === undefined &&
        payload.instructions === undefined) ||
      (payload.enabled === undefined &&
        isCompanionHarnessId(payload.defaultHarnessId) &&
        payload.instructions === undefined) ||
      (payload.enabled === undefined &&
        payload.defaultHarnessId === undefined &&
        instructions.length > 0 &&
        instructions.length <= 10000)
    )
  )
    return Response.json(
      {
        error:
          "Provide the current version and one setting. Instructions must contain 1 to 10,000 characters.",
      },
      { status: 400 },
    );
  try {
    const result = await updateAgentSettings(id, {
      version: payload.version,
      ...(typeof payload.enabled === "boolean"
        ? { enabled: payload.enabled }
        : instructions
          ? { instructions }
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
