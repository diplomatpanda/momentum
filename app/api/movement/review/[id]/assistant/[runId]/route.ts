import { isItemId, mutationError } from "../../../../../../../lib/db/http";
import { getMovementReviewAssistantTurn } from "../../../../../../../lib/db/movement-review-assistant";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; runId: string }> };

export async function GET(_: Request, context: Context) {
  const { id, runId } = await context.params;
  if (!isItemId(id) || !isItemId(runId))
    return Response.json(
      { error: "Review assistant turn not found." },
      { status: 404 },
    );
  try {
    const result = await getMovementReviewAssistantTurn(id, runId);
    return result
      ? Response.json(result, { headers: { "Cache-Control": "no-store" } })
      : Response.json(
          { error: "Review assistant turn not found." },
          { status: 404 },
        );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
