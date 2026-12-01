import { listHideoutTaskChoices } from "../../../../lib/db/hideout-work";
import { workspaceUnavailable } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { tasks: await listHideoutTaskChoices() },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch {
    return workspaceUnavailable();
  }
}
