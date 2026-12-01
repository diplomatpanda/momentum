import { previewAutoFit } from "../../../../../lib/db/runs";
import {
  isItemId,
  readJsonBody,
  workspaceMutationError,
  rejectCrossOriginWrite,
} from "../../../../../lib/db/http";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (!isItemId(id) || typeof body?.goal !== "string")
    return Response.json(
      { error: "A task and goal are required." },
      { status: 400 },
    );
  try {
    return Response.json(await previewAutoFit(id, body.goal), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (cause) {
    return workspaceMutationError(cause);
  }
}
