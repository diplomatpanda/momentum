import { readJsonBody } from "../../../../../lib/db/http";
import { assignSimulation, getQuestRuns } from "../../../../../lib/db/runs";
import {
  isItemId,
  rejectCrossOriginWrite,
  workspaceMutationError,
  workspaceUnavailable,
} from "../../../../../lib/db/http";
import { readGeneralistAssignment } from "../../../../../lib/run-input";
import { withServerTiming } from "../../../../../lib/server-timing";

type Context = { params: Promise<{ id: string }> };
export const dynamic = "force-dynamic";

export async function GET(_: Request, context: Context) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Quest not found." }, { status: 404 });
  try {
    const data = await getQuestRuns(id);
    return data
      ? Response.json(
          { ...data, options: { ...data.options, agents: [], harnesses: [] } },
          { headers: { "Cache-Control": "no-store" } },
        )
      : Response.json({ error: "Quest not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}

export async function POST(request: Request, context: Context) {
  return withServerTiming("assignment", () => assign(request, context));
}

async function assign(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Quest not found." }, { status: 404 });
  try {
    const json = await readJsonBody(request);
    if (json instanceof Response) return json;
    const assignment = readGeneralistAssignment(json);
    const { run, created } = await assignSimulation(id, assignment);
    return Response.json({ run }, { status: created ? 201 : 200 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
