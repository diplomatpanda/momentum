import { getHideoutWork } from "../../../../lib/db/hideout-work";
import { workspaceUnavailable } from "../../../../lib/db/http";
import {
  mondayForCivilDate,
  parseCivilDate,
} from "../../../../lib/weekly-shortlist";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const date = parseCivilDate(new URL(request.url).searchParams.get("date"));
  if (!date)
    return Response.json(
      { error: "Provide a valid civil date as YYYY-MM-DD." },
      { status: 400 },
    );
  try {
    return Response.json(await getHideoutWork(mondayForCivilDate(date)), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return workspaceUnavailable();
  }
}
