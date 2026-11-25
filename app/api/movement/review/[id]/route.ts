import { getMovementReviewItem } from "../../../../../lib/db/movement-review";
import { isItemId } from "../../../../../lib/db/http";

export const dynamic = "force-dynamic";
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Invalid review item." }, { status: 400 });
  const item = await getMovementReviewItem(id);
  return item
    ? Response.json({ item }, { headers: { "Cache-Control": "no-store" } })
    : Response.json({ error: "Review item not found." }, { status: 404 });
}
