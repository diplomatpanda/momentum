import { getAssistantRequestHistory } from "../../../../lib/db/assistant";
import { workspaceUnavailable } from "../../../../lib/db/http";
import { getMovementHistory } from "../../../../lib/db/movement-live";
import { movementMode } from "../../../../lib/movement-contract";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const mode = movementMode(new URL(request.url).searchParams.get("mode"));
    return Response.json(
      {
        requests: await (mode
          ? getMovementHistory(mode)
          : getAssistantRequestHistory()),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}
