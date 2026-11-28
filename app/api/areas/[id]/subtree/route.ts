import { getProjectArea } from "../../../../../lib/db/workspace";
import { isItemId, workspaceUnavailable } from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Area not found." }, { status: 404 });
  try {
    const view = await getProjectArea(id);
    return view
      ? Response.json(view, { headers: { "Cache-Control": "no-store" } })
      : Response.json({ error: "Area not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
