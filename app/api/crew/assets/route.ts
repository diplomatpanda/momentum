import { createCrewAsset, listCrewAssets, updateCrewAsset, type CrewAssetKind } from "../../../../lib/db/crew-assets";
import { isItemId, readJsonBody, rejectCrossOriginWrite } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

const textKinds = new Set<CrewAssetKind>(["instruction", "rule", "skill", "command"]);

function readTextAsset(payload: Record<string, unknown> | null) {
  if (
    !payload ||
    typeof payload.name !== "string" ||
    !payload.name.trim() ||
    payload.name.length > 120 ||
    !textKinds.has(payload.kind as CrewAssetKind) ||
    typeof payload.body !== "string" ||
    !payload.body.trim() ||
    Buffer.byteLength(payload.body, "utf8") > 16_000 ||
    payload.runtimeKey !== undefined
  ) return null;
  return { name: payload.name.trim(), kind: payload.kind as CrewAssetKind, body: payload.body };
}

export async function GET() {
  try {
    return Response.json({ assets: await listCrewAssets() }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Crew assets unavailable." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  const asset = readTextAsset(payload);
  if (!asset) return Response.json({ error: "Provide a name and text for this asset." }, { status: 400 });
  try {
    return Response.json({ asset: await createCrewAsset(asset) }, { status: 201 });
  } catch {
    return Response.json({ error: "Crew asset could not be saved." }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  const input = readTextAsset(payload);
  if (!input || !isItemId(payload?.id) || !Number.isSafeInteger(payload?.version) || payload.version < 1)
    return Response.json({ error: "Provide the current asset version and valid fields." }, { status: 400 });
  try {
    const asset = await updateCrewAsset({ ...input, id: payload.id, version: payload.version });
    return asset
      ? Response.json({ asset })
      : Response.json({ error: "Asset changed or is managed by the runner." }, { status: 409 });
  } catch {
    return Response.json({ error: "Crew asset could not be saved." }, { status: 503 });
  }
}
