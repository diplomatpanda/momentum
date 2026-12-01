import { readJsonBody } from "../../../../../lib/db/http";
import {
  AgentGrantConflictError,
  AgentGrantInputError,
  AgentNotFoundError,
  getAgentGrants,
  setAgentGrant,
} from "../../../../../lib/db/agent-grants";
import {
  isItemId,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";

function errorResponse(error: unknown) {
  if (error instanceof AgentNotFoundError) {
    return Response.json({ error: error.message }, { status: 404 });
  }
  if (error instanceof AgentGrantInputError) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof AgentGrantConflictError) {
    return Response.json(
      { error: error.message, version: error.currentVersion },
      { status: 409 },
    );
  }
  return workspaceUnavailable();
}

export async function GET(
  _: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id)) {
    return Response.json({ error: "Companion not found." }, { status: 404 });
  }
  try {
    return Response.json(await getAgentGrants(id), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !isItemId(id) ||
    !payload ||
    typeof payload !== "object" ||
    !("capabilityId" in payload) ||
    !("enabled" in payload) ||
    !("version" in payload)
  ) {
    return Response.json(
      { error: "Provide a capability, enabled state, and profile version." },
      { status: 400 },
    );
  }
  try {
    return Response.json(
      await setAgentGrant({
        agentId: id,
        capabilityId: payload.capabilityId,
        enabled: payload.enabled,
        expectedVersion: payload.version,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
