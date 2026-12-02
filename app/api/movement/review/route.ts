import {
  getMovementReviewByContentId,
  getMovementReviewCounts,
  getMovementReviewItem,
  listMovementReview,
} from "../../../../lib/db/movement-review";
import { isItemId, workspaceUnavailable } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? undefined;
  const sort = params.get("sort") === "oldest" ? "oldest" : "queue";
  const itemId = params.get("item");
  if (
    (state && !["pending", "kept", "deferred", "deleted"].includes(state)) ||
    (itemId !== null && !isItemId(itemId))
  )
    return Response.json(
      { error: "Choose a valid Review lane or item." },
      { status: 400 },
    );
  try {
    const selected = itemId
      ? ((await getMovementReviewItem(itemId)) ??
        (await getMovementReviewByContentId(itemId)))
      : null;
    if (itemId && !selected && !state)
      return Response.json(
        { error: "Review item not found." },
        { status: 404 },
      );
    const items = await listMovementReview({
      state: state ?? selected?.state,
      limit: 500,
      sort,
    });
    // Keep the lane totals available for deep links and lane switches too, so
    // the archive never looks empty merely because the current lane is scoped.
    const counts = await getMovementReviewCounts();
    if (
      selected &&
      (!state || selected.state === state) &&
      !items.some(({ id }) => selected.id === id)
    )
      items.push(selected);
    return Response.json(
      { items, counts },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}

export async function POST(request: Request) {
  void request;
  return Response.json(
    {
      error:
        "Legacy source imports have been retired; use native Review records.",
    },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
