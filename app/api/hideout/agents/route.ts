import { getHideoutAgents } from "../../../../lib/db/hideout-work";
import { workspaceUnavailable } from "../../../../lib/db/http";
import { currentWorkspaceWeek } from "../../../../lib/weekly-shortlist";

export const dynamic = "force-dynamic";
export async function GET() {
  const weekStart = currentWorkspaceWeek();
  try {
    return Response.json(
      { weekStart, agents: await getHideoutAgents(weekStart) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}
