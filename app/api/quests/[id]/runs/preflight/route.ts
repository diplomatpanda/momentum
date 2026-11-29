import {
  getRunPreflight,
  prepareRunPreflight,
} from "../../../../../../lib/db/runs";
import {
  isItemId,
  rejectCrossOriginWrite,
  workspaceMutationError,
  workspaceUnavailable,
} from "../../../../../../lib/db/http";
import { readPreflightRequest } from "../../../../../../lib/run-input";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Quest not found." }, { status: 404 });
  try {
    const input = readPreflightRequest(await request.json().catch(() => null));
    const result =
      "selection" in input
        ? await prepareRunPreflight(id, input)
        : { preflight: await getRunPreflight(id, input) };
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && !("status" in error))
      return workspaceUnavailable();
    return workspaceMutationError(error);
  }
}
