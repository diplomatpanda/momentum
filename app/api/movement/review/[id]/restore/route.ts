import { dispatchMovementReviewAction } from "../../../../../../lib/db/movement-review";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../../lib/db/http";

export const dynamic = "force-dynamic";
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Invalid review item." }, { status: 400 });
  const { payload } = await readBoundedJson(request, 32 * 1024);
  const body =
    payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  if (
    !isItemId(body.requestId) ||
    typeof body.itemVersion !== "number" ||
    !Number.isSafeInteger(body.itemVersion) ||
    body.itemVersion < 1
  )
    return Response.json(
      { error: "Provide requestId and itemVersion." },
      { status: 400 },
    );
  try {
    return Response.json(
      await dispatchMovementReviewAction({
        requestId: body.requestId,
        itemId: id,
        itemVersion: body.itemVersion,
        action: "restore",
      }),
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}
