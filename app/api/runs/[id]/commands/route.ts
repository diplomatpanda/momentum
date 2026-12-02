import { readJsonBody } from "../../../../../lib/db/http";
import { commandSimulation } from "../../../../../lib/db/runs";
import {
  isItemId,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";
import { readRunCommand } from "../../../../../lib/run-input";
import { getRunKind } from "../../../../../lib/db/enrichment-runs";
import { commandAssistantRun } from "../../../../../lib/db/assistant";
import { commandLiveMovement } from "../../../../../lib/db/movement-live";
import { movementModeForRun } from "../../../../../lib/movement-contract";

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
    const json = await readJsonBody(request);
    if (json instanceof Response) return json;
    const kind = await getRunKind(id);
    const input = readRunCommand(json, kind === "quest");
    if (kind === "assistant_guide") {
      const run = await commandAssistantRun(id, input);
      return Response.json({ run });
    }
    if (movementModeForRun(kind)) {
      const run = await commandLiveMovement(id, input);
      return Response.json({ run });
    }
    const run = await commandSimulation(id, input);
    return Response.json({ run });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
