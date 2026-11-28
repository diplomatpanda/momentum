import { getProjectOverview } from "../../../../../lib/db/workspace";
import { isItemId, workspaceUnavailable } from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Project not found." }, { status: 404 });
  try {
    const view = await getProjectOverview(id);
    return view
      ? Response.json(
          {
            project: view.project,
            projects: [view.project, ...view.children],
            tasks: view.subtreeQuests,
            questGroups: view.subtreeGroups,
          },
          { headers: { "Cache-Control": "no-store" } },
        )
      : Response.json({ error: "Project not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
