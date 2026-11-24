import { getDb } from "../../../../lib/db/client";
import { workspaceUnavailable } from "../../../../lib/db/http";
import { listMovementSources } from "../../../../lib/db/movement-sources";
import { movementMode } from "../../../../lib/movement-contract";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const mode = movementMode(new URL(request.url).searchParams.get("mode"));
  if (!mode)
    return Response.json(
      { error: "Select a Movement mode." },
      { status: 400, headers },
    );
  try {
    return Response.json(await listMovementSources(getDb().sql, mode), {
      headers,
    });
  } catch {
    return workspaceUnavailable();
  }
}
