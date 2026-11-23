import { commandSimulation } from "../../../../../lib/db/runs";
import {
  isItemId,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";
import { readRunCommand } from "../../../../../lib/run-input";
import { getRunKind } from "../../../../../lib/db/enrichment-runs";
import { commandAssistantRun } from "../../../../../lib/db/assistant";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Simulation not found." }, { status: 404 });
  try {
    const input = readRunCommand(await request.json().catch(() => null));
    if ((await getRunKind(id)) === "assistant_guide") {
      const run = await commandAssistantRun(id, input);
      return Response.json({ run });
    }
    const run = await commandSimulation(id, input);
    return Response.json({ run });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
