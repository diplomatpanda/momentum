import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";
import { sendMovementReview } from "../../../../../lib/db/movement-review";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  const { payload } = await readBoundedJson(request, 8192);
  const body = payload as { requestId?: unknown } | null;
  if (!isItemId(id) || !isItemId(body?.requestId))
    return Response.json(
      { error: "Provide a Library item and request ID." },
      { status: 400 },
    );
  try {
    const result = await sendMovementReview({
      contentItemId: id,
      requestId: body.requestId,
    });
    return Response.json(
      { reviewId: result.id },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}
