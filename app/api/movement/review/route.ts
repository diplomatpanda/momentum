import {
  getMovementReviewByContentId,
  getMovementReviewCounts,
  getMovementReviewItem,
  getPendingLibraryReviewItem,
  listMovementReview,
} from "../../../../lib/db/movement-review";
import { isItemId, workspaceUnavailable } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? undefined;
  const sort = params.get("sort") === "oldest" ? "oldest" : "queue";
  const itemId = params.get("item");
  const scope = params.get("scope");
  const libraryScope = scope === "library" || params.get("from") === "library";
  if (scope && scope !== "library")
    return Response.json(
      { error: "Choose a valid Review scope." },
      { status: 400 },
    );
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
      ? libraryScope
        ? await getPendingLibraryReviewItem(itemId)
        : ((await getMovementReviewItem(itemId)) ??
          (await getMovementReviewByContentId(itemId)))
      : null;
    if (itemId && !selected && !state && !libraryScope)
      return Response.json(
        { error: "Review item not found." },
        { status: 404 },
      );
    const items = await listMovementReview({
      // Library Review is an explicit pending queue. Do not let a stale item
      // or a caller-provided lane broaden that queue.
      state: libraryScope ? "pending" : (state ?? selected?.state),
      limit: 500,
      sort,
      excludeScratch: libraryScope,
    });
    // Keep the lane totals available for deep links and lane switches too, so
    // the archive never looks empty merely because the current lane is scoped.
    const counts = await getMovementReviewCounts({
      excludeScratch: libraryScope,
    });
    if (
      selected &&
      (!state || libraryScope || selected.state === state) &&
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
