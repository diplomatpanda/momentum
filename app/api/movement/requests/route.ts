import { getAssistantRequestHistory } from "../../../../lib/db/assistant";
import { workspaceUnavailable } from "../../../../lib/db/http";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    return Response.json(
      { requests: await getAssistantRequestHistory() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}
