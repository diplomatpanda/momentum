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
  const { payload, tooLarge } = await readBoundedJson(request, 64 * 1024);
  if (tooLarge || !payload || typeof payload !== "object")
    return Response.json({ error: "Invalid review action." }, { status: 400 });
  const body = payload as Record<string, unknown>;
  if (
    !isItemId(body.requestId) ||
    typeof body.itemVersion !== "number" ||
    !Number.isSafeInteger(body.itemVersion) ||
    body.itemVersion < 1 ||
    (body.contentVersion !== undefined &&
      (typeof body.contentVersion !== "number" ||
        !Number.isSafeInteger(body.contentVersion) ||
        body.contentVersion < 1)) ||
    (body.projectId != null && !isItemId(body.projectId)) ||
    typeof body.action !== "string"
  )
    return Response.json(
      { error: "Provide requestId, itemVersion and action." },
      { status: 400 },
    );
  try {
    return Response.json(
      await dispatchMovementReviewAction({
        requestId: body.requestId,
        itemId: id,
        itemVersion: body.itemVersion,
        contentVersion: body.contentVersion as number | undefined,
        action: body.action as
          "keep" | "defer" | "delete" | "restore" | "convert",
        targetKind: body.targetKind as
          "note" | "quest" | "task" | "project" | undefined,
        title: typeof body.title === "string" ? body.title : undefined,
        body: typeof body.body === "string" ? body.body : undefined,
        projectId: typeof body.projectId === "string" ? body.projectId : null,
      }),
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}
