import { getHideoutWork } from "../../../../lib/db/hideout-work";
import { workspaceUnavailable } from "../../../../lib/db/http";
import { resolveWeeklyRequest } from "../../../../lib/weekly-shortlist";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { weekStart } = resolveWeeklyRequest(request);
  if (!weekStart)
    return Response.json(
      { error: "Provide a valid civil date as YYYY-MM-DD." },
      { status: 400 },
    );
  try {
    return Response.json(await getHideoutWork(weekStart), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return workspaceUnavailable();
  }
}
