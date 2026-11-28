import { getWeeklyWorkContext } from "../../../../lib/db/weekly-context";
import { isItemId, workspaceUnavailable } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind");
  const id = params.get("id");
  if ((kind !== "task" && kind !== "quest") || !isItemId(id))
    return Response.json({ error: "Choose a Task or Quest." }, { status: 400 });
  try {
    const context = await getWeeklyWorkContext(kind, id);
    return context
      ? Response.json(context, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Work item not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
