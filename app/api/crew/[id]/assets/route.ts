import { readJsonBody, rejectCrossOriginWrite, isItemId } from "../../../../../lib/db/http";
import { crewMutationError, updateAgentAssetPins } from "../../../../../lib/db/crew";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  const upgrades = payload?.upgrades ?? [];
  if (!isItemId(id) || !payload || !Number.isInteger(payload.version) || payload.version < 1 || !Array.isArray(payload.assetIds) || payload.assetIds.length > 20 || payload.assetIds.some((value: unknown) => !isItemId(value)) || !Array.isArray(upgrades) || upgrades.length > 20 || upgrades.some((value: unknown) => !payload.assetIds.includes(value)))
    return Response.json({ error: "Provide the current profile version and asset ids." }, { status: 400 });
  try {
    const result = await updateAgentAssetPins(id, payload.version, payload.assetIds, upgrades);
    if (!result) return Response.json({ error: "Agent not found." }, { status: 404 });
    if (result.conflict) return Response.json({ error: "This companion changed elsewhere. Refresh and try again.", agent: result.agent }, { status: 409 });
    return Response.json({ agent: result.agent });
  } catch (error) { return crewMutationError(error); }
}
