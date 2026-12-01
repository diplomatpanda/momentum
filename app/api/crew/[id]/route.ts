import {
  crewMutationError,
  getAgent,
  updateAgentProfile,
  updateAgentSettings,
} from "../../../../lib/db/crew";
import {
  isItemId,
  readJsonBody,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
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
      (typeof payload.name === "string" &&
        payload.name.length <= 120 &&
        payload.name.trim().length > 0 &&
        typeof payload.role === "string" &&
        payload.role.trim().length > 0 &&
        payload.role.length <= 160 &&
        typeof payload.purpose === "string" &&
        payload.purpose.trim().length > 0 &&
        payload.purpose.length <= 10000 &&
        typeof payload.instructions === "string" &&
        instructions.length > 0 &&
        payload.instructions.length <= 10000 &&
        Array.isArray(payload.specialties) &&
        payload.specialties.length <= 32 &&
        payload.specialties.every(
          (value: unknown) => typeof value === "string" && value.length <= 80,
        ) &&
        (payload.assetIds === undefined ||
          (Array.isArray(payload.assetIds) &&
            payload.assetIds.length <= 20 &&
            payload.assetIds.every((value: unknown) => isItemId(value))))) ||
      (typeof payload.archived === "boolean" &&
        payload.name === undefined &&
        payload.enabled === undefined &&
        payload.defaultHarnessId === undefined &&
        payload.instructions === undefined) ||
      (typeof payload.enabled === "boolean" &&
        payload.name === undefined &&
        payload.defaultHarnessId === undefined &&
        payload.instructions === undefined) ||
      (payload.enabled === undefined &&
        payload.name === undefined &&
        isCompanionHarnessId(payload.defaultHarnessId) &&
        payload.instructions === undefined) ||
      (payload.enabled === undefined &&
        payload.defaultHarnessId === undefined &&
        payload.name === undefined &&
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
    if (typeof payload.name === "string") {
      const result = await updateAgentProfile({
        id,
        version: payload.version,
        name: payload.name.trim(),
        role: payload.role.trim(),
        purpose: payload.purpose.trim(),
        instructions: payload.instructions.trim(),
        specialties: payload.specialties
          .filter(
            (value: unknown): value is string => typeof value === "string",
          )
          .map((value: string) => value.trim())
          .filter(Boolean),
        assetIds: payload.assetIds,
      });
      if (result.conflict)
        return Response.json(
          {
            error: "This companion changed elsewhere. Refresh and try again.",
            agent: result.agent,
          },
          { status: 409 },
        );
      return Response.json({ agent: result.agent });
    }
    if (typeof payload.archived === "boolean") {
      const result = await updateAgentSettings(id, {
        version: payload.version,
        archived: payload.archived,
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
    }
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
