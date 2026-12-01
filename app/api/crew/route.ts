import {
  createCustomAgent,
  crewMutationError,
  getCrew,
} from "../../../lib/db/crew";
import {
  isItemId,
  readJsonBody,
  rejectCrossOriginWrite,
} from "../../../lib/db/http";
import { isCompanionHarnessId } from "../../../lib/harness";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { agents: await getCrew() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Crew unavailable. Try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  const fields = {
    name: 120,
    role: 160,
    purpose: 10000,
    instructions: 10000,
  } as const;
  if (
    !payload ||
    Object.entries(fields).some(
      ([key, limit]) =>
        typeof payload[key] !== "string" ||
        !String(payload[key]).trim() ||
        String(payload[key]).length > limit,
    ) ||
    !Array.isArray(payload.specialties) ||
    payload.specialties.length > 32 ||
    payload.specialties.some(
      (value: unknown) => typeof value !== "string" || value.length > 80,
    ) ||
    !isCompanionHarnessId(payload.defaultHarnessId) ||
    (payload.assetIds !== undefined &&
      (!Array.isArray(payload.assetIds) ||
        payload.assetIds.length > 20 ||
        payload.assetIds.some((id: unknown) => !isItemId(id))))
  )
    return Response.json(
      { error: "Provide a valid custom crew profile." },
      { status: 400 },
    );
  try {
    const agent = await createCustomAgent({
      name: String(payload.name).trim(),
      role: String(payload.role).trim(),
      purpose: String(payload.purpose).trim(),
      instructions: String(payload.instructions).trim(),
      specialties: payload.specialties
        .map((value: string) => value.trim())
        .filter(Boolean),
      defaultHarnessId: payload.defaultHarnessId,
      assetIds: payload.assetIds,
    });
    return agent
      ? Response.json({ agent }, { status: 201 })
      : Response.json({ error: "Crew unavailable." }, { status: 503 });
  } catch (error) {
    return crewMutationError(error);
  }
}
